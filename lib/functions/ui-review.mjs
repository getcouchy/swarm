// ui-review: check a pull request that changes what people see in a browser
// (docs/specs/2026-11-29-roles-and-functions.md, step 9). Its work item carries
// one of the settings' `uiReview.labels` (`platform/web`), and the PR `swarm/ui`.
// An agent starts the web app on its branch and walks the work item's
// acceptance checks with Playwright, at desk and phone width, and gives a
// verdict. That verdict gates the merge of a PR labelled `swarm/ui`, beside the
// review's.

import {
  UI, agentOf, changesWhatPeopleSee, closingIssues, freeFor, hoursSince, isReviewable, labelNames, lastVerdict, needsReview, partOfIssues, refText, verdictGate,
} from '../rules.mjs';
import { age, board, passedOver } from '../work.mjs';
import { VERDICT_ARGS, verdictCompletion } from './verdicts.mjs';

const NAME = 'ui-review';
const byVerdict = verdictGate(NAME);

/** The open work item a PR closes or is part of, from the board, or null. */
async function workItemOf(b, pr) {
  const byRef = await b.byRef();
  for (const n of [...closingIssues(pr.body), ...partOfIssues(pr.body)]) if (byRef.has(n)) return byRef.get(n);
  return null;
}

/** Whether a PR is ui-review's: it carries `swarm/ui`, or its work item changes what people see (the sweep labels it). */
const wantsUi = async (b, pr) => labelNames(pr).includes(UI) || changesWhatPeopleSee((await workItemOf(b, pr)) ?? { labels: [] });

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: NAME,
  summary: 'checks in a browser the pull requests that change what people see',
  jobs: [NAME],
  on: 'pull',
  locks: false,
  passable: true,
  // Only a PR labelled `swarm/ui` waits for this verdict; the rest are no business of it.
  gate: (pr, reviews) => (labelNames(pr).includes(UI) ? byVerdict(pr, reviews) : null),
  doneArgs: VERDICT_ARGS,
  complete: verdictCompletion(NAME),

  async candidates(view, ctx) {
    const b = board(view);
    const passed = passedOver(view, ctx.skip);
    const inFocus = [];
    const rest = [];
    for (const { pr, reviews, pushedAt } of await b.seen(ctx)) {
      if (pr.draft || !(await wantsUi(b, pr))) continue;
      if (ctx.wrote.has(pr.number) || passed(pr) || !freeFor(pr, ctx.me)) continue;
      if (!needsReview(pr, reviews, pushedAt, NAME)) continue;
      const focus = await b.pullFocus(pr);
      (focus != null ? inFocus : rest).push({ ref: pr.number, why: null, focus, weight: focus != null ? 1 : 0, read: { pr, item: await workItemOf(b, pr) } });
    }
    return [...inFocus, ...rest];
  },

  async offer({ focus, read: { pr, item } }) {
    const what = item ? `${item.number}'s` : "its work item's";
    return {
      job: NAME, pull: pr.number, title: pr.title, branch: pr.head.ref,
      ...(item ? { issue: item.number } : {}), ...(focus != null ? { focus: true } : {}),
      how: `Check out ${pr.head.ref}, start the web app as the repository's AGENTS.md says for its web smoke, and walk each of ${what} acceptance checks in a browser with Playwright, at 1440×900 and at 390×844. Save a screenshot of each and attach them to the work item (agent.mjs attach). Then give your verdict with done: changes for anything that doesn't do what the item says, or breaks at either size.`,
    };
  },

  /** A PR labelled `swarm/ui` that has waited longer than `limits.review` for this verdict. */
  async overdue(view, { now, limits }) {
    const b = board(view);
    const out = [];
    for (const pr of (await b.every()).filter((p) => isReviewable(p) && !p.draft && labelNames(p).includes(UI))) {
      const { reviews, pushedAt } = await b.detail(pr);
      if (!needsReview(pr, reviews, pushedAt, NAME)) continue;
      const since = lastVerdict(pr, reviews, NAME) ? pushedAt : pr.created_at;
      if (hoursSince(since, now) <= limits.review) continue;
      out.push({ section: 'Pull requests waiting for a UI review', key: `ui-review:${pr.number}`, line: `${refText(pr.number)} has waited ${age(hoursSince(since, now))} for a ui-review in a browser.`, number: pr.number, agent: agentOf(pr), since });
    }
    return out;
  },

  /**
   * On each sweep: `swarm/ui` on a PR whose work item changes what people see
   * and that lacks it, so its merge waits for this verdict whoever opened it.
   */
  async tend(view) {
    const b = board(view);
    const out = [];
    for (const pr of (await b.every()).filter((p) => isReviewable(p) && !labelNames(p).includes(UI))) {
      const item = await workItemOf(b, pr);
      if (!item || !changesWhatPeopleSee(item)) continue;
      await view.addLabel(pr.number, UI);
      pr.labels = [...pr.labels, { name: UI }];
      out.push(`${refText(pr.number)}: ${UI}, since ${refText(item.number)} changes what people see.`);
    }
    return out;
  },
};
