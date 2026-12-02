// What each agent.mjs command does, given one workitems.ts tracker() per
// repository (tests pass fakes), and the line it adds to TICK_EVENTS_FILE.
// agent.mjs reads the environment and the checkout, then runs one of these.

import { appendFileSync } from 'node:fs';
import { isKey } from './workitems.ts';
import { closingIssues, DESK, HOLD, linkedPulls, NEEDS_HUMAN, partOfIssues } from './rules.ts';
import { readVerified } from './verified.ts';
import { ITEM_COMMANDS, USAGES, BreakdownUsage, breakdownCommand } from './breakdown.ts';
import { claim, firstJob, heartbeat, mayContinue, nextAcross, queueOf, release, releaseAll } from './tick.ts';
import { snapshot } from './snapshot.ts';
import { config } from './config.ts';
import { FUNCTIONS, FunctionUsage, functionCommands } from './functions/index.ts';
import { readyCounts, roleFunctions } from './engine.ts';
import { inputs } from './args.ts';
import type { CommandOutput } from './args.ts';
import type { CommandLine, EventItem } from './events.ts';
import type { Client } from './client.ts';
import type { NoJob } from './engine.ts';
import type { FunctionName, SwarmFunction } from './functions/types.ts';
import type { PullRequest } from './hosts/types.ts';
import type { Checkout } from './preflight.ts';
import type { Key, Ref, RepoName } from './refs.ts';
import type { Stage } from './trackers/types.ts';

/** What run() is given besides the command line. */
export interface RunCtx {
  clients: Client[];                  // one per repository, the home repository first
  me: string;
  can: ReadonlySet<string>;
  role?: string;
  ceiling: number;
  minutes: number;
  entry: string;                      // how the agent ran agent.mjs
  checkout?: Checkout | null;         // what the preflight found, for next
  swarm?: string | null;              // the tools' commit
}
/** What a command prints: its own JSON. */
export type Out = Record<string, unknown>;
/** A command's result: what it prints, and how to build its events line (null: none). */
export interface RunResult { out: Out; event: (() => Promise<CommandLine>) | null }
/**
 * What the commands read of a job, whichever function's: each field is there on
 * the jobs that carry it (functions/jobs.ts), and on none when there is no job.
 */
type JobFields = {
  job: string; function?: FunctionName; repo?: RepoName; lock?: Ref; pull?: number; issue?: Ref; title?: string;
  why?: string; repos?: NoJob['repos']; released?: string[];
};
/** What a command's line says of itself: done() adds the rest. */
type LineFields = Omit<CommandLine, 'v' | 'at' | 'cmd' | 'role' | 'swarm' | 'rateLimitRemaining' | 'trackerComplexityRemaining'>;

// The functions' own commands (file-design, return-design: breakdown's), which any tick may run.
const OWN = functionCommands();

/**
 * What `then` and `pass` carry, and what `more` reads (args.ts). `started` stays optional:
 * `more` without it still takes the agent's locks off, then answers none and says why.
 */
export const MORE = inputs({
  started: { kind: 'time', hint: 'ISO time' },
  wrote: { kind: 'refs', hint: 'PR numbers' },
  skip: { kind: 'refs', hint: 'work items and PRs' },
});

export const USAGE: string = `Usage: agent.mjs next [--look] | more --started=<ISO time> [--wrote=<PR numbers>] [--skip=<work items and PRs>] | finish | claim <work item or PR> | release <work item or PR> [reason] | needs-human <work item or PR> "<question>" | hold <PR> "<what it waits for>" | done <work item or PR> [--as=<function>] [what it takes] | verified [--repo=<owner/name>] | ${[...ITEM_COMMANDS.map((c) => USAGES[c]), ...Object.values(OWN).map((c) => c.usage)].join(' | ')}`;

/** A command line agent.mjs can't run: it prints the message and exits 2. */
export class UsageError extends Error {}

