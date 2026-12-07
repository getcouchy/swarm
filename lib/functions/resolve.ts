// resolve: a pull request that conflicts with the branch it goes into, and
// needs nothing else, that nobody is on, whoever opened it. One that also needs
// fixing is fix's, which resolves the conflict while it is on it (fix.ts).

import { conflictReason, fixReasons, freeFor, isReviewOnly } from '../rules.ts';
import { board, passedOver } from '../work.ts';
import type { ResolveOffer } from './jobs.ts';
import type { SwarmFunction } from './types.ts';

export default {
  name: 'resolve',
  summary: 'resolves pull requests\' merge conflicts',
  jobs: ['resolve'],
  on: 'pull',
  locks: true,
  passable: true,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const out = [];
    for (const { pr, checks, reviews, pushedAt } of await b.seen(ctx)) {
      if (pr.draft || isReviewOnly(pr) || !freeFor(pr, ctx.me) || passed(pr)) continue;
      const reason = conflictReason(pr);
      if (!reason || fixReasons(pr, { checks, reviews, pushedAt }).length > 1) continue;
      out.push({
        ref: pr.number, why: null, focus: await b.pullFocus(pr), lock: pr.number,
        offer: async (): Promise<ResolveOffer> => ({ job: 'resolve', pull: pr.number, title: pr.title, branch: pr.head.ref, reasons: [reason] }),
      });
    }
    return out;
  },
} satisfies SwarmFunction<ResolveOffer>;
