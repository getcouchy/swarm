// The verified commit (docs/specs/2026-11-30-ui-review-after-merge.md, "The
// verified commit"): the newest commit on the base branch that is older than
// every merge still waiting for a ui-review, or failed by one. What is built
// from it has no unwalked or failed work in it.
//
// The sweep works it out, since it is the one that sees every merge: for each
// work item it remembers the first pull request merged since a verdict last
// stood on the item (`waiting`, kept on the Agent desk from one run to the
// next), and lets go of it when a verdict stands again or the owner moves the
// item on. `agent.ts verified` reads what the last run wrote.

import { BASE_BRANCH, DESK, isReady, labelNames, refText, refsOf, requestKind, uiVerdict, uiVerdictLabel } from './rules.ts';
import { landings, shippedBy, unlanded } from './work.ts';
import { intoProject } from './projects.ts';
import { snapshot } from './snapshot.ts';
import type { ClientReads, Issue } from './client.ts';
import type { Key } from './refs.ts';
import type { Item } from './rules.ts';
import type { WorkItem } from './trackers/types.ts';

/** A merge still waiting for a ui-review, as the desk keeps it, by the work item's key. */
export interface Waiting { pull: number; sha: string | null; at: string; failed?: boolean }
/**
 * What holds the verified commit back: an item, the PR that merged for it, and why. `unshipped`, looked for only on the
 * first of them: it is in Review, and this PR of its merged into its project's branch with no merge of the project found
 * since, so nobody can walk it.
 */
export interface Holder { item: Key; pull: number; why: 'failed' | 'fix not walked' | 'not walked'; unshipped?: number }
/** The verified commit as a sweep records it. */
export interface Verified {
  commit: string;
  head: string;
  behind: number;
  asOf: string;
  heldBy: Holder[];
  /** Holders past the ones heldBy names. */
  more: number;
  counts: Partial<Record<Holder['why'], number>>;
  /** Work waiting for a walk with no merged pull request linked. */
  unplaced: Key[];
}
/** A merge a run followed into Review. */
export interface Merge { key: Key; pull: number; sha?: string | null; at: string }

const WAITING = /<!-- swarm-waiting: (.*?) -->/s;
const VERIFIED = /<!-- swarm-verified: (.*?) -->/s;
// A work item with a merged pull request that is in one of these again came back from QA.
const BACK = ['unstarted', 'started', 'needs-human'];
const LISTED = 30; // holders a record names; the rest are counted

const parse = (re: RegExp, stored: string | null | undefined) => {
  try {
    const v: unknown = JSON.parse(re.exec(stored ?? '')![1]!);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null; // none yet, or one somebody broke by hand
  }
};

/** The merges still waiting, as the desk keeps them: { [key]: { pull, sha, at, failed? } }; {} with none. */
export const readWaiting = (stored: string | null | undefined): Record<Key, Waiting> => (parse(WAITING, stored) as Record<Key, Waiting> | null) ?? {};
/** The verified commit as the last sweep recorded it, or null: { commit, head, behind, asOf, heldBy, more, counts, unplaced }. */
export const readVerified = (stored: string | null | undefined) => parse(VERIFIED, stored) as Verified | null;

/** The desk's markers for what a run found: the next run, and `agent.ts verified`, read them back. */
export const verifiedMarkers = ({ waiting, verified }: { waiting?: Record<Key, Waiting> | null; verified?: Verified | null }) => [
  ...(waiting && Object.keys(waiting).length ? [`<!-- swarm-waiting: ${JSON.stringify(waiting)} -->`] : []),
  ...(verified ? [`<!-- swarm-verified: ${JSON.stringify(verified)} -->`] : []),
];

/** The desk's state with `merges` in its `swarm-waiting` record, as trackVerified would add them: for a run that may not get that far. */
export function recordMerges(stored: string, merges: Merge[]): string {
  if (!merges.length) return stored;
  const waiting = { ...readWaiting(stored) };
  for (const m of merges) waiting[m.key] ??= { pull: m.pull, sha: m.sha ?? null, at: m.at };
  return [...stored.split('\n').filter((l) => !/^<!-- swarm-waiting: /.test(l.trim())), ...verifiedMarkers({ waiting })].join('\n');
}

/** Whether merged work in Review has no verdict standing on it: it holds the verified commit, the owner's own included. */
const unwalked = (item: WorkItem) => item.stage === 'qa' && !requestKind(item) && !uiVerdict(item);

