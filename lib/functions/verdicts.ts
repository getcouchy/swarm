// What a function that gives a verdict on a pull request shares (review):
// `done` posts the verdict as a PR review that approves or requests changes
// (a comment where GitHub won't have that) and ends with the agent's marker,
// so nobody writes it by hand. Written by hand, a marker counts the same.
// ui-review, whose verdict goes on a work item, takes its arguments from here.

import { readFileSync } from 'node:fs';
import { verdictMarker } from '../rules.ts';
import { FunctionUsage } from './usage.ts';
import { completion, inputs } from '../args.ts';
import type { Completion } from '../args.ts';

/** `--name=value` among a command's arguments, or undefined. */
export const opt = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** The text a done was given: the file `--body` names, or the words after the ref. */
export const bodyText = (body: { file: string } | { text: string } | undefined, readFile: (p: string, e: 'utf8') => string = readFileSync) =>
  (!body ? '' : 'file' in body ? readFile(body.file, 'utf8') : body.text).trim();

/** What a review's done takes: its verdict, and the review. */
export const verdictInputs = (fn: string) => inputs({
  verdict: { kind: 'choice', values: ['ok', 'changes'], required: true, message: `done --as=${fn} takes --verdict=ok or --verdict=changes, and the review: --body=<file.md>, or its text after the PR.` },
  body: { kind: 'file', orText: true, required: true, hint: 'review.md', message: `done --as=${fn} needs the review itself: --body=<file.md>, or its text after the PR. Say what you checked against the acceptance criteria.` },
});

/** A function's done that posts its verdict on a PR: a review that ends with the agent's marker. */
export function verdictCompletion(fn: string): Completion {
  const declared = verdictInputs(fn);
  return completion(declared, async (ref, { verdict, body }, { client, me, readFile = readFileSync }) => {
    const text = bodyText(body, readFile);
    if (!text) throw new FunctionUsage(declared.flags.body.message);
    if (typeof ref !== 'number') throw new FunctionUsage(`done --as=${fn} is for a pull request, not ${ref}.`);
    const review = `${text}\n\n${verdictMarker(me, fn, verdict)}`;
    try {
      await client.createReview(ref, review, verdict);
    } catch (e) {
      // GitHub won't let a PR's author approve or request changes, as when an agent reviews
      // a PR its own bot opened: a comment's marker carries the verdict, and jobs/reviewed.ts approves.
      if ((e as { status?: number }).status !== 422) throw e;
      await client.createReview(ref, review);
    }
    return { pull: ref, reviewed: true, verdict };
  });
}