// Every kind of job a function hands out: each is on one item.
const WORK: string[] = [...new Set(Object.values(FUNCTIONS).flatMap((f) => f.jobs))];
// A work item goes out under its sequence number with its key beside it, so a
// line's repo, number and type still name one thing.
// A title that isn't there costs the field, nothing more.
const item = (repo: RepoName, ref: Ref, type: 'issue' | 'pull', title?: string): EventItem => ({
  ...(isKey(ref) ? { repo, number: Number(ref.split('-').pop()), type: 'issue', key: ref } : { repo, number: ref, type }),
  ...(typeof title === 'string' ? { title } : {}),
});
// A job's item is its lock, else its pull, else its issue; a pull when that number is the job's pull.
// Every job a line names is on an item, and came from across the repositories, which adds its repo.
const jobItem = (job: JobFields) => {
  const number = (job.lock ?? job.pull ?? job.issue)!;
  return item(job.repo!, number, number === job.pull ? 'pull' : 'issue', job.title);
};
// What a next or more line says about the job it offered.
const offered = (out: JobFields): LineFields => ({
  // A job is one of the kinds the line names, or none, or checkout.
  job: out.job as LineFields['job'],
  ...(out.function ? { function: out.function } : {}),
  ...(WORK.includes(out.job) ? jobItem(out) : {}),
  ...(out.job === 'none' ? { why: out.why, skipped: (out.repos ?? []).flatMap((r) => (r.skipped ?? []).map((s) => ({ repo: r.repo, ...s }))) } : {}),
});
const QUEUE_KEPT = 20; // items of the queue a line carries
/**
 * What a tick chose from, for its next or more line. `ready`: how many
 * candidates each of its role's functions could take. For a role that starts
 * work items, `queue` too: the size of the queue of items it could start, its
 * first items, and where the job offered stood in it (null for a job that
 * starts no new item); the runner's refill reads its size. Each is left out
 * when it can't be read: never the line's cost.
 */
async function chosenFrom(
  clients: Client[],
  out: JobFields,
  { me, can, role, wrote, skip }: { me: string; can: ReadonlySet<string>; role: string; wrote?: Map<RepoName, ReadonlySet<number>>; skip?: ReadonlySet<string> },
): Promise<Pick<CommandLine, 'queue' | 'rank' | 'ready'>> {
  const fields: Pick<CommandLine, 'queue' | 'rank' | 'ready'> = {};
  if (roleFunctions(role).functions.some((f) => f.queues)) {
    try {
      const items = await queueOf(clients, { me, can });
      const at = items.findIndex((i) => out.job === 'implement' && i.repo === out.repo && i.key === out.issue);
      Object.assign(fields, { queue: { size: items.length, items: items.slice(0, QUEUE_KEPT) }, rank: at < 0 ? null : at + 1 });
    } catch (e) {
      console.error(`events: queue: ${(e as Error).message}`);
    }
  }
  try {
    const except = out.repo ? { repo: out.repo, refs: [out.lock, out.pull, out.issue].filter((r): r is Ref => r != null) } : null;
    fields.ready = await readyCounts(clients, { me, can, role, wrote, skip, except });
  } catch (e) {
    console.error(`events: ready: ${(e as Error).message}`);
  }
  return fields;
}
// The item a claim, release or handoff acted on, for its line: a work item as
// the tracker last read it during the command, a PR from one more read of it.
const read = async (client: Client, ref: Ref): Promise<EventItem> => {
  if (isKey(ref)) return item(client.repo, ref, 'issue', client.seen?.(ref)?.title);
  const i = await client.issue(ref);
  return item(client.repo, ref, i.pull_request ? 'pull' : 'issue', i.title);
};
/**
 * A line with what ties each of its items to the other tracker: a pull request
 * gets `workItem`, the key its body closes or is part of, and a work item gets
 * `pulls`, the numbers of the open pull requests that name it. Neither is there
 * when nothing links. One read of each repository's open pull requests; a
 * repository that can't be read costs its links, not the line.
 */
