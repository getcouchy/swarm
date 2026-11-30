// review: a pull request nobody is working on right now that nobody has
// reviewed, or that has been pushed to since a `changes` verdict; never one
// this session wrote (PROTOCOL.md, "Your tick", step 3). The oldest in focus
// first, else the oldest.

import { readFileSync } from 'node:fs';
import { REVIEW, agentOf, fixReasons, freeFor, hoursSince, isReviewOnly, isSwarmPull, lastVerdict, needsReview, providers, refText, verdictGate, verdictMarker } from '../rules.mjs';
import { age, board, passedOver } from '../work.mjs';
import { FunctionUsage } from './usage.mjs';

const opt = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'review',
  summary: 'reviews',
  // Its verdict is what `reviewed` waits for: the merge gate.
  gate: verdictGate(REVIEW),
  doneArgs: '--verdict=<ok|changes> --body=<review.md>',

  /**
   * Gives the verdict: a PR review with the text and the agent's marker
   * (`<!-- agent: <name> verdict: ok -->`), so nobody writes the marker by
   * hand. Written by hand, it counts the same.
   */
  async complete(ref, args, { client, me, readFile = readFileSync }) {
    const verdict = opt(args, 'verdict');
    if (!['ok', 'changes'].includes(verdict)) throw new FunctionUsage('done --as=review takes --verdict=ok or --verdict=changes, and the review: --body=<file.md>, or its text after the PR.');
    const file = opt(args, 'body');
    const text = (file ? readFile(file, 'utf8') : args.filter((a) => !a.startsWith('--')).slice(1).join(' ')).trim();
    if (!text) throw new FunctionUsage('done --as=review needs the review itself: --body=<file.md>, or its text after the PR. Say what you checked against the acceptance criteria.');
    if (typeof ref !== 'number') throw new FunctionUsage(`done --as=review is for a pull request, not ${ref}.`);
    await client.createReview(ref, `${text}\n\n${verdictMarker(me, REVIEW, verdict)}`);
    return { pull: ref, reviewed: true, verdict };
  },
  jobs: ['review'],
  on: 'pull',
  locks: false,
  passable: true,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const inFocus = [];
    const rest = [];
    for (const { pr, reviews, pushedAt } of await b.seen(ctx)) {
      if (pr.draft || ctx.wrote.has(pr.number) || passed(pr) || !freeFor(pr, ctx.me)) continue;
      if (!needsReview(pr, reviews, pushedAt)) continue;
      const focus = await b.pullFocus(pr);
      (focus != null ? inFocus : rest).push({ ref: pr.number, why: null, focus, weight: focus != null ? 1 : 0, read: { pr } });
    }
    return [...inFocus, ...rest];
  },

  async offer({ focus, read: { pr } }) {
    // A review-only PR is its author's: review it, give the verdict, and leave merging to them.
    const only = isReviewOnly(pr) ? { reviewOnly: true, how: 'review and give a verdict; push nothing and leave auto-merge alone' } : {};
    return { job: 'review', pull: pr.number, title: pr.title, ...(focus != null ? { focus: true } : {}), ...only };
  },

  /** A PR that has waited longer than `limits.review` for a review: a person's marked review-only first, then the swarm's. */
  async overdue(view, { now, limits }) {
    const b = board(view);
    const every = await b.every();
    const section = 'Pull requests waiting for review';
    const out = [];
    // A person's PR marked review-only is only ever late for its review. Its checks aren't read.
    for (const pr of every.filter((p) => isReviewOnly(p) && !p.draft)) {
      const [reviews, commit] = await Promise.all([view.reviews(pr.number), view.commit(pr.head.sha)]);
      const pushedAt = commit.commit.committer.date;
      const waitingSince = lastVerdict(pr, reviews) ? pushedAt : pr.created_at;
      if (!needsReview(pr, reviews, pushedAt) || hoursSince(waitingSince, now) <= limits.review) continue;
      out.push({ section, key: `review:${pr.number}`, line: lastVerdict(pr, reviews)
        ? `${refText(pr.number)} (review-only) has waited ${age(hoursSince(pushedAt, now))} for another review since its author pushed.`
        : `${refText(pr.number)} (review-only) has been open ${age(hoursSince(pr.created_at, now))} with no review from an agent.`,
      number: pr.number, agent: agentOf(pr), since: waitingSince });
    }
    for (const pr of every.filter((p) => isSwarmPull(p) && !p.draft)) {
      const { checks, reviews, pushedAt } = await b.detail(pr);
      if (fixReasons(pr, { checks, reviews, pushedAt }).length || !needsReview(pr, reviews, pushedAt)) continue;
      const again = lastVerdict(pr, reviews);
      if (hoursSince(again ? pushedAt : pr.created_at, now) <= limits.review) continue;
      const author = providers(pr)[0] ?? 'nobody on it';
      out.push({ section, key: `review:${pr.number}`, line: again
        ? `${refText(pr.number)} (${author}) has waited ${age(hoursSince(pushedAt, now))} for another review since its author pushed.`
        : `${refText(pr.number)} (${author}) has been open ${age(hoursSince(pr.created_at, now))} with no review from an agent or a person.`,
      number: pr.number, agent: agentOf(pr), since: again ? pushedAt : pr.created_at });
    }
    return out;
  },
};
