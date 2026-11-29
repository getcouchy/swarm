// auto-merge: keep auto-merge right (PROTOCOL.md, "Your tick", step 2): off
// for a PR that is held but has it on, on for one that should have it. It
// moves into the sweep later (docs/specs/2026-11-29-roles-and-functions.md,
// rollout step 6); until then it is the ticks'.

import { MERGE_METHOD, isReviewOnly, mergeHeld, mergeReady } from '../rules.mjs';
import { board } from '../work.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default {
  name: 'auto-merge',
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
};
