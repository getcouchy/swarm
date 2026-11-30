// Locks: an agent's `swarm/agent/<name>` label on what it is working on
// (PROTOCOL.md, "The one rule"). The engine claims a job's lock; `agent.mjs
// claim`, `release` and `finish` do it by hand. Moved here from tick.ts,
// unchanged, so the engine and the tick can both use them.

import { LabelGroupTaken, isKey } from './workitems.ts';
import { AGENT_PREFIX, claimWinner, providers, requestKind } from './rules.ts';
import type { LabelLike } from './rules.ts';
import type { Client } from './client.ts';
import type { Ref } from './refs.ts';
import type { WorkItem } from './trackers/types.ts';

/**
 * Add the provider's label, then read the issue back: if another provider
 * labelled it at the same moment, the alphabetically first keeps it. Where
 * the locks are a group that takes one label (Linear's `swarm-agent`), the
 * tracker refuses the second instead, and that agent has lost.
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
  if (claimWinner(after!) === me) {
    // The board shows a claimed work item as In Progress; breaking it down is not building it.
    if (isKey(number) && (after as WorkItem).stage === 'unstarted' && !requestKind(after!)) await gh.setStage!(number, 'started');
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
