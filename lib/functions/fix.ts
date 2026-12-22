// fix: a pull request that needs work and that nobody is on, whoever opened
// it: a failed check or changes requested since its last push, and its
// conflict too while it is on it. A conflict alone is resolve's (resolve.ts).
// Its overdue() covers both (PROTOCOL.md, "Your tick", step 1).

import { CONFLICT, FAILED, agentOf, conflictReason, fixReasons, freeFor, hoursSince, isReviewOnly, isSwarmPull, labelNames, providers, refText } from '../rules.ts';
import { age, board, lastLabeled, passedOver } from '../work.ts';
import { mergesProject } from '../projects.ts';
import type { FixOffer } from './jobs.ts';
import type { SwarmFunction } from './types.ts';

export default {
  name: 'fix',
  summary: 'fixes pull requests that need it',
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
      if (reasons.length <= (conflictReason(pr) ? 1 : 0)) continue;
      out.push({
        ref: pr.number, why: null, focus: await b.pullFocus(pr), lock: pr.number,
        offer: async (): Promise<FixOffer> => ({ job: 'fix', pull: pr.number, title: pr.title, branch: pr.head.ref, reasons, ...(mergesProject(pr) ? { how: `${pr.head.ref} is a project's branch. Fix this on a branch from it, in a pull request into it, and leave the project's identifier out of that branch's name. The one thing you push to it directly is a merge of ${pr.base?.ref ?? 'its base'} that resolves a conflict, if it has one` } : {}) }),
      });
    }
    return out;
  },


  /** A PR its author left: no push since it needed work, for longer than `limits.fix`. */
  async overdue(view, { now, limits }) {
    const b = board(view);
    const out = [];
    for (const pr of (await b.every()).filter((p) => isSwarmPull(p) && !p.draft)) {
      const { checks, reviews, pushedAt } = await b.detail(pr);
      const reasons = fixReasons(pr, { checks, reviews, pushedAt });
      if (!reasons.length) continue;
      // Its author's turn since the latest of: the push, the failure, the review, the conflict.
      const since = [
        pushedAt,
        ...checks.filter((c) => FAILED.has(c.conclusion ?? '')).map((c) => c.completed_at),
        ...reviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.submitted_at),
        labelNames(pr).includes(CONFLICT) ? lastLabeled(await view.events(pr.number), (n) => n === CONFLICT) : null,
      ].filter((s): s is string => Boolean(s)).sort().at(-1)!; // pushedAt at least
      if (hoursSince(since, now) <= limits.fix) continue;
      const author = providers(pr)[0] ?? 'nobody on it';
      out.push({ section: 'Pull requests that need work', key: `fix:${pr.number}`, line: `${refText(pr.number)} (${author}): ${reasons.join('; ')}, and no push for ${age(hoursSince(since, now))}.`, number: pr.number, agent: agentOf(pr), since });
    }
    return out;
  },
} satisfies SwarmFunction<FixOffer>;
