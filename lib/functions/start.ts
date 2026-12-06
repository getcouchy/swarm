// start: one new work item in focus (PROTOCOL.md, "Your tick", step 5):
// ready, unblocked, not split, nobody on it, nothing it needs that this
// sandbox lacks, and not waiting for a pm or architect tick. Highest priority
// first; between equals, the one more work waits on; then the oldest.
//
// A work item that came back from QA comes before any of those, in focus or
// not (verified.ts, cameBack): what shipped is on the base branch and failed
// there, and it holds the verified commit until its fix is walked.
//
// A role that has gone beyond focus (a `focus-first` role with nothing in
// focus it can take: roles/role.ts) starts work outside it too, in the same order.

import { READY_STAGES, hoursSince, isReady, labelNames, openParents, providers, refText, whyNotClaimable } from '../rules.ts';
import { PASSED, age, board, isSweeps, partOf, passedOver, returnedFrom, startOrder, url } from '../work.ts';
import { cameBack } from '../verified.ts';
import { jobBase } from '../projects.ts';
import { issueJob } from '../issues.ts';
import type { ImplementItemOffer } from './jobs.ts';
import type { SwarmFunction } from './types.ts';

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
    const [issues, open, focused, linked, back] = await Promise.all([b.issues(), b.open(), b.focused(), b.linked(), cameBack(view)]);
    const rules = { can: ctx.can, linked, parents: openParents(issues) };
    const skipped = [];
    const candidates = [];
    const beyond = ctx.scope === 'beyond';
    for (const issue of open.filter((i) => isReady(i) && (beyond || focused.of(i) || back(i)))) {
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
    // What came back from QA first, each group in the order "Focus" gives; across repositories too (its weight).
    const ordered = [...await startOrder(view, candidates.filter(back), open), ...await startOrder(view, candidates.filter((i) => !back(i)), open)]
      .map((issue) => {
        const focus = focused.of(issue);
        return {
          ref: issue.number, why: null, focus, weight: back(issue) ? 2 : 1, lock: issue.number,
          offer: async (): Promise<ImplementItemOffer> => ({ job: 'implement', issue: issue.number, title: issue.title, ...url(issue), ...partOf(issue, open), labels: labelNames(issue), focus, ...await returnedFrom(view, issue), ...issueJob(issue), ...await jobBase(view, issue) }),
        };
      });
    return [...ordered, ...skipped.map((s) => ({ ...s, focus: null }))];
  },


  idle: (ctx) => `${ctx.scope === 'beyond' ? 'nothing in focus or outside it' : 'nothing in focus'} is claimable${ctx.skip.size ? ' but what you passed over' : ''}`,

  /**
   * The queue: ready, unblocked, in focus or back from QA, and nobody has taken
   * it for longer than `limits.ready`. Agents start nothing else outside
   * focus, so other ready work there is not overdue. `released`: items whose lock the sweep freed this
   * run, whose wait starts now.
   */
  async overdue(view, { now, limits, released = new Set() }) {
    const b = board(view);
    const [issues, focused, linked, back] = await Promise.all([b.issues(), b.focusedAll(), b.linked(), cameBack(view)]);
    const rules = { can: { has: () => true }, linked, parents: openParents(issues) };
    const out = [];
    for (const issue of issues.filter((i) => !released.has(i.number) && (focused.of(i) || back(i)) && !whyNotClaimable(i, rules))) {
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
} satisfies SwarmFunction<ImplementItemOffer>;
