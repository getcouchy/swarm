// Keeping auto-merge right (PROTOCOL.md, "Merging"): on for a swarm PR that
// should merge once its checks pass, off for one that is now held. It was a
// tick's job, the `auto-merge` function; it is mechanical and needs no model,
// so once no role runs that function the sweep and reviewed.mjs do it
// themselves (docs/specs/2026-11-29-roles-and-functions.md, rollout step 6).
// The rules are the same either way: rules.mjs, whyNotMerge.

import { functionsInUse } from './engine.mjs';
import { MERGE_METHOD, isReviewOnly, isSwarmPull, mergeHeld, mergeReady } from './rules.mjs';

/**
 * Whether the sweep and reviewed.mjs keep auto-merge right: no function some
 * role runs does it. While one does, they leave it to the ticks, as before.
 */
export const toolsKeepAutoMerge = (functions = functionsInUse()) => !functions.some((f) => f.jobs?.includes('merge'));

/**
 * Whether a PR's auto-merge should change, and which way: 'off' (with why)
 * for one held but set to merge, 'on' for one that should be and isn't, else
 * null. ctx: { reviews, checks, gated }. A person's PR is never touched.
 */
export function autoMergeWanted(pr, ctx) {
  if (!isSwarmPull(pr)) return null;
  const held = !isReviewOnly(pr) && mergeHeld(pr, ctx);
  if (held) return { want: 'off', why: held };
  if (!pr.auto_merge && mergeReady(pr, ctx)) return { want: 'on', why: `merges by ${MERGE_METHOD} once its checks pass` };
  return null;
}

/**
 * Turn a PR's auto-merge on or off where it should change (autoMergeWanted),
 * and keep `pr.auto_merge` in step. Returns null when nothing should change,
 * { did, why } when it changed, and { failed, why, error } when GitHub refused
 * (an App without permission to merge is refused): never thrown, since one
 * PR must not cost the rest.
 */
export async function keepAutoMerge(gh, pr, ctx) {
  const change = autoMergeWanted(pr, ctx);
  if (!change) return null;
  try {
    if (change.want === 'on') await gh.enableAutoMerge(pr, MERGE_METHOD);
    else await gh.disableAutoMerge(pr);
  } catch (e) {
    return { failed: change.want, why: change.why, error: e.message.split('\n')[0] };
  }
  pr.auto_merge = change.want === 'on' ? { merge_method: MERGE_METHOD } : null;
  return { did: change.want, why: change.why };
}
