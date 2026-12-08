// The loop every role runs (docs/specs/2026-11-30-typescript.md, "The tick loop"):
// role.choose() picks a job; this does the rest. A tick is a heartbeat, a job,
// then the next job while its time lasts, with its locks off after each, and
// every lock of its agent off at the end. The CLI runs it one command at a time
// (commands.ts: next, more, claim, done, finish), and run() below runs it in one
// process, in the same order.
//
// Each step writes first, then makes its views: a snapshot remembers each list
// the first time it is read, so a view made before a write would not see it.

import { likelyWork } from '../preflight.ts';
import { snapshot } from '../snapshot.ts';
import { claim, release, releaseAll } from '../locks.ts';
import { BASE_BRANCH, DESK, heartbeatId, heartbeatMarker, linkedPulls } from '../rules.ts';
import { isKey } from '../trackers/index.ts';
import { inputs } from '../args.ts';
import { FUNCTIONS } from '../functions/index.ts';
import { FunctionUsage } from '../functions/usage.ts';
import { chosenFrom, item, jobItem, lineOf, named, offered, read } from './lines.ts';
import type { CommandOutput } from '../args.ts';
import type { Client, View } from '../client.ts';
import type { CommandLine, EventItem } from '../events.ts';
import type { FunctionName, SwarmFunction } from '../functions/types.ts';
import type { Checkout, LikelyWork } from '../preflight.ts';
import type { Ref, RepoName } from '../refs.ts';
import type { TickTimes } from '../settings.ts';
import type { JobFields } from './lines.ts';
import type { ChooseOptions, Chosen, ChosenFrom, Idle, Role } from './types.ts';

/** Who is running: the same for every command of a tick, from the environment. */
export interface Runner {
  readonly role: Role;
  readonly me: string;                                         // AGENT_NAME
  readonly can: ReadonlySet<string>;                           // AGENT_CAN
  readonly clients: readonly Client[];                         // one per repository, the home one first
  readonly entry: string;                                      // how the agent ran agent.ts, for the commands a job carries
  readonly swarm?: string | null;                              // the tools' commit, for the lines
}

/** How far the tick has got: what `then` and `pass` carry from one command to the next. */
export interface Progress {
  readonly started: string | null;                             // next mints it; more reads MORE's
  readonly wrote: ReadonlyMap<RepoName, ReadonlySet<number>>;  // MORE's `wrote`: PRs this session opened or pushed to
  readonly skip: ReadonlySet<string>;                          // MORE's `skip`: keys and owner/name#number
}

/** What a command prints, and how to build its event line: only when TICK_EVENTS_FILE is set, since it can cost reads. */
export interface Step<T> { out: T; line: (() => Promise<CommandLine>) | null }

/** A PR or work item in its repository. */
export interface Target { repo: RepoName; ref: Ref }

/** A checkout that was left alone is the tick's first job, before anything else. */
export type CheckoutJob = { job: 'checkout'; then: string } & Extract<Checkout, { state: 'left' }> & LikelyWork;

/** A job as the loop hands it on: the role's, with the commands it carries. */
export type Offered = Chosen | (Idle & { released?: string[] });

/**
 * What `then` and `pass` carry, and what `more` reads (args.ts). `started` stays optional:
 * `more` without it still takes the agent's locks off, then answers none and says why.
 */
export const MORE = inputs({
  started: { kind: 'time', hint: 'ISO time' },
  wrote: { kind: 'refs', hint: 'PR numbers' },
  skip: { kind: 'refs', hint: 'work items and PRs' },
});

const warn = (what: string) => (e: Error) => console.error(`${what}: ${e.message}`);
const home = (runner: Runner) => runner.clients[0]!; // the home repository: the Agent desk and its heartbeats live there

/** The client of a repository the tick works in. */
export function clientFor(runner: Runner, repo: RepoName): Client {
  const client = runner.clients.find((c) => c.repo === repo);
  if (!client) throw new FunctionUsage(`${repo} is not one of this tick's repositories (${runner.clients.map((c) => c.repo).join(', ')}).`);
  return client;
}

/** How a command line names an item: bare in the home repository, owner/name#number in another; a key as it is. */
export const refTo = (runner: Runner, repo: RepoName | undefined, ref: Ref) => (isKey(ref) || repo === home(runner).repo ? `${ref}` : `${repo}#${ref}`);
/** How `skip` holds an item: its key, or owner/name#number. */
const skipOf = (repo: RepoName, ref: Ref) => (isKey(ref) ? ref : `${repo}#${ref}`);

