// Locks: an agent's `swarm/agent/<name>` label on what it is working on
// (PROTOCOL.md, "The one rule"). A role claims a job's lock as it chooses it
// (roles/index.ts); `agent.mjs claim`, `release` and `finish` do it by hand.

import { LabelGroupTaken, isKey } from './trackers/index.ts';
import { AGENT_PREFIX, claimWinner, freeFor, providers, requestKind, workItemOf } from './rules.ts';
import type { LabelLike } from './rules.ts';
import type { Client } from './client.ts';
import type { HostIssue } from './hosts/types.ts';
import type { Ref } from './refs.ts';
import type { WorkItem } from './trackers/types.ts';

/**
 * Whether another agent is on the work item a draft pull request is for. A
 * draft is its item's work in progress: an agent that starts an item holds the
 * item's lock while it opens the draft, so the draft is not free while the
 * item isn't. `resume` leaves such a draft out of what it offers; this reads
 * the item again, as it is now, once the draft's own lock is won.
 */
async function draftItemHeld(gh: Client, pr: { draft?: boolean; body?: string | null }, me: string): Promise<boolean> {
  const ref = pr.draft ? workItemOf(pr.body) : null;
  if (ref === null) return false;
  // A number names the GitHub issue a work item was copied from: the tracker finds the item, then it is read again by its key.
  const key = isKey(ref) || !gh.findIssue ? ref : (await gh.findIssue(ref))?.number;
  const item = key != null ? await gh.issue(key) : null;
  return item != null && !freeFor(item, me);
}

/**
 * Add the provider's label, then read the issue back: if another provider
 * labelled it at the same moment, the alphabetically first keeps it. Where
 * the locks are a group that takes one label (Linear's `swarm-agent`), the
 * tracker refuses the second instead, and that agent has lost. A draft pull
 * request is lost too while another agent holds its work item (draftItemHeld).
 * Returns true when `me` holds the issue.
 */
export async function claim(gh: Client, number: Ref, me: string): Promise<boolean> {
  const before = await gh.issue(number);
  // An item that isn't there can't be claimed: providers throws on it, as it always has.
  const holders = providers(before!);
  if (holders.length && !holders.includes(me)) return false;
  try {
    await gh.addLabel(number, AGENT_PREFIX + me);
  } catch (e) {
    if (e instanceof LabelGroupTaken) return false;
    throw e;
  }
  if (gh.dryRun) return true;
  const after = await gh.issue(number);
  if (claimWinner(after!) === me && !(!isKey(number) && await draftItemHeld(gh, after as HostIssue, me))) {
    // The board shows a claimed work item as In Progress; breaking it down is not building it.
    if (isKey(number) && (after as WorkItem).stage === 'unstarted' && !requestKind(after!)) await gh.setStage(number, 'started');
    return true;
  }
  await gh.removeLabel(number, AGENT_PREFIX + me);
  return false;
}

export async function release(gh: Pick<Client, 'removeLabel' | 'comment'>, number: Ref, me: string, reason?: string): Promise<void> {
  await gh.removeLabel(number, AGENT_PREFIX + me);
  if (reason) await gh.comment(number, `Released by ${me}: ${reason}\n\n<!-- agent: ${me} -->`);
}

/** An item a release took `me`'s lock off, as an event line names it. */
export interface Released { number: Ref; type: 'issue' | 'pull'; title?: string }

/**
 * Take `me`'s lock off everything it is on, at the end of a job or a tick.
 * Returns what was released.
 */
export async function releaseAll(gh: Client, me: string): Promise<Released[]> {
  const held = (i: { labels?: LabelLike[] }) => providers(i).includes(me);
  const open = await gh.openIssues();
  // Work in Review is closed, so it isn't among the open items: a ui tick's lock is on it there.
  const inReview = ((await gh.inQA?.()) ?? []).filter((q) => !open.some((i) => i.number === q.number));
  const mine: Released[] = [
    ...[...open, ...inReview].filter(held).map((i) => ({ number: i.number, type: 'issue' as const, title: i.title })),
    // A merged one too: auto-merge can land it while its lock is still on.
    ...[...await gh.openPulls(), ...await gh.closedPulls()].filter(held).map((p) => ({ number: p.number, type: 'pull' as const, title: p.title })),
  ];
  for (const item of mine) await gh.removeLabel(item.number, AGENT_PREFIX + me);
  return mine;
}
