// What the functions (lib/functions/) share: the board a command reads once
// per repository, and the orders and lookups more than one function uses.
// Moved here from tick.ts, unchanged in what they decide. No function here
// writes.

import { isKey } from './trackers/index.ts';
import { markOutdated } from './outdated.ts';
import { snapshot } from './snapshot.ts';
import { inBranch, intoProject, mergesProject } from './projects.ts';
import {
  BASE_BRANCH, FOCUS, REVIEWED, blockGraph, canonical, closingIssues, downstream, handsOff, isReviewable, linkedPulls,
  partOfIssues, priorityRank, providers, refsOf, splitFrom, uiVerdictIn, workItemOf,
} from './rules.ts';
import type { Item } from './rules.ts';
import type { ClientReads } from './client.ts';
import type { Asked } from './functions/types.ts';
import type { CheckRun, PullRequest, Review } from './hosts/types.ts';
import type { Ref } from './refs.ts';
import type { Snapshot } from './snapshot.ts';
import type { WorkItem } from './trackers/types.ts';

/** How long something has waited, as the desk says it: hours, or days from two of them. */
export const age = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : `${Math.round(h)} hours`);

// An event keeps the name its label had at the time, so old names are read as today's.
type EventLike = { event: string; label?: { name: string }; created_at: string };
const lastEvent = (events: EventLike[], type: string, test: (name: string) => boolean): string | null =>
  events.filter((e) => e.event === type && test(canonical(e.label?.name ?? ''))).map((e) => e.created_at).sort().at(-1) ?? null;
/** When a label `test` accepts was last put on, from an item's events; null when never. */
export const lastLabeled = (events: EventLike[], test: (name: string) => boolean) => lastEvent(events, 'labeled', test);

/**
 * Whether a request failed because its service's budget is spent. The client has waited for it by then, and the next
 * request would wait as long, so a loop that passes over an item it can't read must stop at this one.
 */
export const budgetSpent = (e: unknown): boolean => (e as { status?: number } | null)?.status === 429;

/** What a skipped item says when the agent passed over it this tick. */
export const PASSED = 'you passed over it';

/** Whether `skip` (the --skip names) names a work item or a PR of this repository. */
export const passedOver = (gh: { repo: string }, skip: ReadonlySet<string>) => (i: Pick<Item, 'number' | 'aliases'>) => refsOf(i).some((r) => skip.has(isKey(r) ? r : `${gh.repo}#${r}`));

export const url = (item: { html_url?: string }) => (item.html_url ? { url: item.html_url } : {});

/** Which focused item puts an item in focus. */
export interface Focus { of(issue: Pick<Item, 'number' | 'aliases'>): Ref | null }
/** A PR's checks, reviews and when it was last pushed. */
export interface PullDetail { checks: CheckRun[]; reviews: Review[]; pushedAt: string }
/** A PR the pull request functions look at, with its detail. */
export interface SeenPull extends PullDetail { pr: PullRequest }

/** One repository's board for one command: see board(). */
export interface Board {
  view: Snapshot<ClientReads>;
  every(): Promise<PullRequest[]>;
  pulls(): Promise<PullRequest[]>;
  issues(): Promise<WorkItem[]>;
  open(): Promise<WorkItem[]>;
  focused(): Promise<Focus>;
  focusedAll(): Promise<Focus>;
  byRef(): Promise<Map<Ref, WorkItem>>;
  linked(): Promise<Map<Ref, PullRequest[]>>;
  detail(pr: PullRequest): Promise<PullDetail>;
  gated(base?: string): Promise<boolean>;
  pullFocus(pr: PullRequest): Promise<Ref | null>;
  itemHandsOff(pr: PullRequest): Promise<boolean>;
  seen(o: { me: string; scope?: Asked }): Promise<SeenPull[]>;
}

const BOARDS = new WeakMap<object, Board>();

