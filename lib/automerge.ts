// Keeping auto-merge right (PROTOCOL.md, "Merging"): on for a swarm PR that
// should merge once its checks pass, off for one that is now held. It was a
// tick's job, the `auto-merge` function; it is mechanical and needs no model,
// so the sweep and jobs/reviewed.ts can do it themselves
// (docs/specs/2026-11-29-roles-and-functions.md, rollout step 6). Who does is
// one setting, `merge.keptBy`, which resolveRoles (roles/index.ts) holds the
// roles to. The rules are the same either way: rules.ts, whyNotMerge.

import { config } from './config.ts';
import { MERGE_METHOD, isReviewOnly, isSwarmPull, mergeHeld, mergeReady } from './rules.ts';
import type { Pull, PullFacts } from './rules.ts';
import type { MergeMethod } from './hosts/types.ts';

/**
 * Whether the sweep and jobs/reviewed.ts keep auto-merge right: the settings'
 * `merge.keptBy` is `tools`. With `ticks`, they leave it to the ticks, as before.
 */
export const toolsKeepAutoMerge = (keptBy = config.merge.keptBy) => keptBy === 'tools';

/**
 * Whether a PR's auto-merge should change, and which way: 'off' (with why)
 * for one held but set to merge, 'on' for one that should be and isn't, else
 * null. ctx: { reviews, checks, gated }. A person's PR is never touched.
 */
export function autoMergeWanted(pr: Pull, ctx?: PullFacts): { want: 'on' | 'off'; why: string } | null {
  if (!isSwarmPull(pr)) return null;
  const held = !isReviewOnly(pr) && mergeHeld(pr, ctx);
  if (held) return { want: 'off', why: held };
  if (!pr.auto_merge && mergeReady(pr, ctx)) return { want: 'on', why: `merges by ${MERGE_METHOD} once its checks pass` };
  return null;
}

/**
 * Whether the host refused to turn auto-merge on because the PR has nothing
 * left to wait for: GitHub answers "Pull request is in clean status" for one
 * it would merge now, and sets only a PR that waits on something to merge. So
 * a PR whose checks and review are all in before auto-merge is first tried
 * (one labelled `swarm/pr` late, or reviewed `ok` after its checks passed
 * where `reviewed` isn't required) is never merged by turning it on: it has
 * to be merged (jobs/reviewed.ts, mergeNow). Only "clean": an "unstable" PR
 * has a check that failed or still runs, and is left as it is.
 */
export const nothingToWaitFor = (error?: string) => /\bin clean status\b/i.test(error ?? '');

/**
 * Turn a PR's auto-merge on or off where it should change (autoMergeWanted),
 * and keep `pr.auto_merge` in step. Returns null when nothing should change,
 * { did, why } when it changed, and { failed, why, error } when GitHub refused
 * (an App without permission to merge is refused): never thrown, since one
 * PR must not cost the rest.
 */
/** What keepAutoMerge did: `did` when it changed, `failed` and `error` when the host refused. */
export interface AutoMergeChange { did?: 'on' | 'off'; failed?: 'on' | 'off'; why: string; error?: string }

export async function keepAutoMerge<P extends Pull>(
  gh: { enableAutoMerge(n: number, method: MergeMethod): Promise<unknown>; disableAutoMerge(n: number): Promise<unknown> },
  pr: P,
  ctx?: PullFacts,
): Promise<AutoMergeChange | null> {
  const change = autoMergeWanted(pr, ctx);
  if (!change) return null;
  try {
    if (change.want === 'on') await gh.enableAutoMerge(pr.number, MERGE_METHOD);
    else await gh.disableAutoMerge(pr.number);
  } catch (e) {
    return { failed: change.want, why: change.why, error: (e as Error).message.split('\n')[0]! };
  }
  pr.auto_merge = change.want === 'on' ? { merge_method: MERGE_METHOD } : null;
  return { did: change.want, why: change.why };
}
