// Every function a role can run (docs/specs/2026-11-29-roles-and-functions.md).
// A function is one kind of work an agent can be handed. It finds its work,
// says why an item isn't its work, orders what it could do, says whether it
// locks, and builds the job the agent reads. The engine (engine.ts) runs a
// role's functions in order; nothing outside this directory knows one by name.
//
// The list is fixed here, in code: a pull request must never be able to change
// the rules that guard its own merge, so no function is loaded from anywhere
// else. A new function is a module in this directory and one line below; the
// contract test (test/functions.test.mjs) holds it to the typedef.

import fix from './fix.ts';
import autoMerge from './auto-merge.ts';
import review from './review.ts';
import resume from './resume.ts';
import start from './start.ts';
import breakdown from './breakdown.ts';
import techDesign from './tech-design.ts';
import uiReview from './ui-review.ts';
import { STAGES } from '../workitems.ts';
import type { Untyped } from '../untyped.ts';

export { FunctionUsage } from './usage.ts';

/**
 * @typedef {object} Candidate  Something a function could act on, in one repository.
 * @property {string | number} ref        a work item's key, or a PR number in this repository
 * @property {string | null} why          null: it can be taken now. Otherwise why not, which `next` lists as skipped.
 * @property {string | number | null} focus  the item in focus that puts it in focus, or null
 * @property {number} [weight]            how it compares with other repositories' first candidates of the same
 *                                        function: higher first, the earlier repository on a tie
 * @property {string | number} [lock]     what the engine locks before offering it, when the function locks
 * @property {boolean} [mine]             my lock is on it already: picked back up, not claimed again
 * @property {object} [read]              whatever offer() needs that candidates() has read already
 *
 * @typedef {object} Ctx  What the engine passes every function, for one repository.
 * @property {string} me
 * @property {Set<string>} can            AGENT_CAN
 * @property {Set<number>} wrote          PRs of this repository this session opened or pushed to
 * @property {Set<string>} skip           what this session passed over: keys and owner/name#number
 * @property {'all' | 'focus' | 'beyond'} scope  what the role is asked for: with `focus`, only work in focus; with
 *                                        `beyond`, work outside focus too (a focus-first role with nothing in focus to take)
 *
 * @typedef {object} SwarmFunction
 * @property {string} name                its name in the roles, the events and the metrics
 * @property {string} summary             what it does, as the Roles table says it ("reviews"); its whole
 *                                        section of the protocol is templates/functions/<name>.md
 * @property {string[]} jobs              the kinds of job it hands out (a job's `job` field)
 * @property {'pull' | 'item'} on         what its jobs are about
 * @property {boolean} locks              whether taking its job puts the agent's label on
 * @property {boolean} passable           whether the agent may pass over its job (`pass`)
 * @property {boolean} [queues]           its candidates are the work items a run could start: what an
 *                                        events line records as `queue` (agent-runner's refill counts it)
 * @property {string[]} [holds]           the stages a work item may be locked in while it does it
 * @property {(item: object) => boolean} [wants]  which items `holds` is about, when not every one
 * @property {(view: object, ctx: Ctx) => Promise<Candidate[]>} candidates
 *   Everything it could act on in one repository, those that can be taken first, best first; then
 *   those it couldn't take that are worth saying why. Reads only through `view` (a snapshot), and writes nothing.
 * @property {(c: Candidate, view: object, ctx: Ctx) => Promise<object>} offer
 *   The job for one candidate, after the engine has claimed its lock.
 * @property {(ctx: Ctx) => string} [idle]
 *   Why there is nothing to do, when this is the last of a role's functions that says.
 * @property {(pr: object, reviews: object[]) => ({ state: string, description: string } | null)} [gate]
 *   Its part of the `reviewed` status for a PR, or null when it doesn't apply (rules.ts, verdictGate)
 * @property {(ref: string | number, args: string[], ctx: { client: object, me: string }) => Promise<object>} [complete]
 *   `agent.mjs done <ref> --as=<name>`: what the tools write when its job is done; `released` (refs) is
 *   what it took the lock off. Without one, done takes the agent's lock off the item.
 * @property {string} [doneArgs]          what `done` takes besides the ref, for the `done` a job carries
 * @property {Record<string, FunctionCommand>} [commands]
 *   agent.mjs commands of its own, which any tick may run, as before; usage and dispatch come from here
 * @property {(view: object, ctx: { now: number, limits: object, released?: Set }) => Promise<DeskLine[]>} [overdue]
 *   What of its work has waited too long, for the sweep's Agent desk; `limits` are the sweep's, in hours.
 *
 * @typedef {object} FunctionCommand
 * @property {string} usage               how it is run, starting with its name
 * @property {(args: string[], ctx: { client: object, me: string }) => Promise<object>} run
 *   what it prints; `released` (keys) is what it took the agent's lock off
 * @property {string} [handsTo]           the function it hands the work on to (its `returnedTo` item)
 *
 * @typedef {{ section: string, key: string, line: string, number?: string | number, agent?: string, since?: string }} DeskLine
 *   `key` is what the desk tells one line from another by, across runs (`review:57`, `ready:COU-12`)
 */

