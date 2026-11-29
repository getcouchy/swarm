// auto-merge: keep auto-merge right (PROTOCOL.md, "Your tick", step 2): off
// for a PR that is held but has it on, on for one that should have it. It
// moves into the sweep later (docs/specs/2026-11-29-roles-and-functions.md,
// rollout step 6); until then it is the ticks'.

import { HOLD, MERGE_METHOD, agentOf, fixReasons, hoursSince, isReviewOnly, isSwarmPull, labelNames, lastVerdict, mergeHeld, mergeReady, providers, refText } from '../rules.mjs';
import { age, board, lastLabeled } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'auto-merge',
  summary: 'keeps auto-merge right',
  jobs: ['hold', 'merge'],
  on: 'pull',
  locks: false,
  // It takes a moment, so it is never passed over; and passing over a PR for
  // another job doesn't stop its auto-merge being put right: left on, it can
  // merge held work.
  passable: false,

  async candidates(view, ctx) {
    const b = board(view);
    const gated = await b.gated();
    const out = [];
    for (const { pr, checks, reviews } of await b.seen(ctx)) {
      const held = !isReviewOnly(pr) && mergeHeld(pr, { reviews, checks, gated });
      // Taking auto-merge off comes first across repositories: it stops held work merging.
      if (held) out.push({ ref: pr.number, why: null, focus: await b.pullFocus(pr), weight: 1, read: { pr, held } });
      else if (!pr.auto_merge && mergeReady(pr, { reviews, checks, gated })) out.push({ ref: pr.number, why: null, focus: await b.pullFocus(pr), weight: 0, read: { pr } });
    }
    return out;
  },

  async offer({ read: { pr, held } }) {
    if (held) return { job: 'hold', pull: pr.number, title: pr.title, why: held, how: 'turn auto-merge off' };
    return { job: 'merge', pull: pr.number, title: pr.title, how: `turn on auto-merge (${MERGE_METHOD})` };
  },

  /**
   * Auto-merge left wrong: on for a PR now held, off for longer than
   * `limits.review` on one that should have it; and a PR held with
   * `swarm/hold` for longer than `limits.hold`.
   */
  async overdue(view, { now, limits }) {
    const b = board(view);
    const gated = await b.gated();
    const out = [];
    for (const pr of (await b.every()).filter((p) => isSwarmPull(p) && !p.draft)) {
      const { checks, reviews, pushedAt } = await b.detail(pr);
      const author = providers(pr)[0] ?? 'nobody on it';
      const item = { number: pr.number, agent: agentOf(pr) };
      const held = mergeHeld(pr, { reviews, checks, gated });
      if (held) out.push({ section: 'Pull requests set to merge that should not be', key: `held:${pr.number}`, line: `${refText(pr.number)} (${author}) has auto-merge on, but ${held}.`, ...item });
      if (labelNames(pr).includes(HOLD)) {
        const since = lastLabeled(await view.events(pr.number), (n) => n === HOLD) ?? pr.created_at;
        if (hoursSince(since, now) > limits.hold) {
          out.push({ section: 'Pull requests held from merging', key: `hold:${pr.number}`, line: `${refText(pr.number)} (${author}) has carried \`${HOLD}\` for ${age(hoursSince(since, now))}.`, ...item, since });
        }
      }
      // Auto-merge is the default: off for longer than the limit is overdue.
      const mergeSince = lastVerdict(pr, reviews)?.at ?? pr.created_at;
      if (!fixReasons(pr, { checks, reviews, pushedAt }).length && !pr.auto_merge && mergeReady(pr, { reviews, checks, gated }) && hoursSince(mergeSince, now) > limits.review) {
        out.push({ section: 'Pull requests not set to merge', key: `merge:${pr.number}`, line: lastVerdict(pr, reviews)
          ? `${refText(pr.number)} (${author}) was reviewed ok ${age(hoursSince(mergeSince, now))} ago and auto-merge is off.`
          : `${refText(pr.number)} (${author}) has been open ${age(hoursSince(mergeSince, now))} and auto-merge is off.`, ...item, since: mergeSince });
      }
    }
    return out;
  },
};