/** Record that this agent ran, as one comment per agent on the Agent desk issue. */
export async function heartbeat(gh: Pick<Client, 'openIssues' | 'comments' | 'editComment' | 'comment'>, id: string, now = new Date()): Promise<void> {
  const [desk] = await gh.openIssues([DESK]);
  if (!desk) return; // the sweep creates it on its first run
  const body = `\`${id}\` last ticked ${now.toISOString()}\n\n${heartbeatMarker(id)}`;
  const mine = (await gh.comments(desk.number)).find((c) => heartbeatId(c) === id);
  if (mine) await gh.editComment(mine.id, body);
  else await gh.comment(desk.number, body);
}

/**
 * Whether a tick may start another job, and how long it has left. Until
 * `minutes` it keeps taking jobs; `ceiling` is its hard stop. A tick ends only
 * when its time is spent or nothing is left to do, never because one job is
 * finished. `left` (whole minutes to the ceiling) is for the agent to judge
 * the next job against: it starts one only if it will be done by then.
 */
export function mayContinue(startedAt: string | null | undefined, { minutes, ceiling }: TickTimes, now = Date.now()): { ok: boolean; left?: number; why?: string } {
  const started = Date.parse(startedAt ?? '');
  if (Number.isNaN(started)) return { ok: false, why: 'no start time: pass --started with the time this tick began' };
  const spent = (now - started) / 60_000;
  const left = Math.max(0, Math.floor(ceiling - spent));
  if (spent >= minutes) return { ok: false, left, why: `${Math.round(spent)} minutes into this tick (limit ${minutes})` };
  return { ok: true, left };
}

/**
 * The checkout job, for a checkout that was left alone (preflight.ts): it
 * holds work nobody has published, so the tick claims nothing and offers
 * nothing else until the agent has dealt with it and started again from a clean main.
 */
export async function checkoutJob(view: View, checkout: Extract<Checkout, { state: 'left' }>, me: string): Promise<CheckoutJob> {
  const [pulls, issues] = await Promise.all([view.openPulls(), view.openIssues()]);
  return {
    job: 'checkout',
    ...checkout,
    ...likelyWork(checkout, { me, pulls, issues, linked: linkedPulls(pulls) }),
    then: `When this checkout is a clean ${BASE_BRANCH} at origin/${BASE_BRANCH} (or you have moved to a fresh worktree of it), run next again.`,
  };
}

/** Take `me`'s lock off everything it is on, in every repository. `soft`: a repository that fails to answer releases nothing. */
async function releaseMine(runner: Runner, { soft }: { soft: boolean }): Promise<EventItem[]> {
  const released: EventItem[] = [];
  for (const c of runner.clients) {
    const items = await (soft ? releaseAll(c, runner.me).catch(() => []) : releaseAll(c, runner.me));
    released.push(...items.map((i) => item(c.repo, i.number, i.type, i.title)));
  }
  return released;
}

/** What `more` is given, as MORE writes it: PRs and items in the home repository bare, the others with their repository. */
function moreArgs(runner: Runner, progress: Progress) {
  const own = home(runner).repo;
  return {
    started: progress.started ?? undefined,
    wrote: [...progress.wrote].flatMap(([repo, prs]) => [...prs].map((n) => refTo(runner, repo, n))),
    skip: [...progress.skip].map((s) => (s.startsWith(`${own}#`) ? s.slice(own.length + 1) : s)),
  };
}

/**
 * The job with the commands it carries: `done` where its function writes what
 * done is (a review's verdict, a pm's submit), `then` once it is done, `pass`
 * when it isn't taken, and how long the tick has left. A job `more` offers is
 * not claimed: `fit` says to judge it, and to claim it first.
 */
function carrying(job: Chosen, runner: Runner, progress: Progress, { left, fit }: { left: number | undefined; fit: boolean }): Chosen {
  const fields = job as JobFields;
  const fn: SwarmFunction | undefined = FUNCTIONS[job.function];
  const canPass = fn ? fn.passable : !['hold', 'merge'].includes(job.job); // these take a moment
  const at = refTo(runner, job.repo, (fields.lock ?? fields.pull ?? fields.issue)!); // a job is on an item
  const given = moreArgs(runner, progress);
  // MORE (args.ts) writes what `more` parses: the two can't drift apart.
  const more = (passed: string[]) => `node ${runner.entry} more ${MORE.format({ ...given, skip: passed })}`;
  return Object.assign(job, {
    minutesToCeiling: left,
    ...(fit ? { fit: `Start this only if you judge it will be done, pushed and its PR updated within minutesToCeiling; otherwise run pass for the next one, and end the tick when none fits.${job.lock ? ` If you start it, run claim ${refTo(runner, job.repo, job.lock)} first.` : ''}` } : {}),
    ...(fn?.complete ? { done: `node ${runner.entry} done ${at} --as=${fn.name}${fn.complete.usage ? ` ${fn.complete.usage}` : ''}` } : {}),
    then: more(given.skip),
    ...(canPass ? { pass: more([...given.skip, at]) } : {}),
  });
}

