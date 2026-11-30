// What the functions that give a verdict share (review, ui-review): `done`
// posts the verdict as a PR review that ends with the agent's marker, so
// nobody writes it by hand. Written by hand, a marker counts the same.

import { readFileSync } from 'node:fs';
import { verdictMarker } from '../rules.mjs';
import { FunctionUsage } from './usage.mjs';

const opt = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** What a job's `done` takes for a verdict, besides the PR. */
export const VERDICT_ARGS = '--verdict=<ok|changes> --body=<review.md>';

/** A function's `complete` that posts its verdict on a PR: --verdict, and the review as --body=<file> or the text after the PR. */
export function verdictCompletion(fn) {
  return async (ref, args, { client, me, readFile = readFileSync }) => {
    const verdict = opt(args, 'verdict');
    if (!['ok', 'changes'].includes(verdict)) throw new FunctionUsage(`done --as=${fn} takes --verdict=ok or --verdict=changes, and the review: --body=<file.md>, or its text after the PR.`);
    const file = opt(args, 'body');
    const text = (file ? readFile(file, 'utf8') : args.filter((a) => !a.startsWith('--')).slice(1).join(' ')).trim();
    if (!text) throw new FunctionUsage(`done --as=${fn} needs the review itself: --body=<file.md>, or its text after the PR. Say what you checked against the acceptance criteria.`);
    if (typeof ref !== 'number') throw new FunctionUsage(`done --as=${fn} is for a pull request, not ${ref}.`);
    await client.createReview(ref, `${text}\n\n${verdictMarker(me, fn, verdict)}`);
    return { pull: ref, reviewed: true, verdict };
  };
}