/**
 * One repository's board for one command: the reads every function starts
 * from, each worked out once and shared (on top of the snapshot's own memory).
 * `view` is a snapshot; a client is made one.
 */
export function board(given: ClientReads): Board {
  const view = snapshot(given);
  if (BOARDS.has(view)) return BOARDS.get(view)!;
  const once = <T>(fn: () => Promise<T>) => {
    let p: Promise<T> | undefined;
    return () => (p ??= fn());
  };
  const b: Board = {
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
    /** A PR's checks, reviews and when it was last pushed: three reads, each made once per command. An `ok` the PR has changed since is marked (outdated.ts). */
    detail: async (pr) => {
      const [checks, reviews, commit] = await Promise.all([view.checks(pr.head.sha), view.reviews(pr.number), view.commit(pr.head.sha)]);
      return { checks, reviews: await markOutdated(view, pr, reviews), pushedAt: commit.commit.committer.date };
    },
    /**
     * With `reviewed` required on the branch a PR merges into (the base
     * branch unless told: a project's branch has rules of its own), GitHub
     * holds the merge for the verdict itself. The snapshot reads each branch once.
     */
    gated: async (base?: string) => (await view.requiredChecks(base)).includes(REVIEWED),
    /**
     * The item in focus that puts a PR in focus, or null: one it closes or is
     * part of is in focus. It may name the item by its key or by the GitHub
     * issue it was copied from.
     */
    pullFocus: async (pr) => {
      const [byRef, focused] = await Promise.all([b.byRef(), b.focused()]);
      for (const n of [...closingIssues(pr.body), ...partOfIssues(pr.body)]) {
        const owner = byRef.has(n) ? focused.of(byRef.get(n)!) : null;
        if (owner != null) return owner;
      }
      // A project's own PR closes nothing: it is in focus through any item of its branch that is.
      if (mergesProject(pr)) {
        for (const item of (await b.open()).filter((i) => inBranch(i, pr.head.ref))) {
          const owner = focused.of(item);
          if (owner != null) return owner;
        }
      }
      return null;
    },
    /** Whether the work item a PR is for (rules.ts, workItemOf) is one the owner marked hands-off. */
    itemHandsOff: async (pr) => {
      const ref = workItemOf(pr.body);
      return ref !== null && (await b.issues()).some((i) => handsOff(i) && refsOf(i).includes(ref));
    },
    /**
     * The PRs the pull request functions look at, with their checks, reviews
     * and when they were last pushed: those with `me`'s lock first (a lock left
     * from a tick that died is work to pick back up), then oldest first. With
     * scope `focus`, only those in focus: a builder leaves the rest to the
     * other ticks while it has work in focus, and doesn't read them. With
     * `beyond` (a focus-first role with nothing in focus to take), those
     * outside focus too, but for one whose work item is hands-off: the
     * owner's pause on an item holds the whole job there, its PR included.
     */
    seen: (() => {
      const memo = new Map<string, Promise<SeenPull[]>>();
      return ({ me, scope = 'all' }) => {
        const key = `${me}\n${scope}`;
        if (!memo.has(key)) {
          memo.set(key, (async () => {
            const pulls = await b.pulls();
            const order = [...pulls.filter((p) => providers(p).includes(me)), ...pulls.filter((p) => !providers(p).includes(me))];
            const out: SeenPull[] = [];
            for (const pr of order) {
              const outside = scope !== 'all' && (await b.pullFocus(pr)) == null;
              if (outside && (scope === 'focus' || await b.itemHandsOff(pr))) continue;
              out.push({ pr, ...await b.detail(pr) });
            }
            return out;
          })());
        }
        return memo.get(key)!;
      };
    })(),
  };
  BOARDS.set(view, b);
  return b;
}