const choosing = (runner: Runner, progress: Progress): Omit<ChooseOptions, 'doClaim'> =>
  ({ me: runner.me, can: runner.can, wrote: progress.wrote, skip: progress.skip });

/**
 * next: the heartbeat, then the views, then the checkout job if one was left, else role.choose(), claiming unless `look`.
 * `waiting` is the same with no heartbeat and no claim: it only reads, so anyone can run it.
 */
export async function begin(runner: Runner, checkout: Checkout | null, { look, beat = true, now = () => new Date() }: { look: boolean; beat?: boolean; now?: () => Date }):
  Promise<Step<{ job: Offered | CheckoutJob; progress: Progress }>> {
  // A failed heartbeat must not cost the tick. A role can be kept off the desk (`heartbeat: false`).
  if (beat && runner.role.heartbeat) await heartbeat(home(runner), runner.me).catch(warn('heartbeat'));   // its one write
  const views = runner.clients.map((c) => snapshot(c));                                              // after it
  const fresh = (): Progress => ({ started: now().toISOString(), wrote: new Map(), skip: new Set() });
  if (checkout?.state === 'left') {
    const job = await checkoutJob(views[0]!, checkout, runner.me);
    return { out: { job, progress: fresh() }, line: lineOf('next', runner, () => ({ ...offered(job), claimed: [] })) };
  }
  const claimed: EventItem[] = [];
  let from: ChosenFrom | undefined; // what the choice read last and was asked for: its line counts from the same
  const chosen = await runner.role.choose(views, {
    ...choosing(runner, fresh()), doClaim: !look, onClaim: (repo, j) => claimed.push(jobItem({ ...j, repo })), onChoice: (f) => { from = f; },
  });
  // One job doesn't end the tick; say when it began so `more` can budget it.
  const progress = fresh();
  const job = chosen.job === 'none' ? chosen : carrying(chosen, runner, progress, { left: runner.role.times.ceiling, fit: false });
  return {
    out: { job, progress },
    line: lineOf('next', runner, async () => ({ ...offered(job), claimed, ...(from ? await chosenFrom(runner.role, from, job, choosing(runner, progress)) : {}) })),
  };
}

/** more: the clock, then my locks off, then the views, then role.choose() without claiming. Locks come off even when the clock says stop. */
export async function advance(runner: Runner, progress: Progress): Promise<Step<{ job: Offered; released: EventItem[] }>> {
  const clock = mayContinue(progress.started, runner.role.times);
  // The job before this one is finished and pushed, so its lock comes off:
  // the label says someone is on the work now, and nobody is.
  const released = await releaseMine(runner, { soft: true });   // its writes
  const views = runner.clients.map((c) => snapshot(c));          // after them, so they read as released
  let from: ChosenFrom | undefined; // as in begin(); there is none when the clock says stop
  const chosen: Offered = clock.ok
    ? await runner.role.choose(views, { ...choosing(runner, progress), doClaim: false, onChoice: (f) => { from = f; } })
    : { job: 'none', why: clock.why! };
  if (released.length) (chosen as JobFields).released = named(released);
  const job = chosen.job === 'none' ? chosen : carrying(chosen, runner, progress, { left: clock.left, fit: true });
  return {
    out: { job, released },
    line: lineOf('more', runner, async () => ({
      ...offered(job), released, ...(progress.skip.size ? { passed: [...progress.skip] } : {}),
      ...(from ? await chosenFrom(runner.role, from, job, choosing(runner, progress)) : {}),
    })),
  };
}

/** claim: my lock on a work item or PR, for a job more offered that the agent judged fits. */
export async function take(runner: Runner, { repo, ref }: Target): Promise<Step<{ repo: RepoName; issue: Ref; claimed: boolean }>> {
  const client = clientFor(runner, repo);
  const won = await claim(client, ref, runner.me);
  return {
    out: { repo, issue: ref, claimed: won },
    line: lineOf('claim', runner, async () => {
      const it = await read(client, ref);
      return { ...it, claimed: won ? [it] : [], ...(won ? {} : { lost: true }) };
    }),
  };
}

/**
 * The function whose job an item is, when `done` isn't told, from the tick's
 * own role, so no function is named here: of the role's functions whose work it
 * is (a pull request for one `on` pull requests; a work item for one `on` items
 * that `wants` it, or wants any), the first that writes what done is, else the
 * first, whose done takes the lock off. null when none is.
 */
