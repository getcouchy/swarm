// What one command has read of one repository (docs/specs/2026-11-29-roles-and-functions.md,
// "The snapshot"). A tick's job is chosen from many reads of the same things:
// every open PR's checks, reviews and head commit, the open work items, focus,
// blockers. A snapshot is the client with those reads remembered, so whatever
// reads one of them again in the same command (the next step, the queue a line
// records) is answered from memory instead of asking GitHub or the tracker again.
//
// Writes pass straight through, and so do the reads a claim is decided on
// (`issue`): those must see the tracker as it is now. A snapshot is for reading
// after the command's writes and before its claims, so make one once the
// writes that come first are done (`more` releases its locks first) and take
// `fresh()` to read again after a claim is lost.

import type { Untyped } from './untyped.ts';

const IS = Symbol('snapshot');

// The reads a snapshot remembers, each with the key that tells its calls apart.
const READS: Record<string, (...args: Untyped[]) => string> = {
  openPulls: () => '',
  openIssues: (labels = []) => labels.join('\n'),
  inQA: () => '',
  subIssues: (ref, depth) => `${ref}|${depth ?? ''}`,
  blockers: (item) => String(item.number),
  blocking: (item) => String(item.number),
  checks: (sha) => sha,
  commit: (sha) => sha,
  reviews: (number) => String(number),
  requiredChecks: (branch) => branch ?? '',
  links: (ref) => String(ref),
  pull: (number) => String(number),
};

/** Whether `gh` is a snapshot already. */
export const isSnapshot = (gh) => Boolean(gh?.[IS]);

/**
 * The client `gh` with its reads remembered for one command. Every other
 * property and method is the client's own. A snapshot of a snapshot is the
 * same snapshot. `fresh()` is a new one of the same client; `client` is the
 * client itself. `seed` gives what the caller has read already, as the reads
 * with no arguments would answer it ({ openIssues, openPulls, inQA }): the sweep
 * hands over the lists it changes in place, so the functions read them as
 * changed, a dry run included.
 */
export function snapshot(gh, seed: Untyped = {}) {
  if (isSnapshot(gh)) return gh;
  const s = Object.create(gh);
  const memo = new Map();
  for (const [name, value] of Object.entries(seed)) memo.set(`${name}\n${READS[name]()}`, Promise.resolve(value));
  for (const [name, key] of Object.entries(READS)) {
    if (typeof gh[name] !== 'function') continue; // an optional read the client lacks stays missing
    s[name] = (...args) => {
      const k = `${name}\n${key(...args)}`;
      if (!memo.has(k)) {
        const p = Promise.resolve(gh[name](...args));
        memo.set(k, p);
        p.catch(() => memo.delete(k)); // a read that failed is asked again
      }
      return memo.get(k);
    };
  }
  Object.defineProperty(s, IS, { value: true });
  s.client = gh;
  s.fresh = () => snapshot(gh);
  return s;
}
