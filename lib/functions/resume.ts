// resume: carry on unfinished work in focus that nobody is on (PROTOCOL.md,
// "Your tick", step 4): a draft PR, whoever opened it, then a work item with
// my lock and no PR yet. Finishing comes before starting, so a role runs it
// before `start`. A draft for work outside focus waits: carrying it on is what
// kept a paused chain of slices going. Any open PR for an item means it is in
// progress, a person's PR included.
//
// A role that has gone beyond focus (a `focus-first` role with nothing in
// focus it can take: roles/role.ts) carries on work outside it too, so what it
// started there gets finished: a draft whose work item is open, not hands-off
// and ready to build (carriesOn), and an item with my lock under the same rule.
//
// A draft whose work item another agent holds is that agent's, in focus or
// not: it holds the item's lock while it opens the draft. claim() (locks.ts)
// reads the item again once the draft's lock is won.

import { NEEDS_HUMAN, READY_STAGES, agentOf, freeFor, hoursSince, isReviewOnly, isSwarmPull, labelNames, linkedTo, providers, refText, whyNotResumable, workItemOf } from '../rules.ts';
import { age, board, partOf, passedOver, returnedFrom, url } from '../work.ts';
import { jobBase } from '../projects.ts';
import { issueJob } from '../issues.ts';
import type { ImplementItemOffer, ImplementOffer, ImplementPullOffer } from './jobs.ts';
import type { Ctx, SwarmFunction } from './types.ts';
import type { PullRequest } from '../hosts/types.ts';
import type { WorkItem } from '../trackers/types.ts';

/**
 * Whether a draft outside focus is work a role that has gone beyond focus may
 * carry on: its work item is open to agents (the caller found it among the
 * open items that aren't hands-off), ready to build (in Todo or In Progress,
 * waiting for no pm or architect tick and no person, needing nothing this
 * sandbox lacks), and the draft itself is not handed to a person.
 */
const carriesOn = (pr: PullRequest, item: WorkItem, ctx: Ctx) => !labelNames(pr).includes(NEEDS_HUMAN) && !whyNotResumable(item, ctx);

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
    const beyond = ctx.scope === 'beyond';
    const out = [];
    for (const { pr } of await b.seen(ctx)) {
      if (!pr.draft || isReviewOnly(pr) || !freeFor(pr, ctx.me)) continue;
      const focus = await b.pullFocus(pr);
      const ref = workItemOf(pr.body);
      // A draft that names no work item is in focus through none, and nothing says it is open to agents.
      if (ref === null) continue;
      const item = byRef.get(ref);
      // An agent that starts an item holds the item's lock while it opens the draft: its lock on the item is on the draft too.
      if (item && !freeFor(item, ctx.me)) continue;
      // Outside focus a draft waits, unless the role has gone beyond focus and nothing holds the work back.
      if (focus == null && !(beyond && item && carriesOn(pr, item, ctx))) continue;
      if (passed(pr) || passed(item ?? { number: ref })) continue;
      out.push({
        ref: pr.number, why: null, focus, lock: pr.number,
        offer: async (): Promise<ImplementPullOffer> => ({ job: 'implement', pull: pr.number, issue: item?.number ?? ref, title: pr.title, branch: pr.head.ref, ...partOf(item, open), resumed: true }),
      });
    }
    // The same beyond focus: a lock a dead tick left on an item that waits on a person, or on a pm, is not work to pick back up.
    const mine = open.find((i) => providers(i).includes(ctx.me) && !linkedTo(linked, i).length && (focused.of(i) || (beyond && !whyNotResumable(i, ctx))) && !passed(i));
    if (mine) {
      out.push({
        ref: mine.number, why: null, focus: focused.of(mine), mine: true, lock: mine.number,
        offer: async (): Promise<ImplementItemOffer> => ({ job: 'implement', issue: mine.number, title: mine.title, ...url(mine), ...partOf(mine, open), resumed: true, ...await returnedFrom(view, mine), ...issueJob(mine), ...await jobBase(view, mine) }),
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
