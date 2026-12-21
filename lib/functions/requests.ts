// What a pm tick's `breakdown` and an architect's `tech-design` share: the work
// item the agent holds already, else one the owner labelled for it, those in
// focus first, then by priority, then the one more work waits on
// (PROTOCOL.md, "PM ticks" and "Architect ticks"). Neither builds nor reviews.

import { BreakdownUsage, SUBMIT, breakdownCommand } from '../breakdown.ts';
import { completion } from '../args.ts';
import { hoursSince, labelNames, providers, refText, requestKind, whyNotBreakdown } from '../rules.ts';
import { FunctionUsage } from './usage.ts';
import { PASSED, board, passedOver, startOrder, url } from '../work.ts';
import type { BreakdownOffer } from './jobs.ts';
import type { FunctionName, Skipped, SwarmFunction, Takeable } from './types.ts';
import type { Completion, FunctionCommand } from '../args.ts';
import type { RequestKind } from '../rules.ts';
import type { Stage, WorkItem } from '../trackers/types.ts';

/** What sets one request function apart from the other: its name, the labels it takes, and where they wait. */
export interface RequestSpec {
  name: FunctionName;
  summary: string;
  kinds: readonly RequestKind[];
  holds: readonly Stage[];
  idle: string;
  commands?: Record<string, FunctionCommand>;
  /** What its done's usage line names, of SUBMIT's flags. */
  done?: readonly (keyof typeof SUBMIT.flags & string)[];
  /** Its done, where that isn't submit. */
  complete?: Completion;
}

/** A function that takes the work items labelled for one of `kinds`. */
export function requestFunction({ name, summary, kinds, holds, idle, commands = {}, done = ['summary'], complete }: RequestSpec): SwarmFunction<BreakdownOffer> {
  const wanted = (i: WorkItem) => { const kind = requestKind(i); return kind != null && kinds.includes(kind); };
  const wants = wanted;
  // Only an item one of its kinds wants gets a job, so it has a kind.
  const job = async (issue: WorkItem, extra: Partial<BreakdownOffer>): Promise<BreakdownOffer> => ({ job: 'task-breakdown', kind: requestKind(issue)!, issue: issue.number, title: issue.title, ...url(issue), labels: labelNames(issue), ...extra });
  return {
    name,
    summary,
    jobs: ['task-breakdown'],
    on: 'item',
    locks: true,
    passable: true,
    holds,
    commands,
    /** Done is `submit` (breakdown.ts): the summary, then whichever ending its work takes. */
    // SUBMIT declares what it takes; submit itself still checks it, in the order it always has (holding first).
    complete: complete ?? completion(SUBMIT, async (ref, _values, ctx, args) => {
      try {
        return await breakdownCommand('submit', [String(ref), ...args.filter((a) => !a.startsWith('--as=')).filter((a) => a !== String(ref))], ctx);
      } catch (e) {
        throw e instanceof BreakdownUsage ? new FunctionUsage(e.message) : e;
      }
    }, { usage: done }),
    /** The items its `holds` is about: those labelled for it. */
    wants,

    async candidates(view, ctx) {
      const b = board(view);
      const passed = passedOver(view, ctx.skip);
      const [open, focused] = await Promise.all([b.open(), b.focused()]);
      // A role scoped to focus takes nothing outside it, as every function does: not even what it holds already.
      const inScope = (i: WorkItem) => ctx.scope !== 'focus' || focused.of(i) != null;
      const mine = open.find((i) => wanted(i) && providers(i).includes(ctx.me) && !passed(i) && inScope(i));
      if (mine) return [{ ref: mine.number, why: null, focus: null, weight: 2, mine: true, lock: mine.number, offer: () => job(mine, { resumed: true }) }];
      const skipped: Skipped[] = [];
      const candidates: WorkItem[] = [];
      for (const issue of open.filter(wanted)) {
        const why = whyNotBreakdown(issue) || (passed(issue) && PASSED);
        if (why) skipped.push({ ref: issue.number, why, focus: null });
        else candidates.push(issue);
      }
      const inFocus = candidates.filter((i) => focused.of(i));
      const rest = candidates.filter((i) => !focused.of(i) && inScope(i));
      const offer = (issue: WorkItem): Takeable<BreakdownOffer> => {
        const focus = focused.of(issue);
        return { ref: issue.number, why: null, focus, weight: focus ? 1 : 0, lock: issue.number, offer: () => job(issue, focus ? { focus } : {}) };
      };
      return [...(await startOrder(view, inFocus, open)).map(offer), ...(await startOrder(view, rest, open)).map(offer), ...skipped];
    },


    idle: () => idle,

    /** Work the owner asked for that no tick has taken for longer than `limits.ready`. */
    async overdue(view, { now, limits }) {
      const out = [];
      for (const item of (await board(view).issues()).filter((i) => wanted(i) && !whyNotBreakdown(i))) {
        const since = item.updated_at ?? item.created_at;
        if (hoursSince(since, now) <= limits.ready) continue;
        out.push({ section: 'Waiting for task breakdown', key: `task-breakdown:${item.number}`, line: `${refText(item.number)} ${item.title} (${requestKind(item)})`, number: item.number, since });
      }
      return out;
    },
  };
}
