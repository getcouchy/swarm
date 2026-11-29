// review: a pull request nobody is working on right now that nobody has
// reviewed, or that has been pushed to since a `changes` verdict; never one
// this session wrote (PROTOCOL.md, "Your tick", step 3). The oldest in focus
// first, else the oldest.

import { freeFor, isReviewOnly, needsReview } from '../rules.mjs';
import { board, passedOver } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'review',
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
};
