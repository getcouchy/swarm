// start: one new work item in focus (PROTOCOL.md, "Your tick", step 5):
// ready, unblocked, not split, nobody on it, nothing it needs that this
// sandbox lacks, and not waiting for a pm or architect tick. Highest priority
// first; between equals, the one more work waits on; then the oldest.

import { READY_STAGES, SWARM_PR, UI, changesWhatPeopleSee, hoursSince, isReady, labelNames, openParents, providers, refText, whyNotClaimable } from '../rules.mjs';
import { PASSED, age, board, isSweeps, partOf, passedOver, returnedFrom, startOrder, url } from '../work.mjs';

/** For work that changes what people see: its PR carries `swarm/ui` from when it opens. {} for the rest. */
export const uiNote = (item) => (item && changesWhatPeopleSee(item)
  ? { ui: `It changes what people see: put ${UI} on its PR beside ${SWARM_PR}, so a ui-review checks it in a browser before it merges.` }
  : {});

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'start',
  summary: 'starts new work items',
  jobs: ['implement'],
  on: 'item',
  locks: true,
  passable: true,
  // Its candidates are the work items a run could start: the queue its line records, and refill counts.
  queues: true,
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
    return { job: 'implement', issue: issue.number, title: issue.title, ...url(issue), ...partOf(issue, open), labels: labelNames(issue), lock: issue.number, focus, ...uiNote(issue), ...await returnedFrom(view, issue) };
  },

  idle: (ctx) => `nothing in focus is claimable${ctx.skip.size ? ' but what you passed over' : ''}`,

  /**
   * The queue: ready, unblocked, in focus, and nobody has taken it for longer
   * than `limits.ready`. Agents start nothing outside focus, so ready work
   * there is not overdue. `released`: items whose lock the sweep freed this
   * run, whose wait starts now.
   */
  async overdue(view, { now, limits, released = new Set() }) {
    const b = board(view);
    const [issues, focused, linked] = await Promise.all([b.issues(), b.focusedAll(), b.linked()]);
    const rules = { can: { has: () => true }, linked, parents: openParents(issues) };
    const out = [];
    for (const issue of issues.filter((i) => !released.has(i.number) && focused.of(i) && !whyNotClaimable(i, rules))) {
      // Since its last change: it became ready, or an agent let go of it, or
      // someone edited it. That can only make the wait look shorter, and costs
      // no request per item.
      const since = issue.updated_at ?? issue.created_at;
      const waited = hoursSince(since, now);
      if (waited <= limits.ready) continue;
      if ((await view.blockers(issue)).length) continue;
      out.push({ section: 'Waiting for an agent', key: `ready:${issue.number}`, line: `${refText(issue.number)} has been ready for ${age(waited)} and no agent has taken it.`, number: issue.number, since });
    }
    return out;
  },
};
