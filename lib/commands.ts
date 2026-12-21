// What each agent.ts command does, given who is running (a Runner: the role,
// the agent, and one joinClient() (client.ts) per repository; tests pass fakes),
// and the line it adds to TICK_EVENTS_FILE. agent.ts reads the environment
// and the checkout, then runs one of these. The tick's own commands (next,
// more, claim, done, finish) are steps of the loop every role runs
// (roles/tick.ts), one call each; the rest are here.

import { appendFileSync } from 'node:fs';
import { isKey } from './trackers/index.ts';
import { DESK, HOLD, NEEDS_HUMAN } from './rules.ts';
import { readVerified } from './verified.ts';
import { ITEM_COMMANDS, USAGES, BreakdownUsage, breakdownCommand } from './breakdown.ts';
import { release } from './locks.ts';
import { FUNCTIONS, FunctionUsage, functionCommands } from './functions/index.ts';
import { MORE, advance, begin, complete, end, take } from './roles/tick.ts';
import { item, lineOf, read } from './roles/lines.ts';
import { snapshot } from './snapshot.ts';
import type { CommandOutput } from './args.ts';
import type { CommandLine } from './events.ts';
import type { Client } from './client.ts';
import type { FunctionName } from './functions/types.ts';
import type { Checkout } from './preflight.ts';
import type { Key, Ref, RepoName } from './refs.ts';
import type { Stage } from './trackers/types.ts';
import type { LineFields } from './roles/lines.ts';
import type { Progress, Runner } from './roles/tick.ts';

export { MORE } from './roles/tick.ts';

/** What run() is given besides the command line: who is running, and what the preflight found, for next. */
export interface RunCtx extends Runner { checkout?: Checkout | null }
/** What a command prints: its own JSON. */
export type Out = Record<string, unknown>;
/** A command's result: what it prints, and how to build its events line (null: none). */
export interface RunResult { out: Out; event: (() => Promise<CommandLine>) | null }

// The functions' own commands (file-design, return-design: breakdown's), which any tick may run.
const OWN = functionCommands();

export const USAGE: string = `Usage: agent.ts next [--look] | waiting [role] | candidates [role] | more --started=<ISO time> [--wrote=<PR numbers>] [--skip=<work items and PRs>] | finish | claim <work item or PR> | release <work item or PR> [reason] | needs-human <work item or PR> "<question>" | hold <PR> "<what it waits for>" | done <work item or PR> [--as=<function>] [what it takes] | verified [--repo=<owner/name>] | ${[...ITEM_COMMANDS.map((c) => USAGES[c]), ...Object.values(OWN).map((c) => c.usage)].join(' | ')}`;

/** A command line agent.ts can't run: it prints the message and exits 2. */
export class UsageError extends Error {}

/**
 * Run one command. Returns { out, event }: `out` is what the command prints,
 * and event() builds its TICK_EVENTS_FILE line, so nothing extra is asked of
 * GitHub unless that file is set (its links read the open pull requests);
 * null for a command that changed nothing, or a handoff that failed.
 */