/**
 * What a run makes of the merges. `stored`: the desk's state from the last
 * run. `merges`: the merges this run followed into Review, [{ key, pull, sha,
 * at }]. Returns { waiting, verified, lines }: the records to keep, the
 * verified commit (null when GitHub wouldn't say), and what to log.
 *
 * A record is made at an item's first merge since a verdict stood on it, and
 * kept while the item is in Review without one, or back in Todo, In Progress
 * or Needs Human. In Code Complete it is kept while what it is of is still the
 * base branch's: the item failed, or was never walked, and what merged since is
 * only on its project's branch. It goes when a verdict stands, or the owner
 * moves the item to Done, Canceled or Backlog. Work in Review from before the records began
 * is given one from its links, once. A record is of a merge into the base
 * branch: for work that merged into its project's branch, the project's
 * (work.ts, Landing). Where none of the project's is found, it is of the merge
 * into the branch, and holds all the same: at the newest commit of the base
 * branch that the project's had by then.
 */
export async function trackVerified(
  gh: ClientReads,
  { stored = '', merges = [], now = Date.now() }: { stored?: string; merges?: Merge[]; now?: number },
): Promise<{ waiting: Record<Key, Waiting>; verified: Verified | null; lines: string[] }> {
  const lines: string[] = [];
  const waiting = { ...readWaiting(stored) };
  for (const m of merges) waiting[m.key] ??= { pull: m.pull, sha: m.sha ?? null, at: m.at };

  // Work that waits with no record: it reached Review, or failed, before the records began.
  const unplaced: Key[] = [];
  const view = snapshot(gh); // each pull request read once
  const older = [
    ...((await gh.inQA?.()) ?? []).filter(unwalked),
    ...((await gh.labelledItems?.(uiVerdictLabel('fail'))) ?? []).filter((i) => BACK.includes(i.stage) || i.stage === 'code-complete'),
  ];
  for (const item of older.filter((i) => !waiting[i.number])) {
    const shipped = await shippedBy(view, item);
    const first = landings(shipped)[0] ?? shipped.map(({ pull, sha, merged_at }) => ({ pull, sha, at: merged_at }))[0];
    if (first) waiting[item.number] = { ...first, ...(item.stage === 'qa' ? {} : { failed: true }) };
    else if (!unplaced.includes(item.number)) unplaced.push(item.number);
  }

  // Whether the merge a record is of is on the base branch: itself, or by its project's.
  const onBase = async (item: WorkItem, rec: Waiting) => (await shippedBy(view, item)).some((s) => s.landed && [s.pull, s.landed.pull].includes(rec.pull));
  const whys = new Map<Key, Holder['why']>();
  const inReview = new Map<Key, WorkItem>();
  for (const [key, rec] of Object.entries(waiting)) {
    const item = await gh.findIssue!(key);
    const fixed = item?.stage === 'code-complete'; // its fix is on its project's branch alone: the base branch still has what failed
    if (item && (BACK.includes(item.stage) || (fixed && (rec.failed || labelNames(item).includes(uiVerdictLabel('fail')))))) {
      rec.failed = true;
      whys.set(key, 'failed');
    } else if (item && fixed && !uiVerdict(item) && (await onBase(item, rec))) {
      whys.set(key, 'not walked'); // more of it merged into the branch before anyone walked what shipped
    } else if (item && unwalked(item)) {
      inReview.set(key, item);
      whys.set(key, rec.failed ? 'fix not walked' : 'not walked');
    } else {
      // A verdict stands, or the owner moved it on (Done, Canceled, Backlog), or it is gone.
      delete waiting[key];
    }
  }
  let verified: Verified | null = null;
  try {
    const oldest = () => Object.keys(waiting).sort((a, b) => waiting[a]!.at.localeCompare(waiting[b]!.at))[0];
    // A record of a merge into a project's branch, whose commit is not on the base branch: the project's PR had not merged
    // when it was made, or it is from before this looked for one. The one that would hold is put right, and so on until
    // one is, or has no merge of the project yet.
    let onBranch = false;
    for (let key = oldest(); key; key = oldest()) {
      onBranch = intoProject(await view.pull(waiting[key]!.pull));
      const first = onBranch ? landings(await shippedBy(view, (await gh.findIssue!(key))!))[0] : null;
      if (!first) break;
      waiting[key] = { ...waiting[key]!, ...first };
    }
    const holders: (Holder & Waiting)[] = Object.entries(waiting).map(([key, rec]) => ({ item: key, ...rec, why: whys.get(key)! })).sort((a, b) => a.at.localeCompare(b.at));
    const waits = holders[0] && inReview.get(holders[0].item);
    if (waits) {
      try {
        const pending = unlanded(await shippedBy(view, waits));
        if (pending) holders[0]!.unshipped = pending.pull;
      } catch (e) {
        lines.push(`couldn't tell whether ${waits.number} has shipped: ${(e as Error).message}`); // costs the desk's reason, not the commit
      }
    }
    const head = (await gh.commit(BASE_BRANCH)).sha;
    // How many items hold it, by why: every one, where `heldBy` names only the first of them.
    const counts: Verified['counts'] = {};
    for (const h of holders) counts[h.why] = (counts[h.why] ?? 0) + 1;
    const base = { head, asOf: new Date(now).toISOString(), heldBy: holders.slice(0, LISTED).map(({ item, pull, why, unshipped }) => ({ item, pull, why, ...(unshipped ? { unshipped } : {}) })), more: Math.max(0, holders.length - LISTED), counts, unplaced };
    if (!holders.length) {
      verified = { commit: head, behind: 0, ...base };
    } else {
      const first = holders[0]!;
      const sha = first.sha ?? (await gh.pull(first.pull)).merge_commit_sha;
      const commit = onBranch ? (await gh.compare(head, sha!)).merge_base_commit!.sha : (await gh.commit(sha!)).parents[0]!.sha;
      verified = { commit, behind: (await gh.compare(commit, head)).ahead_by, ...base };
    }
  } catch (e) {
    lines.push(`couldn't work out the verified commit: ${(e as Error).message}`);
  }
  const before = readVerified(stored);
  if (verified && verified.commit !== before?.commit) lines.push(verifiedLine(verified));
  return { waiting, verified, lines };
}

