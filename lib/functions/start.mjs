// start: one new work item in focus (PROTOCOL.md, "Your tick", step 5):
// ready, unblocked, not split, nobody on it, nothing it needs that this
// sandbox lacks, and not waiting for a pm or architect tick. Highest priority
// first; between equals, the one more work waits on; then the oldest.

import { READY_STAGES, isReady, labelNames, openParents, providers, whyNotClaimable } from '../rules.mjs';
import { PASSED, board, isSweeps, partOf, passedOver, returnedFrom, startOrder, url } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'start',
  jobs: ['implement'],
  on: 'item',
  locks: true,
  passable: true,
  holds: READY_STAGES,

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const [issues, open, focused, linked] = await Promise.all([b.issues(), b.open(), b.focused(), b.linked()]);
    const rules = { can: ctx.can, linked, parents: openParents(issues) };
    const skipped = [];
    const candidates = [];
    for (const issue of open.filter((i) => isReady(i) && focused.of(i))) {
      const why = whyNotClaimable(issue, rules);
      if (why) {
        // One somebody holds is theirs, not something this agent couldn't take.
        if (!providers(issue).length) skipped.push({ ref: issue.number, why });
        continue;
      }
      if (passed(issue)) {
        skipped.push({ ref: issue.number, why: PASSED });
        continue;
      }
      const blockers = await view.blockers(issue);
      if (blockers.length) {
        skipped.push({ ref: issue.number, why: `blocked by ${blockers.join(', ')}` });
        continue;
      }
      if (await isSweeps(view, issue)) {
        skipped.push({ ref: issue.number, why: 'its sub-issues are done: the sweep moves it to Review or Done' });
        continue;
      }
      candidates.push(issue);
    }
    const ordered = (await startOrder(view, candidates, open))
      .map((issue) => ({ ref: issue.number, why: null, focus: focused.of(issue), weight: 1, lock: issue.number, read: { issue, open } }));
    return [...ordered, ...skipped.map((s) => ({ ...s, focus: null }))];
  },

  async offer({ focus, read: { issue, open } }, view) {
    return { job: 'implement', issue: issue.number, title: issue.title, ...url(issue), ...partOf(issue, open), labels: labelNames(issue), lock: issue.number, focus, ...await returnedFrom(view, issue) };
  },

  idle: (ctx) => `nothing in focus is claimable${ctx.skip.size ? ' but what you passed over' : ''}`,
};
