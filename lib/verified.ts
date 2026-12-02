// The verified commit (docs/specs/2026-11-30-ui-review-after-merge.md, "The
// verified commit"): the newest commit on the base branch that is older than
// every merge still waiting for a ui-review, or failed by one. What is built
// from it has no unwalked or failed work in it.
//
// The sweep works it out, since it is the one that sees every merge: for each
// work item it remembers the first pull request merged since a verdict last
// stood on the item (`waiting`, kept on the Agent desk from one run to the
// next), and lets go of it when a verdict stands again or the owner moves the
// item on. `agent.mjs verified` reads what the last run wrote.

import { BASE_BRANCH, DESK, isReady, labelNames, refText, refsOf, requestKind, uiVerdict, uiVerdictLabel } from './rules.ts';
import { shippedBy } from './work.ts';
import type { Untyped } from './untyped.ts';

const WAITING = /<!-- swarm-waiting: (.*?) -->/s;
const VERIFIED = /<!-- swarm-verified: (.*?) -->/s;
// A work item with a merged pull request that is in one of these again came back from QA.
const BACK = ['unstarted', 'started', 'needs-human'];
const LISTED = 30; // holders a record names; the rest are counted

const parse = (re, stored) => {
  try {
    const v = JSON.parse(re.exec(stored ?? '')[1]);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null; // none yet, or one somebody broke by hand
  }
};

/** The merges still waiting, as the desk keeps them: { [key]: { pull, sha, at, failed? } }; {} with none. */
export const readWaiting = (stored) => parse(WAITING, stored) ?? {};
/** The verified commit as the last sweep recorded it, or null: { commit, head, behind, asOf, heldBy, more, counts, unplaced }. */
export const readVerified = (stored) => parse(VERIFIED, stored);

/** The desk's markers for what a run found: the next run, and `agent.mjs verified`, read them back. */
export const verifiedMarkers = ({ waiting, verified }) => [
  ...(waiting && Object.keys(waiting).length ? [`<!-- swarm-waiting: ${JSON.stringify(waiting)} -->`] : []),
  ...(verified ? [`<!-- swarm-verified: ${JSON.stringify(verified)} -->`] : []),
];

/** Whether merged work in Review has no verdict standing on it: it holds the verified commit, the owner's own included. */
const unwalked = (item) => item.stage === 'qa' && !requestKind(item) && !uiVerdict(item);

/**
 * What a run makes of the merges. `stored`: the desk's state from the last
 * run. `merges`: the merges this run followed into Review, [{ key, pull, sha,
 * at }]. Returns { waiting, verified, lines }: the records to keep, the
 * verified commit (null when GitHub wouldn't say), and what to log.
 *
 * A record is made at an item's first merge since a verdict stood on it, and
 * kept while the item is in Review without one, or back in Todo, In Progress
 * or Needs Human. It goes when a verdict stands, or the owner moves the item
 * to Done, Canceled or Backlog. Work in Review from before the records began
 * is given one from its links, once.
 */