export async function run(given: string, args: string[], { checkout = null, ...runner }: RunCtx): Promise<RunResult> {
  const cmd = given === 'shaped' ? 'submit' : given; // its old name still works
  const { clients, me } = runner;
  const gh = clients[0]!; // the home repository
  // "ABC-12" is a work item; "57" a pull request in the home repository,
  // "acme/api#57" one in its own.
  const ref = (text: string | undefined): { client: Client; number: Ref } => {
    if (isKey(text)) return { client: clients.find((c) => c.items?.owns(text)) ?? gh, number: text };
    const m = /^(?:([\w.-]+\/[\w.-]+)#)?(\d+)$/.exec(text ?? '');
    const client = m && clients.find((c) => c.repo === (m[1] ?? gh.repo));
    if (!client) throw new UsageError(`${cmd} needs a work item's key (ABC-12), a PR number, or owner/name#number for one of: ${clients.map((c) => c.repo).join(', ')}.`);
    return { client, number: Number(m![2]) }; // a client was found, so the pattern matched
  };
  const done = (out: Out, fields: () => LineFields | Promise<LineFields>): RunResult => ({ out, event: lineOf(cmd, runner, fields) });

  if (cmd === 'next') {
    const { out, line } = await begin(runner, checkout, { look: args.includes('--look') });
    return { out: { ...out.job }, event: line };
  }
  if (cmd === 'waiting') {
    // The job a tick of this role would be handed now, or why none: read only, no heartbeat, no lock.
    const { out } = await begin(runner, null, { look: true, beat: false });
    return { out: { ...out.job }, event: null };
  }
  if (cmd === 'candidates') {
    // Everything each of the role's functions could act on, in its order, and why not where it can't: read only, like waiting.
    const views = clients.map((c) => snapshot(c));
    return { out: { role: runner.role.name, candidates: await runner.role.list(views, { me, can: runner.can, wrote: new Map(), skip: new Set() }) }, event: null };
  }
  if (cmd === 'more') {
    // After any job: the next one, unless this tick's time is spent. It only
    // looks: the agent claims an issue itself once it judges that it fits.
    const flags = MORE.parse(args);
    // The PRs it wrote, by repository. A key among them would match no PR, so it is left out.
    const wrote = new Map<RepoName, Set<number>>();
    for (const text of flags.wrote ?? []) {
      const { client, number } = ref(text);
      if (typeof number === 'number') wrote.set(client.repo, (wrote.get(client.repo) ?? new Set()).add(number));
    }
    // What it passed over this tick, which isn't offered again.
    const skip = new Set((flags.skip ?? []).map((text) => {
      const { client, number } = ref(text);
      return isKey(number) ? number : `${client.repo}#${number}`;
    }));
    const progress: Progress = { started: flags.started ?? null, wrote, skip };
    const { out, line } = await advance(runner, progress);
    return { out: { ...out.job }, event: line };
  }
  if (cmd === 'finish') {
    const { out, line } = await end(runner);
    return { out, event: line };
  }
  if (cmd === 'claim') {
    const { client, number } = ref(args[0]);
    const { out, line } = await take(runner, { repo: client.repo, ref: number });
    return { out, event: line };
  }
  if (cmd === 'done') {
    // A job done: its function's completion (`--as`, else the function whose
    // work the item is), or, for a function with none, the agent's lock off it.
    const { client, number } = ref(args.find((a) => !a.startsWith('--')));
    const as = args.find((a) => a.startsWith('--as='))?.slice(5);
    if (as !== undefined && !Object.hasOwn(FUNCTIONS, as)) throw new UsageError(`done --as=${as}: no such function (${Object.keys(FUNCTIONS).join(', ')}).`);
    try {
      const { out, line } = await complete(runner, { repo: client.repo, ref: number }, args, as as FunctionName | undefined);
      return { out, event: line };
    } catch (e) {
      if (e instanceof FunctionUsage) throw new UsageError(e.message);
      throw e;
    }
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
    if (!text) throw new UsageError(`Usage: agent.ts ${cmd} <${cmd === 'hold' ? 'PR' : 'work item or PR'}> "<${cmd === 'hold' ? 'what it waits for' : 'question'}>"`);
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
    // The question rides on the line: the tick runner pages the owner with it.
    return done(out, async () => ({ ...(await read(client, number)), why: text }));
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
  const owned = Object.hasOwn(OWN, cmd) ? OWN[cmd] : null;
  if ((ITEM_COMMANDS as string[]).includes(cmd) || owned) {
    const text = args.find((a) => !a.startsWith('--'));
    if (!isKey(text)) throw new UsageError(`${cmd} needs a work item's key (ABC-12). ${USAGE}`);
    const { client } = ref(text);
    let out: CommandOutput;
    try {
      out = owned ? await owned.run(args, { client, me }) : await breakdownCommand(cmd, args, { client, me });
    } catch (e) {
      if (e instanceof BreakdownUsage || e instanceof FunctionUsage) throw new UsageError(e.message);
      throw e;
    }
    // Reading a work item is no event; changing one is. Its line names the
    // function a command is of, what lock it took off (submit, file-design,
    // return-design), and what it handed to another function.
    if (['show', 'images', 'checklist'].includes(cmd)) return { out, event: null };
    return done(out, () => ({
      ...item(client.repo, text, 'issue', client.seen?.(text)?.title),
      ...(owned ? { function: owned.function } : {}),
      ...(out.released?.length ? { released: out.released.map((k) => item(client.repo, k, 'issue')) } : {}),
      // Work filed straight into Todo for an approved item: the tick runner tells the owner.
      ...(cmd === 'create' && out.ready && out.created ? { filedReady: item(client.repo, out.created as Key, 'issue', out.title as string) } : {}),
      ...(owned?.handsTo && out.returnedTo ? { handedTo: { function: owned.handsTo, ...item(client.repo, out.returnedTo as Key, 'issue', client.seen?.(out.returnedTo as Key)?.title) } } : {}),
    }));
  }
  throw new UsageError(USAGE);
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