async function withLinks(clients: Client[], line: LineFields): Promise<LineFields> {
  const open = new Map<RepoName, Promise<PullRequest[]>>(); // repo -> its open pull requests, read once
  const pullsOf = (repo: RepoName) => {
    // A repository none of the clients is throws inside, and reads as no pull requests.
    if (!open.has(repo)) open.set(repo, (async () => clients.find((c) => c.repo === repo)!.openPulls())().catch(() => []));
    return open.get(repo)!;
  };
  const link = async (it: Partial<EventItem>): Promise<Pick<EventItem, 'workItem' | 'pulls'>> => {
    if (it?.type !== 'issue' && it?.type !== 'pull') return {};
    const pulls = await pullsOf(it.repo!); // an issue or a pull: an item, with its repo
    if (it.type === 'pull') {
      const body = pulls.find((p) => p.number === it.number)?.body;
      const workItem = [...closingIssues(body), ...partOfIssues(body)].find(isKey);
      return workItem ? { workItem } : {};
    }
    const numbers = (linkedPulls(pulls).get((it.key ?? it.number)!) ?? []).map((p) => p.number);
    return numbers.length ? { pulls: numbers } : {};
  };
  const each = async (items: EventItem[]): Promise<EventItem[]> => Promise.all(items.map(async (it) => ({ ...it, ...await link(it) })));
  return {
    ...line,
    ...await link(line),
    ...(line.claimed ? { claimed: await each(line.claimed) } : {}),
    ...(line.released ? { released: await each(line.released) } : {}),
  };
}

/** The least any of the clients has left of a budget, or null before any response. */
const least = (clients: Client[], budget: 'rateLimitRemaining' | 'workItemsComplexityRemaining') => {
  const left = clients.map((c) => c[budget]?.()).filter((n): n is number => n != null);
  return left.length ? Math.min(...left) : null;
};

/**
 * Run one command. ctx: { clients (the home repository's first), me, can,
 * role, ceiling, minutes, entry (how the agent ran agent.mjs), checkout (what
 * the preflight found, for next), swarm (the tools' commit) }. Returns { out, event }: `out` is what the
 * command prints, and event() builds its TICK_EVENTS_FILE line, so nothing
 * extra is asked of GitHub unless that file is set (withLinks reads the open
 * pull requests there); null for a handoff that failed.
 */
