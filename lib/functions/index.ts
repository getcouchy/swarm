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
import type { Stage } from '../trackers/types.ts';
import type { FunctionName, SwarmFunction } from './types.ts';
import type { FunctionCommand } from '../args.ts';

export { FunctionUsage } from './usage.ts';

// The contract every function meets (SwarmFunction, Candidate, Ctx, DeskLine) is in types.ts.
export const FUNCTIONS: Record<string, SwarmFunction> = Object.fromEntries([fix, autoMerge, review, resume, start, breakdown, techDesign, uiReview].map((f) => [f.name, f]));

const NAME = /^[a-z][a-z0-9-]*$/;

/** Throws unless `f` is a function the engine can run: the contract the test holds every one to. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a validator: f is whatever it is handed
export function assertFunction(f: any): SwarmFunction {
  const fail = (why: string): never => { throw new Error(`function ${f?.name ?? '?'}: ${why}`); };
  if (!NAME.test(f?.name ?? '')) fail('a name of lower-case letters, digits and hyphens');
  if (typeof f.summary !== 'string' || !f.summary) fail('summary: what it does, in a few words');
  if (!Array.isArray(f.jobs) || !f.jobs.length || !f.jobs.every((j: unknown) => typeof j === 'string' && NAME.test(j))) fail('jobs: the kinds of job it hands out');
  if (!['pull', 'item'].includes(f.on)) fail("on: 'pull' or 'item'");
  for (const k of ['locks', 'passable']) if (typeof f[k] !== 'boolean') fail(`${k}: true or false`);
  if (f.queues !== undefined && typeof f.queues !== 'boolean') fail('queues: true or false');
  if (f.holds && !f.holds.every((s: Stage) => STAGES.includes(s))) fail(`holds: stages among ${STAGES.join(', ')}`);
  if (typeof f.candidates !== 'function') fail('candidates()');
  // A candidate carries its own offer() (spec, "Functions"): one on the function is the old contract.
  if ('offer' in f) fail('offer() belongs on each candidate, not on the function')
  for (const k of ['idle', 'wants', 'overdue', 'gate']) if (f[k] && typeof f[k] !== 'function') fail(`${k}(), when there is one`);
  if (f.complete !== undefined && (typeof f.complete?.usage !== 'string' || typeof f.complete.run !== 'function')) fail('complete: a Completion (args.ts), { usage, run }');
  for (const [name, c] of Object.entries<any>(f.commands ?? {})) {
    if (!NAME.test(name) || typeof c?.usage !== 'string' || !c.usage.startsWith(`${name} `) || typeof c.run !== 'function') fail(`commands.${name}: { usage: "${name} …", run() }`);
    if (c.handsTo !== undefined && !NAME.test(c.handsTo)) fail(`commands.${name}.handsTo: a function's name`);
  }
  return f;
}

/**
 * Every function's own commands, by name: { usage, run, handsTo, function }.
 * Two functions can't both have one.
 */
export function functionCommands(functions: SwarmFunction[] = Object.values(FUNCTIONS)): Record<string, FunctionCommand & { function: FunctionName }> {
  const out: Record<string, FunctionCommand & { function: FunctionName }> = {};
  for (const f of functions) {
    for (const [name, c] of Object.entries(f.commands ?? {})) {
      if (out[name]) throw new Error(`agent.mjs ${name}: both ${out[name].function} and ${f.name} have it`);
      out[name] = { ...c, function: f.name };
    }
  }
  return out;
}
