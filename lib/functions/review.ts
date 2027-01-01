// review: a pull request nobody is working on right now that nobody has
// reviewed, that has been pushed to since a `changes` verdict, or that has
// changed since its `ok` (outdated.ts); never one
// this session wrote (PROTOCOL.md, "Your tick", step 3). The oldest in focus
// first, else the oldest.

import { REVIEW, agentOf, fixReasons, freeFor, hoursSince, isReviewOnly, isSwarmPull, lastVerdict, needsReview, providers, refText, verdictGate } from '../rules.ts';
import { markOutdated } from '../outdated.ts';
import { age, board, passedOver } from '../work.ts';
import { verdictCompletion } from './verdicts.ts';
import type { ReviewOffer } from './jobs.ts';
import type { SwarmFunction, Takeable } from './types.ts';

export default {
  name: 'review',
  summary: 'reviews',
  // Its verdict is what `reviewed` waits for: the merge gate.
  gate: verdictGate(REVIEW),

  // Gives the verdict: a PR review that ends with the agent's marker (verdicts.ts).
  complete: verdictCompletion(REVIEW),
  jobs: ['review'],
  on: 'pull',
  locks: false,
  passable: true,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const inFocus: Takeable<ReviewOffer>[] = [];
    const rest: Takeable<ReviewOffer>[] = [];
    for (const { pr, reviews, pushedAt } of await b.seen(ctx)) {
      if (pr.draft || ctx.wrote.has(pr.number) || passed(pr) || !freeFor(pr, ctx.me)) continue;
      if (!needsReview(pr, reviews, pushedAt)) continue;
      const focus = await b.pullFocus(pr);
      // A review-only PR is its author's: review it, give the verdict, and leave merging to them.
      const only = isReviewOnly(pr) ? { reviewOnly: true as const, how: 'review and give a verdict; push nothing and leave auto-merge alone' } : {};
      (focus != null ? inFocus : rest).push({
        ref: pr.number, why: null, focus, weight: focus != null ? 1 : 0,
        offer: async (): Promise<ReviewOffer> => ({ job: 'review', pull: pr.number, title: pr.title, ...(focus != null ? { focus } : {}), ...only }),
      });
    }
    return [...inFocus, ...rest];
  },


  /** A PR that has waited longer than `limits.review` for a review: a person's marked review-only first, then the swarm's. */
  async overdue(view, { now, limits }) {
    const b = board(view);
    const every = await b.every();
    const section = 'Pull requests waiting for review';
    const out = [];
    // A person's PR marked review-only is only ever late for its review. Its checks aren't read.
    for (const pr of every.filter((p) => isReviewOnly(p) && !p.draft)) {
      const [read, commit] = await Promise.all([view.reviews(pr.number), view.commit(pr.head.sha)]);
      const reviews = await markOutdated(view, pr, read);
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
} satisfies SwarmFunction<ReviewOffer>;
