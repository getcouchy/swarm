// resume: carry on unfinished work in focus that nobody is on (PROTOCOL.md,
// "Your tick", step 4): a draft PR, whoever opened it, then a work item with
// my lock and no PR yet. Finishing comes before starting, so a role runs it
// before `start`. A draft for work outside focus waits: carrying it on is what
// kept a paused chain of slices going. Any open PR for an item means it is in
// progress, a person's PR included.

import { READY_STAGES, agentOf, closingIssues, freeFor, hoursSince, isReviewOnly, isSwarmPull, linkedTo, partOfIssues, providers, refText } from '../rules.ts';
import { age, board, partOf, passedOver, returnedFrom, url } from '../work.ts';
import type { ImplementItemOffer, ImplementOffer, ImplementPullOffer } from './jobs.ts';
import type { SwarmFunction } from './types.ts';

export default {
  name: 'resume',
  summary: 'carries on unfinished work',
  jobs: ['implement'],
  on: 'item',
  locks: true,
  passable: true,
  holds: READY_STAGES,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const [open, byRef, focused, linked] = await Promise.all([b.open(), b.byRef(), b.focused(), b.linked()]);
    const out = [];
    for (const { pr } of await b.seen(ctx)) {
      if (!pr.draft || isReviewOnly(pr) || !freeFor(pr, ctx.me)) continue;
      const focus = await b.pullFocus(pr);
      if (focus == null) continue;
      // In focus, so its body names the item that put it there: ref is that item, or one before it.
      const ref = (closingIssues(pr.body)[0] ?? partOfIssues(pr.body)[0])!;
      if (passed(pr) || passed(byRef.get(ref) ?? { number: ref })) continue;
      const item = byRef.get(ref);
      out.push({
        ref: pr.number, why: null, focus, lock: pr.number,
        offer: async (): Promise<ImplementPullOffer> => ({ job: 'implement', pull: pr.number, issue: item?.number ?? ref, title: pr.title, branch: pr.head.ref, ...partOf(item, open), resumed: true }),
      });
    }
    const mine = open.find((i) => providers(i).includes(ctx.me) && !linkedTo(linked, i).length && focused.of(i) && !passed(i));
    if (mine) {
      out.push({
        ref: mine.number, why: null, focus: focused.of(mine), mine: true, lock: mine.number,
        offer: async (): Promise<ImplementItemOffer> => ({ job: 'implement', issue: mine.number, title: mine.title, ...url(mine), ...partOf(mine, open), resumed: true, ...await returnedFrom(view, mine) }),
      });
    }
    return out;
  },


  /** Unfinished work nobody is on: a draft PR, in focus or not, with no push for longer than `limits.fix`. */
  async overdue(view, { now, limits }) {
    const out = [];
    for (const pr of (await board(view).every()).filter((p) => isSwarmPull(p) && p.draft && !providers(p).length)) {
      const pushedAt = (await view.commit(pr.head.sha)).commit.committer.date;
      if (hoursSince(pushedAt, now) <= limits.fix) continue;
      out.push({ section: 'Unfinished work nobody is on', key: `draft:${pr.number}`, line: `${refText(pr.number)} is a draft with no push for ${age(hoursSince(pushedAt, now))} and no agent on it.`, number: pr.number, agent: agentOf(pr), since: pushedAt });
    }
    return out;
  },
} satisfies SwarmFunction<ImplementOffer>;