export async function run(given: string, args: string[], { clients, me, can, role = 'general', ceiling, minutes, entry, checkout = null, swarm = null }: RunCtx): Promise<RunResult> {
  const cmd = given === 'shaped' ? 'submit' : given; // its old name still works
  const gh = clients[0]!; // the home repository: the Agent desk and its heartbeats live there
  // "ABC-12" is a work item; "57" a pull request in the home repository,
  // "acme/api#57" one in its own.
  const ref = (text: string | undefined): { client: Client; number: Ref } => {
    if (isKey(text)) return { client: clients.find((c) => c.items?.owns(text)) ?? gh, number: text };
    const m = /^(?:([\w.-]+\/[\w.-]+)#)?(\d+)$/.exec(text ?? '');
    const client = m && clients.find((c) => c.repo === (m[1] ?? gh.repo));
    if (!client) throw new UsageError(`${cmd} needs a work item's key (ABC-12), a PR number, or owner/name#number for one of: ${clients.map((c) => c.repo).join(', ')}.`);
    return { client, number: Number(m![2]) }; // a client was found, so the pattern matched
  };
  const done = (out: Out, fields: () => LineFields | Promise<LineFields>): RunResult => ({ out, event: async (): Promise<CommandLine> => {
    const line = await withLinks(clients, await fields());
    const complexity = least(clients, 'workItemsComplexityRemaining');
    return {
      v: 1, at: new Date().toISOString(), cmd, role, ...line, ...(swarm ? { swarm } : {}), rateLimitRemaining: least(clients, 'rateLimitRemaining'),
      ...(complexity === null ? {} : { trackerComplexityRemaining: complexity }),
    };
  } });
  const releaseMine = async (soft: boolean): Promise<EventItem[]> => {
    const released: EventItem[] = [];
    for (const c of clients) {
      const items = await (soft ? releaseAll(c, me).catch(() => []) : releaseAll(c, me));
      released.push(...items.map((i) => item(c.repo, i.number, i.type, i.title)));
    }
    return released;
  };
  // What the job was chosen from, read through the same snapshots as the choice.
  const choice = (views: Client[], out: JobFields, seen: { wrote?: Map<RepoName, ReadonlySet<number>>; skip?: ReadonlySet<string> } = {}) => chosenFrom(views, out, { me, can, role, ...seen });
  const named = (items: EventItem[]) => items.map((i) => i.key ?? `${i.repo}#${i.number}`);
  // How a command line names a job's item: `ref` above reads it back.
  const refTo = (repo: RepoName | undefined, number: Ref) => (isKey(number) || repo === gh.repo ? `${number}` : `${repo}#${number}`);
  // The commands a job carries: `done` where its function writes what done is
  // (a review's verdict, a pm's submit), `then` once it is done, `pass` when it isn't taken.
  const after = (out: JobFields, { started, wrote = [], skip = [] }: { started?: string; wrote?: string[]; skip?: string[] }) => {
    // MORE (args.ts) writes what `more` parses: the two can't drift apart.
    const more = (passed: string[]) => `node ${entry} more ${MORE.format({ started, wrote, skip: passed })}`;
    const fn: SwarmFunction | undefined = out.function ? FUNCTIONS[out.function] : undefined;
    const canPass = fn ? fn.passable : !['hold', 'merge'].includes(out.job); // these take a moment
    const at = refTo(out.repo, (out.lock ?? out.pull ?? out.issue)!); // a job is on an item
    return {
      ...(fn?.complete ? { done: `node ${entry} done ${at} --as=${fn.name}${fn.complete.usage ? ` ${fn.complete.usage}` : ''}` } : {}),
      then: more(skip),
      ...(canPass ? { pass: more([...skip, at]) } : {}),
    };
  };

  if (cmd === 'next') {
    // A failed heartbeat must not cost the tick. A role can be kept off the desk (`heartbeat: false`).
    if (config.roles[role]?.heartbeat !== false) await heartbeat(gh, me).catch((e: Error) => console.error(`heartbeat: ${e.message}`));
    const claimed: EventItem[] = [];
    const views = clients.map((c) => snapshot(c)); // after the heartbeat, its one write
    const out = (await firstJob(views, checkout, { me, can, role, doClaim: !args.includes('--look'), onClaim: (repo, job) => claimed.push(jobItem({ ...job, repo })) })) as JobFields & Out;
    // One job doesn't end the tick; say when it began so `more` can budget it.
    if (out.job !== 'none' && out.job !== 'checkout') Object.assign(out, { minutesToCeiling: ceiling, ...after(out, { started: new Date().toISOString() }) });
    return done(out, async () => ({ ...offered(out), claimed, ...(out.job === 'checkout' ? {} : await choice(views, out)) }));
  }
  if (cmd === 'more') {
    // After any job: the next one, unless this tick's time is spent. It only
    // looks: the agent claims an issue itself once it judges that it fits.
    const flags = MORE.parse(args);
    // The PRs it wrote: what --wrote names, a key among them included, which matches no PR.
    const wrote = new Map<RepoName, Set<Ref>>();
    for (const text of flags.wrote ?? []) {
      const { client, number } = ref(text);
      wrote.set(client.repo, (wrote.get(client.repo) ?? new Set()).add(number));
    }
    // What it passed over this tick, which isn't offered again.
    const skip = flags.skip ?? [];
    const passed = skip.map((text) => {
      const { client, number } = ref(text);
      return isKey(number) ? number : `${client.repo}#${number}`;
    });
    const room = mayContinue({ startedAt: flags.started, minutes, ceiling });
    // The job before this one is finished and pushed, so its lock comes off:
    // the label says someone is on the work now, and nobody is.
    const released = await releaseMine(true);
    const views = clients.map((c) => snapshot(c)); // after the releases, so they read as released
    const asked = wrote as Map<RepoName, ReadonlySet<number>>;
    const out = (room.ok ? await nextAcross(views, { me, can, role, wrote: asked, skip: new Set(passed), doClaim: false }) : { job: 'none', why: room.why }) as JobFields & Out;
    if (released.length) out.released = named(released);
    if (out.job !== 'none') {
      Object.assign(out, {
        minutesToCeiling: room.left,
        fit: `Start this only if you judge it will be done, pushed and its PR updated within minutesToCeiling; otherwise run pass for the next one, and end the tick when none fits.${out.lock ? ` If you start it, run claim ${refTo(out.repo, out.lock)} first.` : ''}`,
        ...after(out, { started: flags.started, wrote: flags.wrote, skip }),
      });
    }
    return done(out, async () => ({ ...offered(out), released, ...(passed.length ? { passed } : {}), ...(room.ok ? await choice(views, out, { wrote: asked, skip: new Set(passed) }) : {}) }));
  }
  if (cmd === 'finish') {
    // The end of a tick: every lock of mine comes off, whatever state the work is in.
    const released = await releaseMine(false);
    return done({ finished: true, released: named(released) }, () => ({ released }));
  }
  if (cmd === 'claim') {
    const { client, number } = ref(args[0]);
    const won = await claim(client, number, me);
    return done({ repo: client.repo, issue: number, claimed: won }, async () => {
      const it = await read(client, number);
      return { ...it, claimed: won ? [it] : [], ...(won ? {} : { lost: true }) };
    });
  }
  if (cmd === 'release') {
    const { client, number } = ref(args[0]);
    await release(client, number, me, args.slice(1).join(' '));
    return done({ repo: client.repo, issue: number, released: true }, async () => {
      const it = await read(client, number);
      return { ...it, released: [it] };
    });
  }
  if (cmd === 'needs-human' || cmd === 'hold') {
    // A handoff: the comment first, then the label, which pages the owner
    // (needs-human) with the latest comment as its text. A work item isn't
    // labelled: it moves to Needs Human, and the owner moves it on.
    const { client, number } = ref(args[0]);
    const text = args.slice(1).join(' ').trim();
    if (!text) throw new UsageError(`Usage: agent.mjs ${cmd} <${cmd === 'hold' ? 'PR' : 'work item or PR'}> "<${cmd === 'hold' ? 'what it waits for' : 'question'}>"`);
    if (cmd === 'hold' && isKey(number)) throw new UsageError('hold is for a PR; a work item waiting on a person is needs-human.');
    const label = cmd === 'hold' ? HOLD : NEEDS_HUMAN;
    const blocks = cmd === 'needs-human' && isKey(number);
    const out: { repo: RepoName; issue: Ref; stage?: Stage | null; label?: string; labelled?: boolean; commented: boolean; error?: string } = {
      repo: client.repo, issue: number, ...(blocks ? { stage: null } : { label, labelled: false }), commented: false,
    };
    try {
      await client.comment(number, `${text}\n\n<!-- agent: ${me} -->`);
      out.commented = true;
      if (blocks) {
        out.stage = await client.setStage(number as Key, 'needs-human'); // blocks: a work item
      } else {
        await client.addLabel(number, label);
        out.labelled = true;
      }
    } catch (e) {
      out.error = (e as Error).message;
    }
    // Not handed off until the label is on or the item in Needs Human: no line for the runner to count.
    if (!out.labelled && out.stage !== 'needs-human') return { out, event: null };
    return done(out, () => read(client, number));
  }
  if (cmd === 'verified') {
    // The newest commit with no unwalked or failed work in it, as the sweep last recorded it on that
    // repository's Agent desk (verified.ts). Only read here: the sweep is what sees every merge.
    const name = args.find((a) => a.startsWith('--repo='))?.slice(7);
    const client = name ? clients.find((c) => c.repo === name) : gh;
    if (!client) throw new UsageError(`verified --repo=${name}: not one of ${clients.map((c) => c.repo).join(', ')}.`);
    const [desk] = await client.openIssues([DESK]);
    const stored = desk ? [desk.body ?? '', ...(await client.comments(desk.number)).map((c) => c.body ?? '')].join('\n') : '';
    const verified = readVerified(stored);
    const out = verified
      ? { repo: client.repo, ...verified }
      : { repo: client.repo, commit: null, why: desk ? 'the sweep has recorded no verified commit yet: it does where a role runs ui-review' : 'no Agent desk here' };
    return { out, event: null };
  }
  if (cmd === 'done') {
    // A job done: its function's completion (`--as`, else the function whose
    // work the item is), or, for a function with none, the agent's lock off it.
    const { client, number } = ref(args.find((a) => !a.startsWith('--')));
    const as = args.find((a) => a.startsWith('--as='))?.slice(5);
    if (as !== undefined && !Object.hasOwn(FUNCTIONS, as)) throw new UsageError(`done --as=${as}: no such function (${Object.keys(FUNCTIONS).join(', ')}).`);
    const fn = as !== undefined ? FUNCTIONS[as]! : await doneBy(client, number, role);
    if (!fn) throw new UsageError(`done: none of the ${role} role's functions works on ${number}; say which with --as=<function>.`);
    let out: CommandOutput;
    try {
      out = fn.complete ? await fn.complete.run(number, args, { client, me }) : await (async () => {
        await release(client, number, me);
        return { done: true, released: [number] };
      })();
    } catch (e) {
      if (e instanceof FunctionUsage) throw new UsageError(e.message);
      throw e;
    }
    return done({ function: fn.name, ...out }, async () => {
      // A number is a pull request: the swarm's work items have keys.
      const it = { ...await read(client, number), ...(isKey(number) ? {} : { type: 'pull' as const }) };
      return { ...it, function: fn.name, ...(out.verdict ? { verdict: out.verdict as string } : {}), ...(out.released?.length ? { released: out.released.map((r) => (r === number ? it : item(client.repo, r, 'issue'))) } : {}) };
    });
  }
  const owned = Object.hasOwn(OWN, cmd) ? OWN[cmd] : null;
  if ((ITEM_COMMANDS as string[]).includes(cmd) || owned) {
    const text = args.find((a) => !a.startsWith('--'));
    if (!isKey(text)) throw new UsageError(`${cmd} needs a work item's key (ABC-12). ${USAGE}`);
    const { client } = ref(text);
    let out: CommandOutput;
    try {
      out = owned ? await owned.run(args, { client, me }) : await breakdownCommand(cmd, args, { client, me });
    } catch (e) {
      if (e instanceof BreakdownUsage) throw new UsageError(e.message);
      throw e;
    }
    // Reading a work item is no event; changing one is. Its line names the
    // function a command is of, what lock it took off (submit, file-design,
    // return-design), and what it handed to another function.
    if (cmd === 'show' || cmd === 'images') return { out, event: null };
    return done(out, () => ({
      ...item(client.repo, text, 'issue', client.seen?.(text)?.title),
      ...(owned ? { function: owned.function } : {}),
      ...(out.released?.length ? { released: out.released.map((k) => item(client.repo, k, 'issue')) } : {}),
      ...(owned?.handsTo && out.returnedTo ? { handedTo: { function: owned.handsTo, ...item(client.repo, out.returnedTo as Key, 'issue', client.seen?.(out.returnedTo as Key)?.title) } } : {}),
    }));
  }
  throw new UsageError(USAGE);
}

/**
 * The function whose job an item is, when `done` isn't told, from the tick's
 * own role, so no function is named here: of the role's functions whose work it
 * is (a pull request for one `on` pull requests; a work item for one `on` items
 * that `wants` it, or wants any), the first that writes what done is, else the
 * first, whose done takes the lock off. null when none is.
 */
async function doneBy(client: Client, number: Ref, role: string): Promise<SwarmFunction | null> {
  const item = isKey(number) ? await client.issue(number) : null;
  const fits = (f: SwarmFunction) => (item ? f.on === 'item' && (!f.wants || f.wants(item)) : f.on === 'pull');
  const functions = roleFunctions(role).functions;
  return functions.find((f) => fits(f) && f.complete) ?? functions.find(fits) ?? null;
}

/**
 * Append a command's line to `file` (TICK_EVENTS_FILE), when it is set. A
 * failure is one line on stderr and never the command's.
 */
export async function writeEvent(file: string | undefined, event: RunResult['event']): Promise<void> {
  if (!file || !event) return;
  try {
    appendFileSync(file, `${JSON.stringify(await event())}\n`);
  } catch (e) {
    console.error(`events: ${(e as Error).message}`);
  }
}
