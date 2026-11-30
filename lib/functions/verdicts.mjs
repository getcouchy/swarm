// What a function that gives a verdict on a pull request shares (review):
// `done` posts the verdict as a PR review that ends with the agent's marker,
// so nobody writes it by hand. Written by hand, a marker counts the same.
// ui-review, whose verdict goes on a work item, takes its arguments from here.

import { readFileSync } from 'node:fs';
import { verdictMarker } from '../rules.mjs';
import { FunctionUsage } from './usage.mjs';

/** `--name=value` among a command's arguments, or undefined. */
export const opt = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
/** What a verdict says: the file `--body` names, or the words after the item. */
export function verdictText(args, readFile = readFileSync) {
  const file = opt(args, 'body');
  return (file ? readFile(file, 'utf8') : args.filter((a) => !a.startsWith('--')).slice(1).join(' ')).trim();
}

/** What a job's `done` takes for a verdict, besides the PR. */
export const VERDICT_ARGS = '--verdict=<ok|changes> --body=<review.md>';

/** A function's `complete` that posts its verdict on a PR: --verdict, and the review as --body=<file> or the text after the PR. */
export function verdictCompletion(fn) {
  return async (ref, args, { client, me, readFile = readFileSync }) => {
    const verdict = opt(args, 'verdict');
    if (!['ok', 'changes'].includes(verdict)) throw new FunctionUsage(`done --as=${fn} takes --verdict=ok or --verdict=changes, and the review: --body=<file.md>, or its text after the PR.`);
    const text = verdictText(args, readFile);
    if (!text) throw new FunctionUsage(`done --as=${fn} needs the review itself: --body=<file.md>, or its text after the PR. Say what you checked against the acceptance criteria.`);
    if (typeof ref !== 'number') throw new FunctionUsage(`done --as=${fn} is for a pull request, not ${ref}.`);
    await client.createReview(ref, `${text}\n\n${verdictMarker(me, fn, verdict)}`);
    return { pull: ref, reviewed: true, verdict };
  };
}
