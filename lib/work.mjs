// What the functions (lib/functions/) share: the board a command reads once
// per repository, and the orders and lookups more than one function uses.
// Moved here from tick.mjs, unchanged in what they decide. No function here
// writes.

import { isKey } from './workitems.mjs';
import { snapshot } from './snapshot.mjs';
import {
  BASE_BRANCH, FOCUS, REVIEWED, blockGraph, canonical, closingIssues, downstream, handsOff, isReviewable, linkedPulls,
  partOfIssues, priorityRank, providers, refsOf, splitFrom, uiVerdictIn,
} from './rules.mjs';

/** How long something has waited, as the desk says it: hours, or days from two of them. */
export const age = (h) => (h >= 48 ? `${Math.round(h / 24)} days` : `${Math.round(h)} hours`);

// An event keeps the name its label had at the time, so old names are read as today's.
const lastEvent = (events, type, test) =>
  events.filter((e) => e.event === type && test(canonical(e.label?.name ?? ''))).map((e) => e.created_at).sort().at(-1) ?? null;
/** When a label `test` accepts was last put on, from an item's events; null when never. */
export const lastLabeled = (events, test) => lastEvent(events, 'labeled', test);

/** What a skipped item says when the agent passed over it this tick. */
export const PASSED = 'you passed over it';

/** Whether `skip` (the --skip names) names a work item or a PR of this repository. */
export const passedOver = (gh, skip) => (i) => refsOf(i).some((r) => skip.has(isKey(r) ? r : `${gh.repo}#${r}`));

export const url = (item) => (item.html_url ? { url: item.html_url } : {});

const BOARDS = new WeakMap();

/**
 * One repository's board for one command: the reads every function starts
 * from, each worked out once and shared (on top of the snapshot's own memory).
 * `view` is a snapshot; a client is made one.
 */
export function board(given) {
  const view = snapshot(given);
  if (BOARDS.has(view)) return BOARDS.get(view);
  const once = (fn) => {
    let p;
    return () => (p ??= fn());
  };
  const b = {
    view,
    /** Every open pull request, a person's included. */
    every: once(() => view.openPulls()),
    /** The swarm's PRs, and people's marked `swarm/review-only`, which agents only review. */
    pulls: once(async () => (await b.every()).filter(isReviewable)),
    /** Every open work item, and those not marked hands-off. */
    issues: once(() => view.openIssues()),
    open: once(async () => (await b.issues()).filter((i) => !handsOff(i))),
    focused: once(async () => focusOf(view, await b.open())),
    /** Focus over every open item, hands-off ones too, as the sweep has always read it. */
    focusedAll: once(async () => focusOf(view, await b.issues())),
    byRef: once(async () => new Map((await b.open()).flatMap((i) => refsOf(i).map((r) => [r, i])))),
    linked: once(async () => linkedPulls(await b.every())),
    /** A PR's checks, reviews and when it was last pushed: three reads, each made once per command. */
    detail: async (pr) => {
      const [checks, reviews, commit] = await Promise.all([view.checks(pr.head.sha), view.reviews(pr.number), view.commit(pr.head.sha)]);
      return { checks, reviews, pushedAt: commit.commit.committer.date };
    },
    /** With `reviewed` required on the base branch, GitHub holds the merge for the verdict itself. */
    gated: once(async () => (await view.requiredChecks()).includes(REVIEWED)),
    /**
     * The item in focus that puts a PR in focus, or null: one it closes or is
     * part of is in focus. It may name the item by its key or by the GitHub
     * issue it was copied from.
     */
    pullFocus: async (pr) => {
      const [byRef, focused] = await Promise.all([b.byRef(), b.focused()]);
      for (const n of [...closingIssues(pr.body), ...partOfIssues(pr.body)]) {
        const owner = byRef.has(n) ? focused.of(byRef.get(n)) : null;
        if (owner != null) return owner;
      }
      return null;
    },
    /**
     * The PRs the pull request functions look at, with their checks, reviews
     * and when they were last pushed: those with `me`'s lock first (a lock left
     * from a tick that died is work to pick back up), then oldest first. With
     * scope `focus`, only those in focus: a builder leaves the rest to the
     * other ticks while it has work in focus, and doesn't read them.
     */
    seen: (() => {
      const memo = new Map();
      return ({ me, scope = 'all' }) => {
        const key = `${me}\n${scope}`;
        if (!memo.has(key)) {
          memo.set(key, (async () => {
            const pulls = await b.pulls();
            const order = [...pulls.filter((p) => providers(p).includes(me)), ...pulls.filter((p) => !providers(p).includes(me))];
            const out = [];
            for (const pr of order) {
              if (scope === 'focus' && (await b.pullFocus(pr)) == null) continue;
              out.push({ pr, ...await b.detail(pr) });
            }
            return out;
          })());
        }
        return memo.get(key);
      };
    })(),
  };
  BOARDS.set(view, b);
  return b;
}

