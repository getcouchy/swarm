// Every function a role can run (docs/specs/2026-11-29-roles-and-functions.md).
// A function is one kind of work an agent can be handed. It finds its work,
// says why an item isn't its work, orders what it could do, says whether it
// locks, and builds the job the agent reads. A role (lib/roles/) runs its
// functions in order; nothing outside this directory knows one by name.
//
// The list is fixed here, in code: a pull request must never be able to change
// the rules that guard its own merge, so no function is loaded from anywhere
// else. A new function is a module in this directory and one line below; the
// contract test (test/functions.test.ts) holds it to the typedef.

import fix from './fix.ts';
import resolve from './resolve.ts';
import autoMerge from './auto-merge.ts';
import review from './review.ts';
import resume from './resume.ts';
import start from './start.ts';
import breakdown from './breakdown.ts';
import techDesign from './tech-design.ts';
import uiReview from './ui-review.ts';
import validation from './validation.ts';
import type { FunctionName, SwarmFunction } from './types.ts';
import type { FunctionCommand } from '../args.ts';

export { FunctionUsage } from './usage.ts';

// The contract every function meets (SwarmFunction, Candidate, Ctx, DeskLine) is in types.ts.
export const FUNCTIONS: Record<string, SwarmFunction> = Object.fromEntries([fix, resolve, autoMerge, review, resume, start, breakdown, techDesign, uiReview, validation].map((f) => [f.name, f]));

/**
 * Every function's own commands, by name: { usage, run, handsTo, function }.
 * Two functions can't both have one.
 */
export function functionCommands(functions: SwarmFunction[] = Object.values(FUNCTIONS)): Record<string, FunctionCommand & { function: FunctionName }> {
  const out: Record<string, FunctionCommand & { function: FunctionName }> = {};
  for (const f of functions) {
    for (const [name, c] of Object.entries(f.commands ?? {})) {
      if (out[name]) throw new Error(`agent.ts ${name}: both ${out[name].function} and ${f.name} have it`);
      out[name] = { ...c, function: f.name };
    }
  }
  return out;
}