/** @type {Record<string, SwarmFunction>} */
export const FUNCTIONS: Record<string, Untyped> = Object.fromEntries([fix, autoMerge, review, resume, start, breakdown, techDesign, uiReview].map((f) => [f.name, f]));

const NAME = /^[a-z][a-z0-9-]*$/;

/** Throws unless `f` is a function the engine can run: the contract the test holds every one to. */
export function assertFunction(f) {
  const fail = (why) => { throw new Error(`function ${f?.name ?? '?'}: ${why}`); };
  if (!NAME.test(f?.name ?? '')) fail('a name of lower-case letters, digits and hyphens');
  if (typeof f.summary !== 'string' || !f.summary) fail('summary: what it does, in a few words');
  if (!Array.isArray(f.jobs) || !f.jobs.length || !f.jobs.every((j) => NAME.test(j))) fail('jobs: the kinds of job it hands out');
  if (!['pull', 'item'].includes(f.on)) fail("on: 'pull' or 'item'");
  for (const k of ['locks', 'passable']) if (typeof f[k] !== 'boolean') fail(`${k}: true or false`);
  if (f.queues !== undefined && typeof f.queues !== 'boolean') fail('queues: true or false');
  if (f.holds && !f.holds.every((s) => STAGES.includes(s))) fail(`holds: stages among ${STAGES.join(', ')}`);
  if (typeof f.candidates !== 'function') fail('candidates()');
  // A candidate carries its own offer() (spec, "Functions"): one on the function is the old contract.
  if ('offer' in f) fail('offer() belongs on each candidate, not on the function')
  for (const k of ['idle', 'wants', 'overdue', 'gate']) if (f[k] && typeof f[k] !== 'function') fail(`${k}(), when there is one`);
  if (f.complete !== undefined && (typeof f.complete?.usage !== 'string' || typeof f.complete.run !== 'function')) fail('complete: a Completion (args.ts), { usage, run }');
  for (const [name, c] of Object.entries<Untyped>(f.commands ?? {})) {
    if (!NAME.test(name) || typeof c?.usage !== 'string' || !c.usage.startsWith(`${name} `) || typeof c.run !== 'function') fail(`commands.${name}: { usage: "${name} …", run() }`);
    if (c.handsTo !== undefined && !NAME.test(c.handsTo)) fail(`commands.${name}.handsTo: a function's name`);
  }
  return f;
}

/**
 * Every function's own commands, by name: { usage, run, handsTo, function }.
 * Two functions can't both have one.
 */
export function functionCommands(functions = Object.values(FUNCTIONS)) {
  const out: Record<string, Untyped> = {};
  for (const f of functions) {
    for (const [name, c] of Object.entries<Untyped>(f.commands ?? {})) {
      if (out[name]) throw new Error(`agent.mjs ${name}: both ${out[name].function} and ${f.name} have it`);
      out[name] = { ...c, function: f.name };
    }
  }
  return out;
}