// A blocker as `blockers` names it ('#21', 'ABC-9'), as an item's reference.
const blockerRef = (b) => (typeof b === 'string' && /^#\d+$/.test(b) ? Number(b.slice(1)) : b);

/**
 * What the owner put first: the open items in the current cycle (the sprint)
 * or labelled `swarm/focus`, and what those need: their children (the parent
 * link) and every open item one of them waits on, down the whole chain of
 * both, so a sprint item is never stuck behind work nobody will start.
 * Naming an item in a description puts nothing in focus.
 * open: the open work items. Returns { of(issue): the number of the focused
 * item that puts it in focus, or null }.
 */
export async function focusOf(gh, open) {
  const byRef = new Map(open.flatMap((i) => refsOf(i).map((r) => [r, i])));
  const owner = new Map();
  const queue = [];
  const add = (item, by) => {
    if (!item || owner.has(item.number)) return;
    for (const r of refsOf(item)) owner.set(r, by);
    queue.push(item);
  };
  const focused = await gh.openIssues([FOCUS]);
  for (const f of focused) add(f, f.number);
  while (queue.length) {
    const item = queue.shift();
    for (const n of await gh.subIssues(item.number)) add(byRef.get(n), owner.get(item.number));
    for (const b of await gh.blockers(item)) add(byRef.get(blockerRef(b)), owner.get(item.number));
  }
  return { of: (issue) => refsOf(issue).map((r) => owner.get(r)).find((v) => v != null) ?? null };
}

/**
 * The order to start claimable work items in: priority, urgent first;
 * then the one more open work waits on, counted down the whole chain of
 * "Blocked by" lines and the tracker's blocking relations; then the oldest. A
 * part of an item being built counts what waits on that item, and is as old
 * as it: finishing comes before starting. Items equal on all keep the order
 * they came in.
 */
export async function startOrder(gh, candidates, open) {
  return (await rankCandidates(gh, candidates, open)).sort(byRank).map((r) => r.issue);
}

export const byRank = (a, b) => a.priority - b.priority || b.unblocks - a.unblocks || a.since.localeCompare(b.since);

/** What startOrder orders by: [{ issue, priority: its rank, unblocks: how many open items wait on it, since: how old it counts as }], as given. */
export async function rankCandidates(gh, candidates, open) {
  const blocks = blockGraph(open);
  const waiting = async (i) => downstream(blocks, i.number, (await gh.blocking?.(i)) ?? []);
  return Promise.all(candidates.map(async (issue) => {
    const whole = splitFrom(issue, open);
    const unblocks = new Set([...await waiting(issue), ...(whole ? await waiting(whole) : [])]);
    return { issue, priority: priorityRank(issue), unblocks: unblocks.size, since: (whole ?? issue).created_at };
  }));
}

/** The sub-issues of an item that was split, once all are closed and one at least is not Canceled; else null. */
export async function finishedParts(gh, item) {
  const parts = await Promise.all((await gh.subIssues(item.number, 1)).map((k) => gh.findIssue(k)));
  return parts.every((p) => p.state !== 'open') && parts.some((p) => p.stage !== 'cancelled') ? parts : null;
}

/**
 * Whether an item's parts are done and the sweep has yet to move it on. One
 * with the owner's word on what failed came back from Review: an agent's again.
 */
export const isSweeps = async (gh, item) => item.stage === 'started' && Boolean(await finishedParts(gh, item))
  && !(await returnedFrom(gh, item)).returned?.feedback.length;

/** For the job of a part of an item being built: which item, and what that changes. {} for any other. */
export const partOf = (item, open) => {
  const whole = item && splitFrom(item, open);
  return whole ? { partOf: {
    issue: whole.number, title: whole.title, ...url(whole),
    how: `One part of ${whole.number} (agent.mjs show ${whole.number} lists the others and their states). Build only this part; its PR says "Closes ${item.number} (part of ${whole.number})". Never close ${whole.number} yourself: the sweep moves it on after its last part.`,
  } } : {};
};

const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
const AGENT_MARKER = /<!-- agent(?:-heartbeat)?: /;

/**
 * The merged pull requests that shipped a work item, the oldest merge first:
 * [{ pull, url, merged_at, sha: its merge commit }]. They are found among the
 * item's links: the sweep links each PR it follows. An item that was split was
 * shipped by the PRs that closed its parts. [] for an item none shipped, or
 * where the client can't say.
 */
export async function shippedBy(gh, item) {
  if (!gh.links || !isKey(item.number)) return [];
  const numbers = [...new Set((await gh.links(item.number))
    .map((l) => PR_URL.exec(l.url ?? '')).filter((m) => m && m[1] === gh.repo).map((m) => Number(m[2])))];
  const refs = [...refsOf(item), ...await gh.subIssues(item.number)];
  const merged = [];
  for (const n of numbers) {
    const pr = await gh.pull(n);
    if (pr?.merged_at && closingIssues(pr.body).some((r) => refs.includes(r))) merged.push({ pull: n, url: pr.html_url, merged_at: pr.merged_at, sha: pr.merge_commit_sha ?? null });
  }
  return merged.sort((a, b) => a.merged_at.localeCompare(b.merged_at));
}

/**
 * Whether a work item came back from QA: a merged PR closes it, yet it is
 * open again, because the owner sent it back to Todo with a comment saying
 * which criterion failed, or a ui-review failed it (PROTOCOL.md, "Where the
 * work is"). Then the job carries `returned`: the PRs that shipped it, the
 * people's comments since the last of them merged and any ui-review's `fail`,
 * and how to go on, so the agent fixes what failed rather than building the
 * item again. {} for any other item.
 */
export async function returnedFrom(gh, item) {
  const merged = (await shippedBy(gh, item)).map(({ pull, url, merged_at }) => ({ pull, url, merged_at }));
  if (!merged.length) return {};
  const since = merged.at(-1).merged_at;
  // An agent's other comments (a release, a question) are not feedback; a ui-review's `fail` is what failed.
  const feedback = (await gh.comments(item.number))
    .filter((c) => c.created_at > since && (!AGENT_MARKER.test(c.body ?? '') || uiVerdictIn(c.body)?.verdict === 'fail'))
    .map((c) => ({ at: c.created_at, text: c.body }));
  const shipped = merged.map((p) => `#${p.pull}`).join(', ');
  const how = feedback.length
    ? `This came back from QA: ${shipped} shipped it, and the feedback says what failed. Fix only that, on a fresh branch from ${BASE_BRANCH}, in a new PR that says "Closes ${item.number}"; don't build again what already shipped.`
    : `This came back from QA after ${shipped} merged, but no comment since says what failed. Don't guess: ask with agent.mjs needs-human ${item.number} "<which criterion failed?>".`;
  return { returned: { pulls: merged, feedback, how } };
}
