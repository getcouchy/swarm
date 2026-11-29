// fix: a pull request that needs work and that nobody is on, whoever opened
// it: a failed check, a conflict, changes requested since its last push
// (PROTOCOL.md, "Your tick", step 1).

import { fixReasons, freeFor, isReviewOnly } from '../rules.mjs';
import { board, passedOver } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'fix',
  jobs: ['fix'],
  on: 'pull',
  locks: true,
  passable: true,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const out = [];
    for (const { pr, checks, reviews, pushedAt } of await b.seen(ctx)) {
      if (pr.draft || isReviewOnly(pr) || !freeFor(pr, ctx.me) || passed(pr)) continue;
      const reasons = fixReasons(pr, { checks, reviews, pushedAt });
      if (!reasons.length) continue;
      out.push({ ref: pr.number, why: null, focus: await b.pullFocus(pr), lock: pr.number, read: { pr, reasons } });
    }
    return out;
  },

  async offer({ read: { pr, reasons } }) {
    return { job: 'fix', pull: pr.number, title: pr.title, branch: pr.head.ref, reasons, lock: pr.number };
  },
};