export async function trackVerified(gh, { stored = '', merges = [], now = Date.now() }) {
  const lines = [];
  const waiting = { ...readWaiting(stored) };
  for (const m of merges) waiting[m.key] ??= { pull: m.pull, sha: m.sha ?? null, at: m.at };

  // Work that waits with no record: it reached Review, or failed, before the records began.
  const unplaced = [];
  const older = [
    ...((await gh.inQA?.()) ?? []).filter(unwalked),
    ...((await gh.labelledItems?.(uiVerdictLabel('fail'))) ?? []).filter((i) => BACK.includes(i.stage)),
  ];
  for (const item of older.filter((i) => !waiting[i.number])) {
    const first = (await shippedBy(gh, item))[0];
    if (first) waiting[item.number] = { pull: first.pull, sha: first.sha, at: first.merged_at, ...(item.stage === 'qa' ? {} : { failed: true }) };
    else if (!unplaced.includes(item.number)) unplaced.push(item.number);
  }

  const holders = [];
  for (const [key, rec] of Object.entries<Untyped>(waiting)) {
    const item = await gh.findIssue(key);
    if (item && BACK.includes(item.stage)) {
      rec.failed = true;
      holders.push({ item: key, ...rec, why: 'failed' });
    } else if (item && unwalked(item)) {
      holders.push({ item: key, ...rec, why: rec.failed ? 'fix not walked' : 'not walked' });
    } else {
      // A verdict stands, or the owner moved it on (Done, Canceled, Backlog), or it is gone.
      delete waiting[key];
    }
  }
  holders.sort((a, b) => a.at.localeCompare(b.at));

  let verified = null;
  try {
    const head = (await gh.commit(BASE_BRANCH)).sha;
    // How many items hold it, by why: every one, where `heldBy` names only the first of them.
    const counts = {};
    for (const h of holders) counts[h.why] = (counts[h.why] ?? 0) + 1;
    const base = { head, asOf: new Date(now).toISOString(), heldBy: holders.slice(0, LISTED).map(({ item, pull, why }) => ({ item, pull, why })), more: Math.max(0, holders.length - LISTED), counts, unplaced };
    if (!holders.length) {
      verified = { commit: head, behind: 0, ...base };
    } else {
      const first = holders[0];
      const sha = first.sha ?? (await gh.pull(first.pull)).merge_commit_sha;
      const commit = (await gh.commit(sha)).parents[0].sha;
      verified = { commit, behind: (await gh.compare(commit, head)).ahead_by, ...base };
    }
  } catch (e) {
    lines.push(`couldn't work out the verified commit: ${e.message}`);
  }
  const before = readVerified(stored);
  if (verified && verified.commit !== before?.commit) lines.push(verifiedLine(verified));
  return { waiting, verified, lines };
}

const RECORDS = new WeakMap(); // a command's view of a repository -> the sweep's records, as the desk has them

/**
 * The sweep's records of the merges that wait ({ [key]: { pull, sha, at,
 * failed? } }), as a tick reads them: one read of the desk's comments for each
 * repository in a command. {} where there is no desk, or it can't be read,
 * which is said on stderr and never costs the tick.
 */
export function waitingRecords(view) {
  if (!RECORDS.has(view)) {
    RECORDS.set(view, (async () => {
      try {
        // The desk is among the open items the command has read already.
        const desk = (await view.openIssues()).find((i) => labelNames(i).includes(DESK));
        return desk ? readWaiting([desk.body ?? '', ...(await view.comments(desk.number)).map((c) => c.body ?? '')].join('\n')) : {};
      } catch (e) {
        console.error(`the desk's records of merged work can't be read (${e.message}); going by the labels alone`);
        return {};
      }
    })());
  }
  return RECORDS.get(view);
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
export async function cameBack(view) {
  const waiting = await waitingRecords(view);
  const fail = uiVerdictLabel('fail');
  return (item) => isReady(item) && (labelNames(item).includes(fail) || refsOf(item).some((r) => Object.hasOwn(waiting, r)));
}

/**
 * For `ui-review`: when the merge an item waits on happened, by the sweep's
 * record of it, or null for an item with none yet. The item with the oldest is
 * the one that holds the verified commit, so it is the one to walk first.
 */
export async function waitingSince(view) {
  const waiting = await waitingRecords(view);
  return (item) => refsOf(item).map((r) => waiting[r]?.at).find(Boolean) ?? null;
}

/** The desk's sentence on the verified commit. */
export function verifiedLine(v) {
  const short = (sha) => `\`${sha.slice(0, 7)}\``;
  const lost = v.unplaced?.length ? ` ${v.unplaced.map(refText).join(', ')} wait${v.unplaced.length === 1 ? 's' : ''} for a walk with no merged pull request linked, so ${v.unplaced.length === 1 ? 'it holds' : 'they hold'} nothing.` : '';
  if (!v.heldBy.length) return `\`${BASE_BRANCH}\` is verified up to its head, ${short(v.commit)}: no merged work waits for a ui-review or failed one.${lost}`;
  const [first] = v.heldBy;
  const rest = v.heldBy.length + (v.more ?? 0) - 1;
  return `\`${BASE_BRANCH}\` is verified up to ${short(v.commit)}, ${v.behind} ${v.behind === 1 ? 'merge' : 'merges'} behind its head. ${refText(first.item)} holds it (#${first.pull}, ${first.why})${rest ? `, and ${rest} more ${rest === 1 ? 'item waits' : 'items wait'} behind it` : ''}.${lost}`;
}
