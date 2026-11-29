// resume: carry on unfinished work in focus that nobody is on (PROTOCOL.md,
// "Your tick", step 4): a draft PR, whoever opened it, then a work item with
// my lock and no PR yet. Finishing comes before starting, so a role runs it
// before `start`. A draft for work outside focus waits: carrying it on is what
// kept a paused chain of slices going. Any open PR for an item means it is in
// progress, a person's PR included.

import { READY_STAGES, closingIssues, freeFor, isReviewOnly, linkedTo, partOfIssues, providers } from '../rules.mjs';
import { board, partOf, passedOver, returnedFrom, url } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'resume',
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
      const ref = closingIssues(pr.body)[0] ?? partOfIssues(pr.body)[0] ?? null;
      if (passed(pr) || (ref !== null && passed(byRef.get(ref) ?? { number: ref }))) continue;
      out.push({ ref: pr.number, why: null, focus, lock: pr.number, read: { pr, item: byRef.get(ref), ref, open } });
    }
    const mine = open.find((i) => providers(i).includes(ctx.me) && !linkedTo(linked, i).length && focused.of(i) && !passed(i));
    if (mine) out.push({ ref: mine.number, why: null, focus: focused.of(mine), mine: true, read: { mine, open } });
    return out;
  },

  async offer({ read: { pr, item, ref, mine, open } }, view) {
    if (mine) return { job: 'implement', issue: mine.number, title: mine.title, ...url(mine), ...partOf(mine, open), resumed: true, lock: mine.number, claimed: true, ...await returnedFrom(view, mine) };
    return { job: 'implement', pull: pr.number, issue: item?.number ?? ref, title: pr.title, branch: pr.head.ref, ...partOf(item, open), resumed: true, lock: pr.number };
  },
};