// A blocker as `blockers` names it ('#21', 'ABC-9'), as an item's reference.
const blockerRef = (b: string): Ref => (typeof b === 'string' && /^#\d+$/.test(b) ? Number(b.slice(1)) : b);

/**
 * What the owner put first: the open items in the current cycle (the sprint)
 * or labelled `swarm/focus`, and what those need: their children (the parent
 * link) and every open item one of them waits on, down the whole chain of
 * both, so a sprint item is never stuck behind work nobody will start.
 * Naming an item in a description puts nothing in focus.
 * open: the open work items. Returns { of(issue): the number of the focused
 * item that puts it in focus, or null }.
 */
export async function focusOf(gh: Pick<ClientReads, 'openIssues' | 'subIssues' | 'blockers'>, open: WorkItem[]): Promise<Focus> {
  const byRef = new Map(open.flatMap((i) => refsOf(i).map((r) => [r, i] as const)));
  const owner = new Map<Ref, Ref>();
  const queue: WorkItem[] = [];
  const add = (item: WorkItem | undefined, by: Ref | undefined) => {
    if (!item || owner.has(item.number)) return;
    for (const r of refsOf(item)) owner.set(r, by!);
    queue.push(item);
  };
  const focused = await gh.openIssues([FOCUS]);
  for (const f of focused) add(f, f.number);
  while (queue.length) {
    const item = queue.shift()!;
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
export async function startOrder(gh: Pick<ClientReads, 'blocking'>, candidates: WorkItem[], open: WorkItem[]): Promise<WorkItem[]> {
  return (await rankCandidates(gh, candidates, open)).sort(byRank).map((r) => r.issue);
}

/** A candidate as startOrder ranks it. */
export interface Ranked { issue: WorkItem; priority: number; unblocks: number; since: string }

export const byRank = (a: Ranked, b: Ranked) => a.priority - b.priority || b.unblocks - a.unblocks || a.since.localeCompare(b.since);

/** What startOrder orders by: [{ issue, priority: its rank, unblocks: how many open items wait on it, since: how old it counts as }], as given. */
export async function rankCandidates(gh: Pick<ClientReads, 'blocking'>, candidates: WorkItem[], open: WorkItem[]): Promise<Ranked[]> {
  const blocks = blockGraph(open);
  const waiting = async (i: WorkItem) => downstream(blocks, i.number, (await gh.blocking?.(i)) ?? []);
  return Promise.all(candidates.map(async (issue) => {
    const whole = splitFrom(issue, open);
    const unblocks = new Set([...await waiting(issue), ...(whole ? await waiting(whole) : [])]);
    return { issue, priority: priorityRank(issue), unblocks: unblocks.size, since: (whole ?? issue).created_at };
  }));
}

/** The sub-issues of an item that was split, once all are closed and one at least is not Canceled; else null. */
export async function finishedParts(gh: Pick<ClientReads, 'subIssues' | 'findIssue'>, item: Pick<Item, 'number'>): Promise<WorkItem[] | null> {
  // A part the tracker can't find throws here, as it always has.
  const parts = (await Promise.all((await gh.subIssues(item.number, 1)).map((k) => gh.findIssue!(k)))) as WorkItem[];
  return parts.every((p) => p.state !== 'open') && parts.some((p) => p.stage !== 'cancelled') ? parts : null;
}

/**
 * The sub-issues of an item that was split, once each has merged into its
 * project's branch: every one Code Complete or closed, one at least Code
 * Complete (projects.ts). Else null.
 */
export async function codeCompleteParts(gh: Pick<ClientReads, 'subIssues' | 'findIssue'>, item: Pick<Item, 'number'>): Promise<WorkItem[] | null> {
  const parts = (await Promise.all((await gh.subIssues(item.number, 1)).map((k) => gh.findIssue!(k)))) as WorkItem[];
  return parts.every((p) => p.state !== 'open' || p.stage === 'code-complete') && parts.some((p) => p.stage === 'code-complete') ? parts : null;
}

/**
 * Whether an item's parts are done and the sweep has yet to move it on. One
 * with the owner's word on what failed came back from Review: an agent's again.
 */
export const isSweeps = async (gh: ClientReads, item: WorkItem) => item.stage === 'started' && Boolean(await finishedParts(gh, item))
  && !(await returnedFrom(gh, item)).returned?.feedback.length;

/** For the job of a part of an item being built: which item, and what that changes. {} for any other. */
export const partOf = (item: WorkItem | null | undefined, open: WorkItem[]) => {
  const whole = item && splitFrom(item, open);
  return whole ? { partOf: {
    issue: whole.number, title: whole.title, ...url(whole),
    how: `One part of ${whole.number} (agent.ts show ${whole.number} lists the others and their states). Build only this part; its PR says "Closes ${item.number} (part of ${whole.number})". Never close ${whole.number} yourself: the sweep moves it on after its last part.`,
  } } : {};
};

const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
const AGENT_MARKER = /<!-- agent(?:-heartbeat)?: /;

/** This repository's merged pull requests among an item's links, the oldest merge first. A link to one that isn't there is passed over. */
export async function mergedLinks(gh: Pick<ClientReads, 'repo' | 'links' | 'pull'>, item: Pick<Item, 'number'>): Promise<PullRequest[]> {
  const numbers = new Set((await gh.links(item.number))
    .map((l) => PR_URL.exec(l.url ?? '')).filter((m) => m != null && m[1] === gh.repo).map((m) => Number(m![2])));
  const merged: PullRequest[] = [];
  for (const n of numbers) {
    try {
      const pr = await gh.pull(n);
      if (pr?.merged_at) merged.push(pr);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
  return merged.sort((a, b) => a.merged_at!.localeCompare(b.merged_at!));
}

/** Whether an item links a pull request of another repository: what it merged there, this one's client can't say. */
export const linkedElsewhere = async (gh: Pick<ClientReads, 'repo' | 'links'>, item: Pick<Item, 'number'>): Promise<boolean> =>
  (await gh.links(item.number)).map((l) => PR_URL.exec(l.url ?? '')).some((m) => m != null && m[1] !== gh.repo);

/**
 * The project's own PR that took `pr`, merged into its project's branch, to the base branch: of `pulls`, the first of that
 * branch to merge no earlier than `pr` did. Null while none has. The project's PR is squashed, so `pr`'s own merge commit
 * is in no commit of the base branch: this one's is what says a commit has the work.
 */
export const shipOfMerge = (pr: PullRequest, pulls: PullRequest[]): PullRequest | null => pulls
  .filter((p) => mergesProject(p) && p.head.ref === pr.base.ref && p.merged_at && p.merged_at >= pr.merged_at!)
  .sort((a, b) => a.merged_at!.localeCompare(b.merged_at!))[0] ?? null;

/** The merge that put work on the base branch: a commit has the work when it has `sha` in it. */
export interface Landing { pull: number; sha: string | null; at: string }
/**
 * A merged pull request that shipped a work item. `sha`: its merge commit. `landed`: its own merge, or, for one into its
 * project's branch, that of the project's PR (shipOfMerge); null where none is found, so nothing says the work is on the
 * base branch.
 */
export interface Shipped { pull: number; url: string; merged_at: string; sha: string | null; landed: Landing | null }

/**
 * The merged pull requests that shipped a work item, the oldest merge first.
 * They are found among the item's links: the sweep links each PR it follows.
 * The project's own, for one into its branch, is found by that branch: it may
 * not be linked. An item that was split was shipped by the PRs that closed its
 * parts. [] for an item none shipped, or where the client
 * can't say.
 */
export async function shippedBy(gh: Pick<ClientReads, 'repo' | 'links' | 'subIssues' | 'pull' | 'pullsFrom'>, item: Pick<Item, 'number' | 'aliases'>): Promise<Shipped[]> {
  if (!gh.links || !isKey(item.number)) return [];
  const linked = await mergedLinks(gh, item);
  const refs = [...refsOf(item), ...await gh.subIssues(item.number)];
  const closing = linked.filter((pr) => closingIssues(pr.body).some((r) => refs.includes(r)));
  const ships: PullRequest[] = [];
  for (const branch of new Set(closing.filter(intoProject).map((p) => p.base.ref))) ships.push(...await gh.pullsFrom(branch));
  return closing.map((pr) => {
    const on = intoProject(pr) ? shipOfMerge(pr, ships) : pr;
    return { pull: pr.number, url: pr.html_url, merged_at: pr.merged_at!, sha: pr.merge_commit_sha ?? null, landed: on && { pull: on.number, sha: on.merge_commit_sha ?? null, at: on.merged_at! } };
  });
}

/** Where `shipped` reached the base branch, the first to do so first. What a verdict must have walked is the last of them (lastLanding). */
export const landings = (shipped: Shipped[]): Landing[] => shipped.flatMap((s) => s.landed ?? []).sort((a, b) => a.at.localeCompare(b.at));
/** The last merge of an item into its project's branch that no merge of the project is found to have taken to the base branch: nobody can walk it there. */
export const unlanded = (shipped: Shipped[]): Shipped | null => shipped.findLast((s) => !s.landed) ?? null;
/**
 * The merge a commit must have in it to have all of an item's work: `done --as=ui-review`, the job a ui tick is given, and
 * the sweep's restoring of a verdict all go by it. Null with no merge known, or with work still only on a project's branch.
 */
export const lastLanding = (shipped: Shipped[]): Landing | null => (unlanded(shipped) ? null : landings(shipped).at(-1) ?? null);

/**
 * An item's newest ui-review, by the marker its comment ends with: { verdict, at (the commit walked) }, or null. Only in
 * the swarm's own comments: anyone can type a marker.
 */
export async function lastWalk(gh: Pick<ClientReads, 'comments'>, item: Pick<Item, 'number'>): Promise<{ verdict: string; at: string } | null> {
  return [...await gh.comments(item.number)].filter((c) => 'mine' in c && c.mine).sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((c) => uiVerdictIn(c.body)).findLast((v) => v != null) ?? null;
}

/** Whether what a ui-review walked, commit `at`, has the merge `sha` in it. False for a commit the host no longer knows. */
export async function walkHas(gh: Pick<ClientReads, 'contains'>, at: string, sha: string): Promise<boolean> {
  try {
    return await gh.contains!(at, sha);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return false;
    throw e;
  }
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
/** What a job carries for a work item that came back from QA. */
export interface Returned { pulls: Omit<Shipped, 'sha' | 'landed'>[]; feedback: { at: string; text: string }[]; how: string }

export async function returnedFrom(gh: Pick<ClientReads, 'repo' | 'links' | 'subIssues' | 'pull' | 'pullsFrom' | 'comments'>, item: Pick<Item, 'number' | 'aliases'>): Promise<{ returned?: Returned }> {
  const merged = (await shippedBy(gh, item)).map(({ pull, url, merged_at }) => ({ pull, url, merged_at }));
  if (!merged.length) return {};
  const since = merged.at(-1)!.merged_at;
  // An agent's other comments (a release, a question) are not feedback; a ui-review's `fail` is what failed.
  const feedback = (await gh.comments(item.number))
    .filter((c) => c.created_at > since && (!AGENT_MARKER.test(c.body ?? '') || uiVerdictIn(c.body)?.verdict === 'fail'))
    .map((c) => ({ at: c.created_at, text: c.body }));
  const shipped = merged.map((p) => `#${p.pull}`).join(', ');
  const how = feedback.length
    ? `This came back from QA: ${shipped} shipped it, and the feedback says what failed. Fix only that, on a fresh branch from ${BASE_BRANCH}, in a new PR that says "Closes ${item.number}"; don't build again what already shipped.`
    : `This came back from QA after ${shipped} merged, but no comment since says what failed. Don't guess: ask with agent.ts needs-human ${item.number} "<which criterion failed?>".`;
  return { returned: { pulls: merged, feedback, how } };
}