async function doneBy(client: Client, ref: Ref, role: Role): Promise<SwarmFunction | null> {
  const item = isKey(ref) ? await client.issue(ref) : null;
  const fits = (f: SwarmFunction) => (item ? f.on === 'item' && (!f.wants || f.wants(item)) : f.on === 'pull');
  return role.functions.find((f) => fits(f) && f.complete) ?? role.functions.find(fits) ?? null;
}

/**
 * done: the job's function's Completion, found as doneBy() finds it unless
 * `as` names it; for a function with none, the agent's lock off the item.
 * `args` are done's as the command line has them, the ref first.
 */
export async function complete(runner: Runner, { repo, ref }: Target, args: string[], as?: FunctionName): Promise<Step<CommandOutput>> {
  const client = clientFor(runner, repo);
  const fn = as !== undefined ? FUNCTIONS[as]! : await doneBy(client, ref, runner.role);
  if (!fn) throw new FunctionUsage(`done: none of the ${runner.role.name} role's functions works on ${ref}; say which with --as=<function>.`);
  const out: CommandOutput = fn.complete ? await fn.complete.run(ref, args, { client, me: runner.me }) : await (async () => {
    await release(client, ref, runner.me);
    return { done: true, released: [ref] };
  })();
  return {
    out: { function: fn.name, ...out },
    line: lineOf('done', runner, async () => {
      // A number is a pull request: the swarm's work items have keys.
      const it = { ...await read(client, ref), ...(isKey(ref) ? {} : { type: 'pull' as const }) };
      return {
        ...it, function: fn.name, ...(out.verdict ? { verdict: out.verdict as string } : {}),
        ...(out.released?.length ? { released: out.released.map((r) => (r === ref ? it : item(client.repo, r, 'issue'))) } : {}),
      };
    }),
  };
}

/** finish: every lock of mine off, in every repository, whatever state the work is in. */
export async function end(runner: Runner): Promise<Step<{ finished: true; released: string[] }>> {
  const released = await releaseMine(runner, { soft: false });
  return { out: { finished: true, released: named(released) }, line: lineOf('finish', runner, () => ({ released })) };
}

/** What an agent does with the jobs it is offered. */
export interface Agent {
  /** For a job more offered that can be passed: will it be done by job.minutesToCeiling? next's job isn't asked, as today. */
  fits(job: Chosen): Promise<boolean>;
  /** The work. What to pass done after the ref, and the PRs it opened or pushed to. */
  work(job: Chosen): Promise<{ done: string[]; wrote?: number[] }>;
}

const isJob = (j: Offered | CheckoutJob): j is Chosen => j.job !== 'none' && j.job !== 'checkout';
/** A job's item: its lock, else its pull, else its issue, in its repository. */
const targetOf = (job: Chosen): Target => {
  const fields = job as JobFields;
  return { repo: job.repo, ref: (fields.lock ?? fields.pull ?? fields.issue)! };
};
const wroteTo = (progress: Progress, repo: RepoName, prs: readonly number[]): Progress => {
  if (!prs.length) return progress;
  const wrote = new Map(progress.wrote);
  wrote.set(repo, new Set([...(wrote.get(repo) ?? []), ...prs]));
  return { ...progress, wrote };
};

/** A whole tick in one process: the commands the CLI runs one at a time, in the same order. Returns its event lines. */
export async function run(runner: Runner, agent: Agent, checkout: Checkout | null = null): Promise<CommandLine[]> {
  const lines: CommandLine[] = [];
  const keep = async <T>(step: Step<T>): Promise<T> => {
    if (step.line) lines.push(await step.line());
    return step.out;
  };
  const first = await keep(await begin(runner, checkout, { look: false }));
  let { progress } = first;
  let job = first.job;
  let fromNext = true;
  while (isJob(job)) {
    const target = targetOf(job);
    // A job with no `pass` (hold, merge: they take a moment) can't be passed over, so it isn't asked about.
    if (!fromNext && job.pass && !(await agent.fits(job))) {
      progress = { ...progress, skip: new Set([...progress.skip, skipOf(target.repo, target.ref)]) };   // pass
    } else if (job.claimed || job.lock === undefined || (await keep(await take(runner, { repo: job.repo, ref: job.lock }))).claimed) {
      const { done, wrote = [] } = await agent.work(job);
      if (job.done) await keep(await complete(runner, target, [refTo(runner, target.repo, target.ref), ...done], job.function));
      progress = wroteTo(progress, job.repo, wrote);
    }
    // else: the claim was lost; another agent holds it now, so it isn't offered again.
    fromNext = false;
    job = (await keep(await advance(runner, progress))).job;
  }
  if (job.job === 'checkout') return lines;   // as today: the agent deals with the checkout, then runs next again
  await keep(await end(runner));
  return lines;
}