type DeskReads = Pick<ClientReads, 'openIssues' | 'comments'>;
const RECORDS = new WeakMap<object, Promise<Record<Key, Waiting>>>(); // a command's view of a repository -> the sweep's records, as the desk has them

/**
 * The sweep's records of the merges that wait ({ [key]: { pull, sha, at,
 * failed? } }), as a tick reads them: one read of the desk's comments for each
 * repository in a command. {} where there is no desk, or it can't be read,
 * which is said on stderr and never costs the tick.
 */
export function waitingRecords(view: DeskReads): Promise<Record<Key, Waiting>> {
  if (!RECORDS.has(view)) {
    RECORDS.set(view, (async () => {
      try {
        // The desk is among the open items the command has read already.
        const desk = (await view.openIssues()).find((i) => labelNames(i).includes(DESK));
        return desk ? readWaiting([desk.body ?? '', ...(await view.comments(desk.number)).map((c) => c.body ?? '')].join('\n')) : {};
      } catch (e) {
        console.error(`the desk's records of merged work can't be read (${(e as Error).message}); going by the labels alone`);
        return {};
      }
    })());
  }
  return RECORDS.get(view)!;
}


/**
 * For `start`: which ready work items came back from QA, and so come before
 * new work, in focus or not (the spec's "Failed work comes first"). Returns
 * (item) => boolean. One is back when a ui-review failed it (it carries the
 * `fail` label) or the sweep holds a record for it: a pull request for it
 * merged, and it is in Todo or In Progress again, whoever sent it there. Each
 * such item holds the verified commit until its fix is walked.
 *
 * Costs one read of the desk's comments for each repository in a command.
 * A desk that can't be read leaves the label to say.
 */
export async function cameBack(view: DeskReads): Promise<(item: Issue) => boolean> {
  const waiting = await waitingRecords(view);
  const fail = uiVerdictLabel('fail');
  return (item: Issue) => isReady(item) && (labelNames(item).includes(fail) || refsOf(item).some((r) => Object.hasOwn(waiting, r)));
}

/**
 * For `ui-review`: when the merge an item waits on happened, by the sweep's
 * record of it, or null for an item with none yet. The item with the oldest is
 * the one that holds the verified commit, so it is the one to walk first.
 */
export async function waitingSince(view: DeskReads): Promise<(item: Pick<Item, 'number' | 'aliases'>) => string | null> {
  const waiting = await waitingRecords(view);
  return (item) => refsOf(item).map((r) => waiting[r]?.at).find(Boolean) ?? null;
}

/** The desk's sentence on the verified commit. */
export function verifiedLine(v: Verified): string {
  const short = (sha: string) => `\`${sha.slice(0, 7)}\``;
  const lost = v.unplaced?.length ? ` ${v.unplaced.map(refText).join(', ')} wait${v.unplaced.length === 1 ? 's' : ''} for a walk with no merged pull request linked, so ${v.unplaced.length === 1 ? 'it holds' : 'they hold'} nothing.` : '';
  if (!v.heldBy.length) return `\`${BASE_BRANCH}\` is verified up to its head, ${short(v.commit)}: no merged work waits for a ui-review or failed one.${lost}`;
  const first = v.heldBy[0]!;
  const rest = v.heldBy.length + (v.more ?? 0) - 1;
  const name = refText(first.item);
  const stuck = first.unshipped ? ` #${first.unshipped} merged into its project's branch, and no merged pull request from that branch into \`${BASE_BRANCH}\` is found since, so ${name} can't be walked. It holds until that pull request merges; if the project doesn't merge that way, the owner must move ${name} on to Done, Canceled or Backlog.` : '';
  return `\`${BASE_BRANCH}\` is verified up to ${short(v.commit)}, ${v.behind} ${v.behind === 1 ? 'merge' : 'merges'} behind its head. ${name} holds it (#${first.pull}, ${first.why})${rest ? `, and ${rest} more ${rest === 1 ? 'item waits' : 'items wait'} behind it` : ''}.${stuck}${lost}`;
}
