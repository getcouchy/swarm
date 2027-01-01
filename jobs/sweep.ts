// The check on the multi-provider agent protocol (see PROTOCOL.md and the
// home repository's docs/ci.md, "Agent sweep"). Agents fail silently: a provider runs out of
// quota mid-item, a scheduler gets logged out, a PR waits for a review nobody
// was told about. Each run is a full sweep that
//   - frees what it safely can: a lock two agents hold at once, and a lock
//     (a swarm/agent/<name> label, on a work item or a PR) left on for longer
//     than a tick can last;
//   - moves work items with their pull requests: In Progress, with a link to
//     the PR, while one is open, and Done once one that closes them merges;
//   - rewrites the "Agent desk" work item with everything else that is
//     overdue, and comments there once for each item newly waiting on the
//     owner, so watching that one item is enough.
//
// It ends by pushing what it found as Prometheus metrics (docs/metrics.md)
// when SWARM_PUSHGATEWAY_URL is set.
//
// Needs GITHUB_TOKEN (pull requests and checks read, issues write for PR
// labels, contents read for the lint suppressions file) and GITHUB_REPOSITORY,
// and the work item tracker's credentials (trackers/linear/). DRY_RUN=true logs
// what it would change.
// DESK_COMMENTS=false leaves the comments out.

import { hostFromEnv } from '../lib/hosts/index.ts';
import { config } from '../lib/config.ts';
import { pushRun } from '../lib/metrics.ts';
import { providerFromEnv } from '../lib/trackers/index.ts';
import { joinClient } from '../lib/client.ts';
import { expectsLock, rolesFrom } from '../lib/roles/index.ts';
import { snapshot } from '../lib/snapshot.ts';
import { age, board, budgetSpent, codeCompleteParts, finishedParts, lastLabeled, lastLanding, lastWalk, linkedElsewhere, mergedLinks, shipOfMerge, shippedBy, walkHas } from '../lib/work.ts';
import { keepAutoMerge, toolsKeepAutoMerge } from '../lib/automerge.ts';
import { readVerified, readWaiting, recordMerges, trackVerified, verifiedLine, verifiedMarkers } from '../lib/verified.ts';
import { stallSection, suppressionsMarkers, trackSuppressions } from '../lib/suppressions.ts';
import {
  AGENT_PREFIX, BLOCKED, DESK, HANDS_OFF, HOLD, REVIEW_ONLY, SWARM_PR, NEEDS_HUMAN, agentOf, canonical, claimWinner, closingIssues, handsOff,
  heartbeatId, isReady, isReviewOnly, isReviewable, isSwarmPull, pullState, lockLapsed, hoursSince, labelNames, linkedPulls, blockGraph, downstream,
  linkedTo, needsQA, openParents, partOfIssues, providers, refText, uiVerdict, uiVerdictLabel, uiVerdictLabels, waitsForUiReview, whyNotClaimable, lastVerdict,
} from '../lib/rules.ts';
import type { LabelLike } from '../lib/rules.ts';
import { markOutdated } from '../lib/outdated.ts';
import { isKey } from '../lib/refs.ts';
import { inBranch, intoProject, keepProjects, mergesProject, projectBranch } from '../lib/projects.ts';
import { keepIssuePulls } from '../lib/issues.ts';
import { keepValidation } from '../lib/validation.ts';
import type { Key, Ref } from '../lib/refs.ts';
import type { JoinedClient } from '../lib/client.ts';
import type { Comment, WorkItem } from '../lib/trackers/types.ts';
import type { PullRequest } from '../lib/hosts/types.ts';
import type { DeskLine, Limits, SwarmFunction } from '../lib/functions/types.ts';
import type { Registry } from '../lib/metrics.ts';
import type { Merge, Verified, Waiting } from '../lib/verified.ts';
import type { Suppressions } from '../lib/suppressions.ts';
import { isEntry } from '../lib/entry.ts';

/** A line of the desk, with what the metrics read of it: its key's prefix, the item, who it is with, and when its wait began. */
export interface Overdue extends Pick<DeskLine, 'section' | 'key' | 'line'> { kind: string; number: Ref | null; agent: string | null; since: string | null }
/**
 * What the sweep runs over: a tracker's join, or a code host's alone, whose desk is an issue there and
 * which has no work items to find (`findIssue`, the sign of a tracker, then missing).
 */
export type SweepGh = Omit<JoinedClient, 'findIssue'> & Partial<Pick<JoinedClient, 'findIssue'>>;
/** A lock still on after this run. */
export interface Lock { number: Ref; agent: string; type: 'issue' | 'pull'; since: string | null }
/** What carries swarm/needs-human (a work item: the Needs Human state) and swarm/hold this run. */
export interface Labelled { needsHuman: { number: Ref; type: 'issue' | 'pull'; agent: string }[]; hold: { number: number; agent: string }[] }
/** The totals behind swarm_needs_human_total and swarm_hold_total, and which items carried each label at the last run. */
export interface Counters { needsHuman: Record<string, number>; hold: Record<string, number>; labelled: { needsHuman: Ref[]; hold: Ref[] } }
export type SweepResult = Awaited<ReturnType<typeof sweep>>;

const nameOf = (l: LabelLike) => (typeof l === 'string' ? l : l.name);
/** Take a label off an item as this run read it, so what runs after sees it gone. */
const dropLabel = (item: { labels: LabelLike[] }, name: string) => {
  item.labels = item.labels.filter((l) => canonical(nameOf(l)) !== name);
};

// The labels the swarm puts on pull requests. GitHub refuses a label
// description over 100 characters, and a refused label fails the sweep, so
// the tests hold these to that. Work items' labels are made in the tracker as they
// are first used.
export const LABELS: [string, string, string][] = [
  [`${AGENT_PREFIX}claude`, '5319e7', 'A Claude agent is working on this right now. A lock, not ownership; see PROTOCOL.md.'],
  [`${AGENT_PREFIX}codex`, '5319e7', 'A Codex agent is working on this right now. A lock, not ownership; see PROTOCOL.md.'],
  [`${AGENT_PREFIX}grok`, '5319e7', 'A Grok agent is working on this right now. A lock, not ownership; see PROTOCOL.md.'],
  [NEEDS_HUMAN, 'd93f0b', 'An agent is stuck here and needs a person. Agents skip it until the label comes off.'],
  [HOLD, 'fbca04', 'An agent is holding this PR from auto-merge; its comment says why and what lifts it.'],
  [HANDS_OFF, '000000', 'The owner is handling this. No agent starts, fixes, continues, reviews or merges it.'],
  [SWARM_PR, 'c5def5', 'A pull request the agents opened. It is theirs to review, fix, continue and merge.'],
  [REVIEW_ONLY, 'bfdadc', 'A person\'s pull request the agents review but never fix, continue or merge. See PROTOCOL.md.'],
];

/**
 * Moves labels still under their names from before the `swarm/` namespace
 * (agent/codex, needs-human, merge/hold, focus, agent-desk, needs/ios-sim) to
 * today's. A rename keeps the label on everything that carries it, closed
 * issues included. When today's label already exists, the old one is a
 * straggler an agent added from memory or an old checkout: each open item is
 * moved across. Returns the lines to report.
 */
export async function migrateLabels(gh: Pick<JoinedClient, 'labels' | 'renameLabel' | 'labelled' | 'addLabel' | 'removeLabel'>): Promise<string[]> {
  const names = (await gh.labels()).map((l) => l.name);
  const moved: string[] = [];
  for (const old of names.filter((n) => canonical(n) !== n)) {
    const now = canonical(old);
    if (!names.includes(now)) {
      await gh.renameLabel(old, now);
      names.push(now);
      moved.push(`Label \`${old}\` is now \`${now}\`.`);
      continue;
    }
    for (const item of await gh.labelled(old)) {
      await gh.addLabel(item.number, now);
      await gh.removeLabel(item.number, old);
      moved.push(`${refText(item.number)}: \`${old}\` replaced with \`${now}\`.`);
    }
  }
  return moved;
}

/**
 * A work item that still carries swarm/needs-human, from before the Needs
 * Human state took its place, moves there and loses the label; `issues` are
 * updated in place. The PR label stays: GitHub has no states. A tracker
 * without the state keeps the label, and says so. Returns the lines to report.
 */
export async function moveHandedOff(gh: Pick<JoinedClient, 'setStage' | 'removeLabel'>, issues: WorkItem[]): Promise<string[]> {
  const lines: string[] = [];
  for (const item of issues.filter((i) => labelNames(i).includes(NEEDS_HUMAN))) {
    if (item.stage !== 'needs-human') {
      try {
        item.stage = await gh.setStage(item.number, 'needs-human');
      } catch (e) {
        return [...lines, `${refText(item.number)} and the rest keep \`${NEEDS_HUMAN}\`: ${(e as Error).message}.`];
      }
    }
    await gh.removeLabel(item.number, NEEDS_HUMAN);
    dropLabel(item, NEEDS_HUMAN);
    lines.push(`${refText(item.number)}: \`${NEEDS_HUMAN}\` is now the Needs Human state.`);
  }
  return lines;
}

const STATE = /<!-- agent-desk-state: (.*?) -->/s;
const RECENT = /<!-- swarm-recent: (.*?) -->/s;
// The desk comments only for what waits on the owner; the rest is listed in its body.
// Not `qa`: every merge that needs QA lands there, and the Review state is already its queue.
const ANNOUNCED = new Set(['human', 'quiet', 'hold', 'held', 'unapproved', 'validation']);
const REMEMBER_HOURS = 24;

/**
 * The open Agent desk: the item labelled swarm/desk, else (a label lost when
 * Linear's labels were regrouped) the open work item titled "Agent desk",
 * which gets the label back, so no second desk is made.
 */
export async function findDesk(gh: Pick<SweepGh, 'findIssue' | 'addLabel'>, issues: WorkItem[]): Promise<WorkItem | null> {
  const labelled = issues.find((i) => labelNames(i).includes(DESK));
  if (labelled || !gh.findIssue) return labelled ?? null;
  const titled = issues.find((i) => i.title.trim().toLowerCase() === 'agent desk');
  if (!titled) return null;
  await gh.addLabel(titled.number, DESK);
  titled.labels = [...titled.labels, { name: DESK }];
  return titled;
}


/**
 * limits: { claim (minutes), ready, review, uiReview, fix, hold, heartbeat } in hours.
 * Returns what the desk shows, { fixed: [line], overdue: [{ key, section, line }], desk },
 * and the same facts for the metrics (docs/metrics.md):
 *   overdue[]    also { kind, number, agent, since }: the key's prefix, the item
 *                (null for a quiet agent), who it is with, and when its wait began
 *   pulls        [{ number, state, agent }], every PR the agents work on or review
 *   issues       [{ number, state: 'claimable' | 'locked', agent }], approved issues
 *   locks        [{ number, agent, type: 'issue' | 'pull', since }], still on after this run
 *   heartbeats   [{ agent, at }]
 *   fixedCounts  { lock_lapsed, lock_doubled }
 *   labelled     { needsHuman: [{ number, type, agent }], hold: [{ number, agent }] }
 *   failed       the errors of the steps that failed once the merges were being followed. From there on the run
 *                has changed work items, and what it changed must reach the desk: a step that fails is listed
 *                there and the rest go on. sweepAndSave() fails the run once the desk is saved.
 */
export async function sweep(
  gh: SweepGh,
  { now = Date.now(), limits, functions = rolesFrom().functionsInUse(), keepMerge = toolsKeepAutoMerge() }: { now?: number; limits: Limits; functions?: readonly SwarmFunction[]; keepMerge?: boolean },
) {
  const fixed: string[] = [];
  const overdue: Overdue[] = [];
  const flag = (section: string, key: string, line: string, { number = null, agent = '', since = null }: { number?: Ref | null; agent?: string | null; since?: string | null } = {}) =>
    overdue.push({ section, key, line, kind: key.split(':')[0]!, number, agent, since });
  const typeOf = (item: WorkItem | PullRequest): 'pull' | 'issue' => (('pull_request' in item && item.pull_request) || ('head' in item && item.head) ? 'pull' : 'issue');
  // An issue is whatever isn't a pull request: a code host's own issue too, which has no `stage`.
  const isIssue = (item: WorkItem | PullRequest): item is WorkItem => typeOf(item) === 'issue';
  let locks: Lock[] = [];
  const fixedCounts: Record<string, number> = { lock_lapsed: 0, lock_doubled: 0 };
  const states = new Map<number, string>(); // PR number -> its state, where a loop below worked it out

  const [issues, pulls, inReview] = await Promise.all([gh.openIssues(), gh.openPulls(), gh.inQA?.() ?? ([] as WorkItem[])]);
  // The functions read through a snapshot of these same lists, which the run
  // changes in place as it frees locks and labels PRs: they see what it did.
  const view = snapshot(gh, { openIssues: issues, openPulls: pulls, inQA: inReview });
  // Merged work in Review is closed, so it isn't among `issues`; a ui tick's lock on it is a lock like any other.
  const lockable = [...issues, ...inReview.filter((q) => !issues.some((i) => i.number === q.number))];
  const b = board(view);
  if (gh.findIssue) fixed.push(...await moveHandedOff(gh, issues));
  const linked = linkedPulls(pulls);
  const released = new Set<Ref>(); // freed in this run: their wait starts now

  // Every PR an agent has touched keeps `swarm/pr`, so it stays the swarm's once the lock is off.
  // A review-only PR stays its author's, whoever is on it.
  for (const pr of pulls.filter((p) => providers(p).length && !isReviewOnly(p) && !labelNames(p).includes(SWARM_PR))) {
    await gh.addLabel(pr.number, SWARM_PR);
    if (!labelNames(pr).includes(SWARM_PR)) pr.labels = [...pr.labels, { name: SWARM_PR }];
  }

  // Locks that outlived any tick: the agent crashed, ran dry or forgot. The
  // label comes off, on an issue or a PR, and the work is anyone's again.
  for (const item of [...lockable, ...pulls].filter((i) => providers(i).length) as (WorkItem | PullRequest)[]) {
    const events = await gh.events(item.number);
    for (const holder of providers(item)) {
      // The item's history doesn't always say when: a tracker can fold what happens in an item's first
      // moments into its creation (Linear records no "label added" for a sub-issue an agent creates and
      // claims at once). A lock can't be older than what it is on, so with no event it counts from there.
      const lockedAt = lastLabeled(events, (n) => n === AGENT_PREFIX + holder) ?? item.created_at ?? null;
      if (!lockLapsed({ lockedAt, now, minutes: limits.claim })) {
        locks.push({ number: item.number, agent: holder, type: typeOf(item), since: lockedAt });
        continue;
      }
      fixedCounts.lock_lapsed! += 1;
      await gh.removeLabel(item.number, AGENT_PREFIX + holder);
      fixed.push(`${refText(item.number)}: ${holder}'s lock had been on for over ${limits.claim} minutes; removed.`);
      dropLabel(item, AGENT_PREFIX + holder);
      if (typeOf(item) === 'issue') released.add(item.number);
    }
  }
  // A lock on a closed pull request: it merged under its agent, whose run then died before taking it off.
  for (const pr of (await gh.closedPulls()).filter((p) => providers(p).length)) {
    for (const holder of providers(pr)) {
      await gh.removeLabel(pr.number, AGENT_PREFIX + holder);
      fixed.push(`${refText(pr.number)}: closed with ${holder}'s lock on; removed.`);
    }
  }
  // Doubled locks.
  for (const issue of lockable.filter((i) => providers(i).length)) {
    const held = providers(issue);
    for (const loser of held.filter((p) => p !== claimWinner(issue))) {
      await gh.removeLabel(issue.number, AGENT_PREFIX + loser);
      fixed.push(`${refText(issue.number)}: ${held.join(' and ')} both held it; ${claimWinner(issue)} keeps it.`);
      fixedCounts.lock_doubled! += 1;
      locks = locks.filter((l) => !(l.number === issue.number && l.agent === loser));
    }
    const holder = claimWinner(issue);
    // Expected where a function some role runs takes the item in its stage: a
    // pm tick holds the Backlog work it breaks down by design (roles/index.ts, expectsLock).
    if (!expectsLock(issue, functions)) {
      flag('Claims', `unapproved:${issue.number}`, `${refText(issue.number)} is held by ${holder} but is not ready (it is in ${issue.stage ?? 'no state'}).`, { number: issue.number, agent: holder });
    }
  }

  // `swarm/blocked` on each open work item with an open blocker, for a view to
  // filter on; it comes off once none is left, or the item closes. The sweep
  // alone keeps it: agents still ask for blockers themselves.
  for (const issue of issues) {
    const blocked = (await view.blockers(issue)).length > 0;
    const has = labelNames(issue).includes(BLOCKED);
    if (blocked && !has) await gh.addLabel(issue.number, BLOCKED);
    if (!blocked && has) await gh.removeLabel(issue.number, BLOCKED);
  }
  for (const item of ((await gh.labelledItems?.(BLOCKED)) ?? []).filter((i) => i.state !== 'open')) {
    await gh.removeLabel(item.number, BLOCKED);
  }

  // Auto-merge, once the tools keep it right (merge.keptBy): the sweep turns it
  // on and off itself, by the same rules (automerge.ts). What it changed goes to
  // the log and the metrics, not the desk; what GitHub wouldn't let it change
  // is listed there, as a tick's leaving it was.
  const merges: string[] = [];
  if (keepMerge) {
    Object.assign(fixedCounts, { auto_merge_on: 0, auto_merge_off: 0 });
    for (const pr of pulls.filter((p) => isSwarmPull(p) && (!p.draft || p.auto_merge))) {
      const detail = await b.detail(pr);
      const kept = await keepAutoMerge(gh, pr, { ...detail, gated: await b.gated(pr.base?.ref) });
      if (!kept) continue;
      const author = providers(pr)[0] ?? 'nobody on it';
      const item = { number: pr.number, agent: agentOf(pr) };
      if (kept.did) {
        merges.push(`${refText(pr.number)}: auto-merge ${kept.did}: ${kept.why}.`);
        fixedCounts[`auto_merge_${kept.did}`]! += 1; // each set to 0 above
      } else if (kept.failed === 'off') {
        flag('Pull requests set to merge that should not be', `held:${pr.number}`, `${refText(pr.number)} (${author}) has auto-merge on, but ${kept.why}; the sweep couldn't turn it off: ${kept.error}.`, item);
      } else {
        const since = lastVerdict(pr, detail.reviews)?.at ?? pr.created_at;
        if (hoursSince(since, now) > limits.review) {
          flag('Pull requests not set to merge', `merge:${pr.number}`, `${refText(pr.number)} (${author}) should be set to merge, and the sweep couldn't turn auto-merge on: ${kept.error}.`, { ...item, since });
        }
      }
    }
  }

  // What has waited too long: each function some role runs says for its own
  // work (lib/functions/), in the order the roles name them. The run's own
  // checks (Needs you, Review, heartbeats) follow.
  for (const fn of functions) {
    for (const o of (await fn.overdue?.(view, { now, limits, released })) ?? []) flag(o.section, o.key, o.line, o);
  }
  // A PR held with `swarm/hold` for longer than the limit, whoever keeps its auto-merge.
  for (const pr of pulls.filter((p) => isSwarmPull(p) && !p.draft && labelNames(p).includes(HOLD))) {
    const since = lastLabeled(await gh.events(pr.number), (n) => n === HOLD) ?? pr.created_at;
    if (hoursSince(since, now) <= limits.hold) continue;
    flag('Pull requests held from merging', `hold:${pr.number}`, `${refText(pr.number)} (${providers(pr)[0] ?? 'nobody on it'}) has carried \`${HOLD}\` for ${age(hoursSince(since, now))}.`, { number: pr.number, agent: agentOf(pr), since });
  }

  // The state of every PR the agents review, for the metrics, from the reads
  // the functions made. A review-only PR's checks aren't read.
  for (const pr of pulls.filter((p) => isReviewOnly(p) && !p.draft)) {
    const [read, commit] = await Promise.all([view.reviews(pr.number), view.commit(pr.head.sha)]);
    const reviews = await markOutdated(view, pr, read);
    states.set(pr.number, pullState(pr, { reviews, pushedAt: commit.commit.committer.date, gated: await b.gated(pr.base?.ref) }));
  }
  for (const pr of pulls.filter((p) => isSwarmPull(p) && !p.draft)) {
    states.set(pr.number, pullState(pr, { ...await b.detail(pr), gated: await b.gated(pr.base?.ref) }));
  }
  const focused = await b.focusedAll();
  const ctx = { can: { has: () => true }, linked, parents: openParents(issues) };

  // Anything an agent handed to a person, with the work it holds up: a PR
  // labelled swarm/needs-human, a work item in Needs Human.
  const labelled: Labelled = { needsHuman: [], hold: [] };
  const blocks = blockGraph(issues);
  const handedOff = (i: WorkItem | PullRequest) => (typeOf(i) === 'issue' && gh.findIssue ? 'stage' in i && i.stage === 'needs-human' : labelNames(i).includes(NEEDS_HUMAN));
  for (const item of [...issues, ...pulls].filter(handedOff) as (WorkItem | PullRequest)[]) {
    const since = 'stage' in item && item.stage === 'needs-human' ? item.updated_at ?? item.created_at
      : lastLabeled(await gh.events(item.number), (n) => n === NEEDS_HUMAN) ?? item.created_at;
    const inFocus = (n: Ref) => Boolean(focused.of(issues.find((i) => i.number === n) ?? { number: n }));
    const held = isIssue(item) ? holdsUp(blocks, item, (await gh.blocking?.(item)) ?? [], inFocus) : '';
    flag('Needs you', `human:${item.number}`, `${refText(item.number)} ${item.title}${held}`, { number: item.number, agent: agentOf(item), since });
    labelled.needsHuman.push({ number: item.number, type: typeOf(item), agent: agentOf(item) });
  }
  for (const pr of pulls.filter((p) => labelNames(p).includes(HOLD))) labelled.hold.push({ number: pr.number, agent: agentOf(pr) });

  // Merged work waiting for the owner to walk its acceptance criteria, and technical designs to merge.
  // Not what a function some role runs takes in Review first (a ui-review's walk): that is the owner's
  // once it has a verdict, which its line then carries.
  for (const item of inReview.filter((i) => !expectsLock(i, functions))) {
    const verdict = uiVerdict(item);
    flag('Waiting for your review', `qa:${item.number}`, `${refText(item.number)} ${item.title}${verdict ? ` (ui-review: ${verdict})` : ''}`, { number: item.number, since: item.updated_at });
  }

  // Agents that stopped ticking.
  const desk = await findDesk(gh, issues);
  const heartbeats: { agent: string; at: string }[] = [];
  let stateComment: Comment | null = null;
  if (desk) {
    // The desk is a work item, so its comments are the tracker's.
    for (const c of (await gh.comments(desk.number)) as Comment[]) {
      const id = heartbeatId(c);
      if (id) heartbeats.push({ agent: id, at: c.updated_at });
      if (STATE.test(c.body ?? '')) stateComment = c;
    }
  }
  // An agent can have left more than one heartbeat comment; its newest is when it last ticked, and it gets one line.
  const newest = new Map<string, string>();
  for (const h of heartbeats) if (!newest.has(h.agent) || Date.parse(h.at) > Date.parse(newest.get(h.agent)!)) newest.set(h.agent, h.at);
  for (const [id, at] of newest) {
    if (hoursSince(at, now) > limits.heartbeat) {
      flag('Agents not ticking', `quiet:${id}`, `\`${id}\` last ticked ${age(hoursSince(at, now))} ago. Check its scheduled task, or delete its comment below if it is retired.`, { agent: id, since: at });
    }
  }

  // A ready work item is locked or free to take. Blockers aren't asked about here: that would cost a request per item.
  const issueStates = issues.filter(isReady).flatMap((i): { number: Ref; state: 'locked' | 'claimable'; agent: string }[] => {
    if (providers(i).length) return [{ number: i.number, state: 'locked', agent: claimWinner(i)! }]; // held, so it has a winner
    return whyNotClaimable(i, ctx) ? [] : [{ number: i.number, state: 'claimable', agent: '' }];
  });
  const pullStates = pulls.filter(isReviewable)
    .map((pr) => ({ number: pr.number, state: states.get(pr.number) ?? (pr.draft ? 'draft' : 'waiting'), agent: agentOf(pr) }));
  // The verified commit, where some role's function walks merged work: without one, nothing ever gives a verdict.
  const walked = functions.some((f) => f.holds?.includes('qa'));
  const stored = deskState(desk, stateComment);
  const failed: Error[] = [];
  /** `run`'s answer, or, when it fails, `otherwise`'s: the failure goes on the desk and fails the run at its end. */
  const step = async <T>(name: string, run: () => Promise<T>, otherwise: () => T): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      failed.push(new Error(`${name}: ${why}`, { cause: e }));
      flag('Steps of the sweep that failed', `sweep:${name}`, `${name}: ${why.replace(/\s+/g, ' ').slice(0, 200)}`);
      return otherwise();
    }
  };
  let recorded: Followed = { linked: readLinked(stored, gh.repo), merged: [] }; // what stands if following fails part way
  const { lines: followed, linked: linkedPairs, merged } = await step('following pull requests', () => followPulls(gh, {
    pulls: pulls.filter((p) => !handsOff(p)), stored, now,
    save: (done) => {
      recorded = done;
      return saveFollowed(gh, stateComment, { ...done, merged: walked ? done.merged : [] });
    },
  }), () => ({ lines: [], ...recorded }));
  const caughtUp = !failed.length;
  // Verdicts whose label was lost. Not where following failed: a merge it didn't get to can be newer than the walk.
  const restored = walked && caughtUp ? await step('restoring verdicts', () => restoreVerdicts(gh), () => []) : [];
  // Project branches (projects.ts): made, kept current with the base branch, and merged once their work is in.
  // After followPulls, which moves what merged into a project's branch to Code Complete. Where that failed, a ship it didn't
  // get to can be missing from its items, so none is judged by the ships that are linked to it.
  const moving = await step('finding the pull requests to keep', () => movablePulls(gh, pulls), () => []);
  const projects = await step('project branches', async () => (gh.findIssue ? keepProjects(gh, { issues: await gh.openIssues(), pulls, label: SWARM_PR, moving, moveOn: caughtUp ? (item) => moveShipped(gh, item) : null }) : { lines: [], flags: [] }), () => ({ lines: [], flags: [] }));
  // The agents' PRs' titles and the tops of their bodies, as the settings fill them in now (issues.ts).
  const issuePulls = await step('pull request titles', () => keepIssuePulls(gh, moving), () => []);
  for (const f of projects.flags) flag('Project branches', f.key, f.line);
  // Projects whose work has all shipped: the request for their acceptance checklist, and those ready for the owner's pass.
  const validation = await step('project validation', () => keepValidation(gh, { walked }), () => ({ lines: [], flags: [] }));
  for (const f of validation.flags) flag(f.section, f.key, f.line);
  const { waiting, verified, lines: verifiedLines } = walked && gh.findIssue
    ? await step('the verified commit', () => trackVerified(gh, { stored, merges: merged, now }),
      () => ({ waiting: readWaiting(recordMerges(stored, merged)), verified: readVerified(stored), lines: [] })) // as the last run had it, and this run's merges
    : { waiting: {} as Record<Key, Waiting>, verified: null as Verified | null, lines: [] as string[] };
  // The lint suppressions per rule, and the rules that stall (suppressions.ts).
  const suppressions = await trackSuppressions(gh, { stored, now }); // never throws
  return { fixed, overdue, desk, stateComment, pulls: pullStates, issues: issueStates, locks, heartbeats, fixedCounts, labelled, followed: [...followed, ...restored, ...projects.lines, ...issuePulls, ...validation.lines], linked: linkedPairs, merges, waiting, verified, verifiedLines, suppressions, failed };
}

// Each repository's sweep keeps its own pairs, `<!-- swarm-linked owner/name: […] -->`. Each has a desk of its own too
// (findDesk looks among its repository's items, also where several are in one team), so the name matters only if two
// sweeps are ever pointed at one desk: one list would be replaced by whichever ran last.
// The unkeyed marker is the list from before that, read only while a repository has none of its own.
const LINKED = /<!-- swarm-linked: (.*?) -->/s;
const LINKED_LINE = /^<!-- swarm-linked(?: (\S+))?: .* -->$/;
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const linkedMarker = (repo: string | undefined, linked: string[]) => `<!-- swarm-linked${repo ? ` ${repo}` : ''}: ${JSON.stringify(linked)} -->`;

/**
 * Where the desk keeps what the next run reads back: an issue's body, or, on
 * a work item, whose description a person may edit by hand, the one desk
 * comment that carries the markers.
 */
/**
 * What a work item waiting on a person holds up, for its desk line: the items
 * whose "Blocked by" line or tracker relation names it, those in focus marked,
 * and a count of what waits further down. '' when nothing does.
 */
export function holdsUp(blocks: Map<Ref, Set<Ref>>, item: Pick<WorkItem, 'number'>, blocking: Ref[], inFocus: (n: Ref) => boolean): string {
  const direct = [...new Set([...(blocks.get(item.number) ?? []), ...blocking])];
  if (!direct.length) return '';
  const further = downstream(blocks, item.number, blocking).size - direct.length;
  const named = direct.map((n) => `${refText(n)}${inFocus(n) ? ' (in focus)' : ''}`).join(', ');
  return `. Holds up ${named}${further > 0 ? `, and ${further} more further down` : ''}.`;
}

const deskState = (desk: { body?: string | null } | null | undefined, stateComment: { body?: string | null } | null | undefined) => [desk?.body ?? '', stateComment?.body ?? ''].join('\n');
const isMarker = (line: string) => /^<!-- (agent-desk-state|swarm-[a-z]+)(?: \S+)?: /.test(line);

/**
 * The open PRs whose base the sweep may change to their project's branch (projects.ts, keepProjects), each with the
 * open work items it is for: the ones it closes, else the ones it is part of. Only the agents' own PRs. Not one the
 * owner has or a person's own, and not one an agent is on right now: that waits for a run when nobody holds it.
 */
export async function movablePulls(gh: Pick<SweepGh, 'findIssue'>, pulls: PullRequest[]): Promise<{ pull: PullRequest; items: WorkItem[] }[]> {
  const find = gh.findIssue;
  if (!find) return [];
  return Promise.all(pulls.filter((p) => labelNames(p).includes(SWARM_PR) && !handsOff(p) && !isReviewOnly(p) && !providers(p).length).map(async (pull) => {
    const closes = closingIssues(pull.body);
    const found = await Promise.all((closes.length ? closes : partOfIssues(pull.body)).map((ref) => find(ref)));
    return { pull, items: found.filter((i): i is WorkItem => i?.state === 'open') };
  }));
}

/**
 * The `item<pr` pairs already linked in the tracker, kept in the desk so each link is added once:
 * `repo`'s own, else the unkeyed list from before each repository kept its own.
 */
export function readLinked(body: string | null | undefined, repo?: string): string[] {
  const parse = (re: RegExp) => {
    const found = re.exec(body ?? '');
    if (!found) return null;
    try {
      const list: unknown = JSON.parse(found[1]!);
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return []; // someone edited it by hand
    }
  };
  return (repo ? parse(new RegExp(`<!-- swarm-linked ${escapeRe(repo)}: (.*?) -->`, 's')) : null) ?? parse(LINKED) ?? [];
}

/** The other repositories' `swarm-linked` markers in what the desk holds, and the unkeyed one, to write back as they are. */
export function otherLinked(body: string | null | undefined, repo: string | undefined): string[] {
  if (!repo) return []; // a sweep that doesn't know its repository writes the unkeyed list, as before
  const lines = (body ?? '').split('\n').map((l) => l.trim()).filter((l) => LINKED_LINE.test(l) && LINKED_LINE.exec(l)![1] !== repo);
  return [...new Set(lines)];
}

/**
 * Work items follow their pull requests. A PR that closes an item, or is part
 * of it, moves it from Todo to In Progress and puts a link to itself on it.
 * Backlog is the owner's: an item there only gets the link, so one the owner
 * moves back to Backlog stays there while its PR is open. One that closes it and merged in the last two days moves it
 * to Review when it needs the owner's QA (rules.ts, needsQA), else to Done. Each
 * merge moves its item once (an `item>pr` pair beside the `item<pr` links), so
 * an item the owner sends back to Todo stays there. A merge also takes a
 * ui-review's verdict label off its item, whoever moved the item to Review: the
 * verdict was on what the base branch held before, so the item is walked again.
 * A PR into a project's branch moves the items it closes to Code Complete
 * instead, and the project's own PR, its branch into the base branch, moves
 * them on to Review or Done when it merges (projects.ts). A PR into the branch
 * whose project's PR has merged since is on the base branch with it, so it
 * never moves an item back to Code Complete, whichever of the two this run
 * looks at first and whatever the desk remembers. A PR may name an item by
 * its key or by the GitHub issue it was copied from. An item split into
 * sub-issues follows those instead (finishSplit). Returns the lines to log,
 * the pairs recorded so far, and `merged`: the merges it followed into Review
 * this run, [{ key, pull, sha, at }], for the verified commit (verified.ts).
 *
 * A run can stop anywhere: a request fails, or the job is killed. So a pair is recorded only after everything
 * it stands for is done, and `save` is given what is recorded before the rest of the run, also when this throws
 * part way. What isn't recorded is done again by the next run, which finds nothing left to do for the steps that
 * went through: a verdict comes off before its item moves on to where a retry wouldn't look, and one given on a
 * commit that has the merge stays (verdictSince), whether or not the desk remembers the merge.
 */
export async function followPulls(
  gh: SweepGh,
  { pulls, stored = '', now = Date.now(), save }: { pulls: PullRequest[]; stored?: string; now?: number; save?: (done: Followed) => Promise<void> },
): Promise<{ lines: string[]; linked: string[]; merged: Merge[] }> {
  if (!gh.findIssue) return { lines: [], linked: [], merged: [] };
  const find = gh.findIssue;
  const seen = new Set(readLinked(stored, gh.repo));
  const lines: string[] = [];
  const merged: Merge[] = [];
  const known = seen.size;
  const done = (): Followed => ({ linked: [...seen].slice(-1000), merged });
  // Only a merged PR goes into Review.
  const intoReview = (item: WorkItem, pr: PullRequest) => merged.push({ key: item.number, pull: pr.number, sha: pr.merge_commit_sha ?? null, at: pr.merged_at! });
  const link = async (item: WorkItem, pr: PullRequest) => {
    const pair = `${item.number}<${pr.number}`;
    if (seen.has(pair)) return;
    await gh.addLink(item.number, pr.html_url, `PR #${pr.number}: ${pr.title}`);
    seen.add(pair);
  };
  const linked = linkedPulls(pulls);
  try {
    for (const pr of pulls) {
      for (const ref of new Set([...closingIssues(pr.body), ...partOfIssues(pr.body)])) {
        const item = await find(ref);
        if (!item || item.state !== 'open') continue;
        if (item.stage === 'unstarted') {
          await gh.setStage(item.number, 'started');
          lines.push(`${item.number} is In Progress: PR #${pr.number} is open for it.`);
        }
        await link(item, pr);
      }
    }
    const closed = await gh.closedPulls();
    const view = snapshot(gh); // for reading what shipped an item: each PR once
    // The project's own PR that merged `pr`, a PR into its branch, into the base branch: among the closed PRs and what is
    // linked to the item, else, for one no longer there, by the branch.
    const shippedWith = async (item: WorkItem, pr: PullRequest) => shipOfMerge(pr, [...closed, ...await mergedLinks(gh, item)]) ?? shipOfMerge(pr, await view.pullsFrom(pr.base.ref));
    /**
     * What `ship` does for an item it merged that wasn't Code Complete then: once, and not to one it moved before or that is
     * being built again. False where an agent holds the item: a later run looks again, once it is let go.
     */
    const shippedAlready = async (item: WorkItem, ship: PullRequest): Promise<boolean> => {
      const moved = `${item.number}>${ship.number}`;
      // The link outlasts the desk's record, and is put on as the item moves: whoever moved the item since meant it.
      if (seen.has(moved) || seen.has(`${item.number}<${ship.number}`) || (await gh.links(item.number)).some((l) => l.url === ship.html_url)) return true;
      if (!['unstarted', 'started', 'qa', 'completed'].includes(item.stage)) return true;
      if (providers(item).length) return false;
      if (linkedTo(linked, item).length) return true;
      // Walked with this ship in it and failed, as by the ui-review that held it when the ship was first seen: its fix is still to come.
      if (uiVerdictLabels(item).includes(uiVerdictLabel('fail')) && (await verdictSince(gh, item, ship)) === 'fail') {
        await link(item, ship);
        seen.add(moved);
        return true;
      }
      const to = item.stage === 'qa' || needsQA(item, await gh.openIssues()) ? 'qa' : 'completed';
      if (to === 'qa') lines.push(...await unwalk(gh, item, `PR #${ship.number} merged`, ship));
      let stage = item.stage;
      if (stage !== to) {
        stage = await gh.setStage(item.number, to);
        lines.push(`${item.number} is ${stage === 'qa' ? 'in Review' : 'Done'}: PR #${ship.number} merged its project into ${ship.base.ref}.`);
      }
      if (stage === 'qa') intoReview(item, ship);
      await link(item, ship); // after the move: a link says the move was made
      seen.add(moved);
      return true;
    };
    // Where the tracker has no Code Complete state there is nowhere to move such an item: keepProjects says so on the desk.
    const canComplete = async () => (await gh.hasStage?.('code-complete')) ?? true;
    for (const pr of closed) {
      if (!pr.merged_at || hoursSince(pr.merged_at, now) > 48) continue;
      // A project's own PR merged its branch: what had merged into the branch by then moves on now. Once (a
      // `branch>pr` entry in `seen`), and not what merged into the branch after it did: that is not on the base
      // branch, and merges with the project's next PR. A split item waits with a part of it that does.
      if (mergesProject(pr)) {
        const followed = `${pr.head.ref}>${pr.number}`;
        if (seen.has(followed)) continue;
        const open = await gh.openIssues();
        const late = new Set<Ref>();
        for (const after of closed.filter((p) => p.merged_at && p.merged_at > pr.merged_at! && p.base.ref === pr.head.ref)) {
          for (const ref of closingIssues(after.body)) {
            const item = await find(ref);
            if (item) late.add(item.number);
          }
        }
        const isLate = (i: WorkItem) => late.has(i.number) || open.some((p) => p.parent === i.id && late.has(p.number));
        for (const item of open.filter((i) => i.stage === 'code-complete' && inBranch(i, pr.head.ref) && !isLate(i))) {
          const moved = `${item.number}>${pr.number}`;
          if (seen.has(moved)) continue;
          const to = needsQA(item, open) ? 'qa' : 'completed';
          if (to === 'qa') lines.push(...await unwalk(gh, item, `PR #${pr.number} merged`, pr));
          await link(item, pr); // before the move too: a retry looks only at what is still Code Complete
          const stage = await gh.setStage(item.number, to);
          lines.push(`${item.number} is ${stage === 'qa' ? 'in Review' : 'Done'}: PR #${pr.number} merged its project into ${pr.base.ref}.`);
          if (stage === 'qa') intoReview(item, pr);
          seen.add(moved);
        }
        // One in Review already, moved there from Code Complete by a person or the tracker's own link before this run saw the
        // merge: as for a PR of its own, below. Only where this is the merge that shipped its last work.
        for (const item of ((await gh.inQA?.()) ?? []).filter((i) => inBranch(i, pr.head.ref) && !seen.has(`${i.number}>${pr.number}`))) {
          if (lastLanding(await shippedBy(view, item))?.pull !== pr.number) continue;
          intoReview(item, pr);
          lines.push(...await unwalk(gh, item, `PR #${pr.number} merged`, pr));
          await link(item, pr);
          seen.add(`${item.number}>${pr.number}`);
        }
        seen.add(followed);
        continue;
      }
      for (const ref of closingIssues(pr.body)) {
        // The list leaves out finished work: one the tracker's own GitHub link moved to Done on a merge into a
        // project's branch is read by its key, to come back to Code Complete.
        const item = await find(ref) ?? (intoProject(pr) && isKey(ref) ? await gh.issue(ref) : null);
        if (!item) continue;
        const moved = `${item.number}>${pr.number}`;
        if (seen.has(moved)) continue;
        // Merged into its project's branch: done there, but not yet on the base branch, so Code Complete rather than
        // Review. One the tracker's own GitHub link closed on the merge comes back to it, once.
        if (intoProject(pr)) {
          if (item.stage === 'cancelled') continue;
          const ship = item.stage === 'code-complete' ? null : await shippedWith(item, pr);
          if (ship) {
            if (!(await shippedAlready(item, ship))) continue;
          } else if (item.stage !== 'code-complete') {
            if (!(await canComplete())) continue; // followed once the tracker has the state
            await gh.setStage(item.number, 'code-complete');
            lines.push(`${item.number} is Code Complete: PR #${pr.number} merged into ${pr.base.ref}.`);
          }
          await link(item, pr);
          seen.add(moved);
          continue;
        }
        if (item.state !== 'open') {
          // In Review already: the tracker's own link to GitHub, or a person, moved it before this run saw the merge.
          if (item.stage !== 'qa') continue;
          intoReview(item, pr);
          lines.push(...await unwalk(gh, item, `PR #${pr.number} merged`, pr));
          await link(item, pr);
          seen.add(moved);
          continue;
        }
        const to = needsQA(item, await gh.openIssues()) ? 'qa' : 'completed';
        if (to === 'qa') {
          // Walked with this merge in it and failed: a run that lost its record moved it to Review, and the walk sent it back.
          if (uiVerdictLabels(item).includes(uiVerdictLabel('fail')) && (await verdictSince(gh, item, pr)) === 'fail') {
            await link(item, pr);
            seen.add(moved);
            continue;
          }
          lines.push(...await unwalk(gh, item, `PR #${pr.number} merged`, pr));
        }
        const stage = await gh.setStage(item.number, to);
        lines.push(`${item.number} is ${stage === 'qa' ? 'in Review' : 'Done'}: PR #${pr.number} merged.`);
        if (stage === 'qa') intoReview(item, pr);
        await link(item, pr);
        seen.add(moved);
      }
    }
    lines.push(...await finishSplit(gh, { pulls, seen }));
  } finally {
    // Before the steps that follow, any of which can end the run. Its own failure must not hide this one's.
    if (save && (seen.size > known || merged.length)) await save(done());
  }
  return { lines, ...done() };
}

/** What followPulls has recorded: the pairs, and the merges that put an item in Review. */
export interface Followed { linked: string[]; merged: Merge[] }

/**
 * Write what followPulls recorded into the desk's state comment at once, the rest of its markers as they are: the
 * steps after it, and writeDesk itself, can fail, and the next run must not follow the same merges as new. A write
 * that is refused is logged and the run goes on; verdictSince covers that case. Without a state comment (the desk's
 * first run, or a desk that is a code host's issue) there is nothing to update.
 */
export async function saveFollowed(gh: Pick<SweepGh, 'editComment' | 'repo'>, stateComment: { id: string | number; body?: string | null } | null, { linked, merged }: Followed): Promise<void> {
  if (!stateComment?.body) return;
  const own = linkedMarker(gh.repo, linked);
  const kept = stateComment.body.split('\n').filter((l) => !(LINKED_LINE.test(l.trim()) && LINKED_LINE.exec(l.trim())![1] === (gh.repo || undefined)));
  const body = recordMerges([...kept, own].join('\n'), merged);
  try {
    await gh.editComment(stateComment.id, body);
  } catch (e) {
    console.error(`could not save the merges followed on the desk (${body.length} characters): ${(e as Error).message}`);
  }
}

/**
 * The project's own PR that shipped what an item last merged into the project's branch, among the PRs linked to it: the sweep
 * puts that link on as the PR's merge moves the item on, so it shows, whatever the desk remembers, that the item shipped.
 * Null where none has merged since: an older ship didn't have that code. With no merge into the branch linked, the newest.
 */
async function shipOf(gh: Pick<SweepGh, 'links' | 'pull' | 'repo'>, item: WorkItem): Promise<PullRequest | null> {
  const merged = await mergedLinks(gh, item);
  const last = merged.findLast((p) => intoProject(p) && inBranch(item, p.base.ref));
  return last ? shipOfMerge(last, merged) : merged.findLast((p) => mergesProject(p) && inBranch(item, p.head.ref)) ?? null;
}

/**
 * Move on a Code Complete item whose project's branch has nothing to ship (projects.ts, keepProjects), as the merge of the
 * project's PR that shipped it did: Linear's own GitHub link, or a person, put it back since. To Review where it needs the
 * owner's QA, so it is walked if it has no verdict on that merge; else to Done. Null, and nothing is moved, where no such PR
 * is linked to it, where work of the item merged into the branch after the last that is, or where its walk with that merge in
 * it failed: then its fix is still to come.
 */
export async function moveShipped(gh: SweepGh, item: WorkItem): Promise<string[] | null> {
  const ship = await shipOf(gh, item);
  if (!ship) return null;
  const to = needsQA(item, await gh.openIssues()) ? 'qa' : 'completed';
  if (uiVerdictLabels(item).includes(uiVerdictLabel('fail')) && (await verdictSince(gh, item, ship)) === 'fail') return null;
  const lines = to === 'qa' ? await unwalk(gh, item, `PR #${ship.number} merged`, ship) : [];
  const stage = await gh.setStage(item.number, to);
  return [...lines, `${item.number} is ${stage === 'qa' ? 'in Review' : 'Done'}: PR #${ship.number} had merged it into ${ship.base.ref}, and its project's branch has nothing to ship.`];
}

/**
 * The verdict of an item's newest ui-review (lastWalk) where the commit it walked has `pr`'s merge into the base branch in
 * it, or null: none, one on an older commit, or no way to tell (a commit GitHub no longer knows).
 */
async function verdictSince(gh: Pick<SweepGh, 'comments' | 'contains'>, item: WorkItem, pr: PullRequest): Promise<string | null> {
  if (!pr.merge_commit_sha) return null;
  const walk = await lastWalk(gh, item);
  return walk && (await walkHas(gh, walk.at, pr.merge_commit_sha)) ? walk.verdict : null;
}

/**
 * Put back the verdict's label on work in Review that lost it, where the item's newest ui-review walked all of its work
 * (lastLanding, as `done` asks of a verdict): it needs no second walk. Left to be walked again:
 *   - one a person took a verdict's label off, ever, whatever was walked since: that asks for a walk. The times aren't
 *     compared, since the tracker folds an account's changes over some minutes into one entry, which can carry a time from
 *     before the walk it answers. Getting it wrong the other way costs one more walk;
 *   - one that links another repository's pull request: that repository's sweep takes the label off for a merge there, which
 *     this one can't see;
 *   - one whose newest walk failed: somebody put it back in Review since;
 *   - one that was split: what its parts merged isn't all linked to it;
 *   - one an agent holds, or that carries another verdict.
 * An item that can't be read, or written, is said so and left for the next run. A request budget that is spent ends the
 * step instead. Returns the lines to log.
 */
export async function restoreVerdicts(gh: SweepGh): Promise<string[]> {
  const lines: string[] = [];
  const view = snapshot(gh); // each PR read once
  for (const item of ((await gh.inQA?.()) ?? []).filter((i) => waitsForUiReview(i) && !uiVerdictLabels(i).length && !providers(i).length)) {
    try {
      const walk = await lastWalk(gh, item);
      if (!walk || walk.verdict === 'fail' || (await gh.subIssues(item.number)).length || (await linkedElsewhere(view, item))) continue;
      const last = lastLanding(await shippedBy(view, item));
      if (!last?.sha || !(await walkHas(gh, walk.at, last.sha))) continue;
      const byHand = (await gh.events(item.number)).some((e) => e.event === 'unlabeled' && uiVerdictLabels({ labels: e.label ? [e.label] : [] }).length && !('mine' in e && e.mine));
      if (byHand) continue;
      const label = uiVerdictLabel(walk.verdict);
      await gh.addLabel(item.number, label);
      lines.push(`${item.number}: \`${label}\` put back: its ui-review walked ${walk.at.slice(0, 7)}, which has its last merge (#${last.pull}).`);
    } catch (e) {
      if (budgetSpent(e)) throw e; // everyone's: each item after it would wait for the budget again
      lines.push(`${item.number}: couldn't tell whether its last ui-review still stands: ${(e as Error).message}`);
    }
  }
  return lines;
}

/**
 * Take a ui-review's verdict label off a work item whose code has changed
 * since (`why`), so the label describes what is on the base branch and the
 * item waits for a walk again. A verdict given with the merge of `pr` in what
 * was walked stays: this run sees the merge as new only because an earlier one
 * could not record it. `item` is updated in place. Returns the lines to log.
 */
async function unwalk(gh: Pick<SweepGh, 'removeLabel' | 'comments' | 'contains'>, item: WorkItem, why: string, pr?: PullRequest): Promise<string[]> {
  const lines: string[] = [];
  const labels = uiVerdictLabels(item);
  const stands = labels.length && pr ? await verdictSince(gh, item, pr) : null;
  if (stands && labels.includes(uiVerdictLabel(stands))) return lines;
  for (const name of labels) {
    await gh.removeLabel(item.number, name);
    dropLabel(item, name);
    lines.push(`${item.number}: \`${name}\` taken off: ${why} since that verdict.`);
  }
  return lines;
}

/**
 * An item In Progress whose sub-issues are all closed, one of them at least
 * not Canceled, goes to Review or Done like one whose PR merged, unless an
 * agent or an open PR is still on it. Once for the same sub-issues (an
 * `item>part+part` entry in `seen`), so one the owner sends back stays until
 * it has new ones. It doesn't matter who closed the last: Linear's own GitHub
 * integration usually does, before the sweep sees the merge. One in a project
 * whose parts have all merged into the project's branch (Code Complete, or
 * closed) goes to Code Complete itself, and on with them when the project merges.
 */
async function finishSplit(gh: SweepGh, { pulls, seen }: { pulls: PullRequest[]; seen: Set<string> }): Promise<string[]> {
  const lines: string[] = [];
  const linked = linkedPulls(pulls);
  const open = await gh.openIssues();
  for (const item of open.filter((i) => i.stage === 'started' && !handsOff(i) && !providers(i).length && !linkedTo(linked, i).length)) {
    const onItsBranch = projectBranch(item) ? await codeCompleteParts(gh, item) : null;
    if (onItsBranch) {
      await gh.setStage(item.number, 'code-complete');
      lines.push(`${item.number} is Code Complete: its sub-issues merged into its project's branch.`);
      continue;
    }
    const parts = await finishedParts(gh, item);
    if (!parts) continue;
    const done = `${item.number}>${parts.map((p) => p.number).sort().join('+')}`;
    if (!seen.has(done)) {
      const to = needsQA(item, open) ? 'qa' : 'completed';
      if (to === 'qa') lines.push(...await unwalk(gh, item, 'its sub-issues are done')); // first: once in Review it isn't looked at here again
      const stage = await gh.setStage(item.number, to);
      lines.push(`${item.number} is ${stage === 'qa' ? 'in Review' : 'Done'}: its sub-issues are done.`);
    }
    seen.delete(done); // to the end: `linked` keeps the newest entries
    seen.add(done);
  }
  return lines;
}

const COUNTERS = /<!-- swarm-counters: (.*?) -->/s;

/**
 * The totals behind swarm_needs_human_total and swarm_hold_total, and which
 * items carried each label at the last run. A run lasts seconds, so they are
 * kept in the desk's body from one run to the next. `fresh` says there was
 * nothing to read: no marker yet, or one somebody broke by hand (JSON that
 * doesn't parse, totals that aren't whole numbers, or items that are neither a
 * PR's number nor a work item's key).
 */
export function readCounters(body: string | null | undefined): Counters & { fresh: boolean } {
  const totals = (t: unknown) => t && typeof t === 'object' && !Array.isArray(t) && Object.values(t).every((v) => Number.isSafeInteger(v) && v >= 0);
  // A PR goes in under its number, a work item under its key (`ABC-12`).
  const refs = (list: unknown) => Array.isArray(list) && list.every((r) => Number.isSafeInteger(r) || isKey(r));
  try {
    const c = JSON.parse(COUNTERS.exec(body ?? '')![1]!);
    if (!totals(c.needsHuman) || !totals(c.hold) || !refs(c.labelled.needsHuman) || !refs(c.labelled.hold)) throw new Error('not the shape countLabelled writes');
    return {
      needsHuman: { ...c.needsHuman }, hold: { ...c.hold },
      labelled: { needsHuman: [...c.labelled.needsHuman], hold: [...c.labelled.hold] }, fresh: false,
    };
  } catch {
    return { needsHuman: {}, hold: {}, labelled: { needsHuman: [], hold: [] }, fresh: true };
  }
}

/**
 * The counters after this run. An item that carries the label now and didn't
 * at the last run adds one, under `<type>|<agent>` for needs-human and the
 * agent for hold; one that lost the label and got it back counts again. A
 * fresh start only records who carries the labels: counting them would read
 * as that many handoffs in one run.
 */
// PR numbers in order, then work item keys in order: the order the desk keeps them in.
const byRef = (a: Ref, b: Ref) => (typeof a === typeof b ? (typeof a === 'number' ? a - (b as number) : String(a).localeCompare(String(b))) : typeof a === 'number' ? -1 : 1);

export function countLabelled(prev: Counters & { fresh?: boolean }, labelled: Labelled): Counters {
  const next: Counters = { needsHuman: { ...prev.needsHuman }, hold: { ...prev.hold }, labelled: { needsHuman: [], hold: [] } };
  const count = <K extends keyof Labelled>(label: K, keyOf: (i: Labelled[K][number]) => string) => {
    for (const item of labelled[label]) {
      if (prev.fresh || prev.labelled[label].includes(item.number)) continue;
      const totals: Record<string, number> = next[label];
      totals[keyOf(item)] = (totals[keyOf(item)] ?? 0) + 1;
    }
    next.labelled[label] = labelled[label].map((i) => i.number).sort(byRef);
  };
  count('needsHuman', (i) => `${i.type}|${i.agent}`);
  count('hold', (i) => i.agent);
  return next;
}

export function deskBody(
  overdue: Pick<Overdue, 'section' | 'key' | 'line'>[],
  now: number,
  counters?: Counters,
  { comments = true, linked = [], repo, otherLinked = [], recent = {}, waiting = null, verified = null, suppressions = null }: {
    comments?: boolean; linked?: string[]; repo?: string; otherLinked?: string[]; recent?: Record<string, string>; waiting?: Record<Key, Waiting> | null; verified?: Verified | null;
    suppressions?: Pick<Suppressions, 'stalls' | 'record'> | null;
  } = {},
): string {
  const sections = [...new Set(overdue.map((o) => o.section))];
  return [
    'What the agents (Claude, Codex, Grok…) are behind on, rewritten by every run of the Agent sweep (see `PROTOCOL.md` in ' + (config.toolsRepo ?? 'the swarm\'s tools') + '). ' +
      (comments ? 'A comment is added once for each item newly waiting on you (it needs you, holds a merge, or an agent stopped ticking), so subscribing to this work item is enough. ' : '') +
      'The comments that say "last ticked" are the agents\' heartbeats; they edit their own.',
    '',
    ...(overdue.length
      ? sections.flatMap((s) => [`### ${s}`, '', ...overdue.filter((o) => o.section === s).map((o) => `- ${o.line}`), ''])
      : ['Nothing is overdue.', '']),
    ...stallSection(suppressions?.stalls),
    ...(verified ? [verifiedLine(verified), ''] : []),
    `As of ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    '',
    `<!-- agent-desk-state: ${JSON.stringify(overdue.map((o) => o.key).sort())} -->`,
    ...(counters ? [`<!-- swarm-counters: ${JSON.stringify(counters)} -->`] : []),
    ...(linked.length ? [linkedMarker(repo, linked)] : []),
    ...otherLinked,
    ...(Object.keys(recent).length ? [`<!-- swarm-recent: ${JSON.stringify(recent)} -->`] : []),
    ...verifiedMarkers({ waiting, verified }),
    ...suppressionsMarkers(suppressions?.record),
  ].join('\n');
}

/**
 * Rewrites the desk (or opens it) and, unless `comments` is false, comments
 * once with what is newly overdue and what the sweep fixed. Returns the
 * counters it wrote into the body.
 */
export async function writeDesk(
  gh: SweepGh,
  { desk, stateComment = null, overdue, fixed, labelled = { needsHuman: [], hold: [] }, linked = [], waiting = null, verified = null, suppressions = null, now = Date.now(), comments = true }: {
    desk: WorkItem | null; stateComment?: { id: string | number; body?: string | null } | null; overdue: Pick<Overdue, 'section' | 'key' | 'line'>[];
    fixed: string[]; labelled?: Labelled; linked?: string[];
    waiting?: Record<Key, Waiting> | null; verified?: Verified | null; suppressions?: Pick<Suppressions, 'stalls' | 'record'> | null; now?: number; comments?: boolean;
  },
): Promise<Counters> {
  const stored = deskState(desk, stateComment);
  const counters = countLabelled(readCounters(stored), labelled);
  const read = (re: RegExp, empty: string) => {
    try {
      return JSON.parse(re.exec(stored)?.[1] ?? empty);
    } catch {
      return JSON.parse(empty); // someone edited it by hand; treat everything as new
    }
  };
  const seen: string[] = read(STATE, '[]');
  // When each item was last overdue, kept a day: one that drops off for a run or two isn't announced again.
  const recent = Object.fromEntries(Object.entries<string>(read(RECENT, '{}')).filter(([, at]) => hoursSince(at, now) < REMEMBER_HOURS));
  const fresh = overdue.filter((o) => ANNOUNCED.has(o.key.split(':')[0]!) && !seen.includes(o.key) && !(o.key in recent));
  for (const o of overdue) recent[o.key] = new Date(now).toISOString();
  const body = deskBody(overdue, now, counters, { comments, linked, repo: gh.repo, otherLinked: otherLinked(stored, gh.repo), recent, waiting, verified, suppressions });
  // On a work item the markers go in a comment of their own; a GitHub issue keeps them in its body.
  const workItem = Boolean(gh.findIssue);
  const lines = body.split('\n');
  const shown = workItem ? lines.filter((l) => !isMarker(l)).join('\n').trimEnd() : body;
  const state = ['The Agent sweep reads this back on its next run; don\'t edit it.', '', ...lines.filter(isMarker)].join('\n');
  // The description is for people and the state is what the next run goes by, so one that is refused doesn't cost
  // the other. The run still fails, and says which.
  const refused: Error[] = [];
  let recorded: boolean;
  const attempt = async (what: string, size: number, write: () => Promise<unknown>) => {
    try {
      await write();
    } catch (e) {
      refused.push(new Error(`the desk's ${what} (${size} characters) could not be written: ${(e as Error).message}`, { cause: e }));
    }
  };
  if (desk) {
    const { number } = desk;
    await attempt(workItem ? 'description' : 'body', shown.length, () => gh.editIssue(number, { body: shown }));
  } else {
    desk = await gh.createIssue('Agent desk', shown, [DESK]);
    if (!desk) return counters; // dry run
  }
  if (workItem) {
    const { number } = desk;
    const before = refused.length;
    await attempt('state', state.length, () => (stateComment ? gh.editComment(stateComment.id, state) : gh.comment(number, state)));
    recorded = refused.length === before;
  } else {
    recorded = !refused.length;
  }
  // What isn't recorded would be announced again by every run, so it waits for one that records it.
  if (recorded && comments && (fresh.length || fixed.length)) {
    await gh.comment(desk.number, [
      ...(fresh.length ? ['Newly overdue:', '', ...fresh.map((o) => `- ${o.line}`), ''] : []),
      ...(fixed.length ? ['Fixed by the sweep:', '', ...fixed.map((f) => `- ${f}`)] : []),
    ].join('\n').trim());
  }
  if (refused.length) throw new Error(refused.map((e) => e.message).join('; '), { cause: refused[0] });
  return counters;
}

/**
 * Fills a metrics.ts registry from one run: `result` from sweep(), `counters`
 * from writeDesk(), `migrated` the number of labels migrateLabels() moved.
 * Limits go out in seconds whatever unit they came in.
 */
export function sweepMetrics(
  reg: Registry,
  { result, counters, migrated = 0, limits, now = Date.now(), startedAt = now, rateLimit = null }: {
    result: SweepResult; counters: Pick<Counters, 'needsHuman' | 'hold'>; migrated?: number; limits: Limits; now?: number; startedAt?: number; rateLimit?: number | null;
  },
): void {
  const seconds = (since: string | null | undefined) => (since ? (now - Date.parse(since)) / 1000 : 0);
  const n = (number: Ref | null | undefined) => (number == null ? '' : String(number));
  // An agent can have left more than one heartbeat comment; its newest is when it last ticked.
  const ticked = new Map<string, number>();
  for (const h of result.heartbeats) ticked.set(h.agent, Math.max(ticked.get(h.agent) ?? 0, Date.parse(h.at) / 1000));
  for (const [agent, at] of ticked) reg.set('swarm_agent_last_tick_timestamp_seconds', { agent }, at);
  for (const p of result.pulls) reg.set('swarm_pulls', { number: n(p.number), state: p.state, agent: p.agent }, 1);
  for (const i of result.issues) reg.set('swarm_issues', { number: n(i.number), state: i.state, agent: i.agent }, 1);
  for (const l of result.locks) reg.set('swarm_lock_age_seconds', { number: n(l.number), agent: l.agent, type: l.type }, seconds(l.since));
  for (const o of result.overdue) reg.set('swarm_overdue_age_seconds', { number: n(o.number), kind: o.kind, agent: o.agent }, seconds(o.since));
  for (const [limit, value] of Object.entries(limits)) reg.set('swarm_limit_seconds', { limit }, value * (limit === 'claim' ? 60 : 3600));
  for (const [action, count] of Object.entries({ ...result.fixedCounts, label_migrated: migrated })) reg.set('swarm_sweep_fixed', { action }, count);
  // Where some role walks merged work: how far the verified commit is behind, and what holds it.
  if (result.verified) {
    reg.set('swarm_verified_behind', {}, result.verified.behind);
    for (const why of ['not walked', 'failed', 'fix not walked'] as const) reg.set('swarm_verified_held_by', { why }, result.verified.counts?.[why] ?? 0);
  }
  // Each rule's lint suppressions; nothing where the repository has no file, or it couldn't be read.
  for (const [rule, total] of Object.entries(result.suppressions?.totals ?? {})) reg.set('swarm_eslint_suppressions', { rule }, total);
  // increase() reads nothing from a series that first appears at 1, so each
  // agent this run saw (and '', an item with nobody on it) has its counters
  // out at 0 before anything is counted under it. Only an agent first seen in
  // the very run that counts it loses that one.
  const agents = new Set(['', ...[...result.pulls, ...result.issues, ...result.locks].map((i) => i.agent)]);
  const needsHuman = { ...Object.fromEntries([...agents].flatMap((a) => [[`issue|${a}`, 0], [`pull|${a}`, 0]])), ...counters.needsHuman };
  for (const [key, total] of Object.entries(needsHuman)) {
    const [type, ...agent] = key.split('|');
    reg.set('swarm_needs_human_total', { type, agent: agent.join('|') }, total);
  }
  const hold = { ...Object.fromEntries([...agents].map((a) => [a, 0])), ...counters.hold };
  for (const [agent, total] of Object.entries(hold)) reg.set('swarm_hold_total', { agent }, total);
  reg.set('swarm_job_last_success_timestamp_seconds', {}, now / 1000);
  reg.set('swarm_job_duration_seconds', {}, (now - startedAt) / 1000);
  if (rateLimit !== null) reg.set('swarm_github_rate_limit_remaining', {}, rateLimit);
}

/**
 * One run: the sweep, then the desk, whatever failed on the way. Then it throws if a step or the desk did, so the job
 * exits non-zero, with every error logged; no metrics go out, and the job's last success goes stale as for any failed run.
 */
export async function sweepAndSave(gh: SweepGh, { comments = true, log = console.log, logError = console.error, ...opts }: Parameters<typeof sweep>[1] & { comments?: boolean; log?: (line: string) => void; logError?: (what: unknown) => void }) {
  const result = await sweep(gh, opts);
  for (const f of result.fixed) log(`fixed: ${f}`);
  for (const m of result.merges) log(`auto-merge: ${m}`);
  for (const f of result.followed) log(`followed: ${f}`);
  for (const v of result.verifiedLines) log(`verified: ${v}`);
  for (const l of result.suppressions.lines) log(`suppressions: ${l}`);
  for (const o of result.overdue) log(`overdue: ${o.line}`);
  const errors = [...result.failed];
  let counters: Counters | null = null;
  try {
    counters = await writeDesk(gh, { ...result, now: opts.now, comments });
  } catch (e) {
    errors.push(e as Error);
  }
  for (const e of errors) logError(e);
  if (errors.length || !counters) throw new Error(`The sweep failed: ${errors.map((e) => e.message).join('; ')}`);
  return { result, counters };
}

/** The command line. */
export async function main(argv: string[]) {
  const startedAt = Date.now();
  rolesFrom(); // a role that runs a function there isn't stops the sweep, as it stops every agent.ts command
  // The settings' `sweep`, unless the job's own variable says otherwise.
  const hours = (name: string, dflt: string | number) => Number(process.env[name] || dflt);
  const github = await hostFromEnv();
  const gh = joinClient(github, await providerFromEnv(github.repo));
  // Old names first, so ensureLabel doesn't create today's label beside one that only needs renaming.
  const renamed = await migrateLabels(gh);
  for (const line of renamed) console.log(`renamed: ${line}`);
  for (const [name, color, description] of LABELS) await gh.ensureLabel(name, color, description);
  const limits = {
    // AGENT_CLAIM_MINUTES is the name PROTOCOL.md gave this until it was rendered from the settings.
    claim: hours('CLAIM_MINUTES', process.env.AGENT_CLAIM_MINUTES || config.sweep.claimMinutes),
    ready: hours('READY_HOURS', config.sweep.readyHours),
    review: hours('REVIEW_HOURS', config.sweep.reviewHours),
    uiReview: hours('UI_REVIEW_HOURS', config.sweep.uiReviewHours),
    fix: hours('FIX_HOURS', config.sweep.fixHours),
    hold: hours('HOLD_HOURS', config.sweep.holdHours),
    heartbeat: hours('HEARTBEAT_HOURS', config.sweep.heartbeatHours),
  };
  // DESK_COMMENTS=false: the desk's body is still rewritten, but nothing is commented.
  const { result, counters } = await sweepAndSave(gh, { limits, comments: process.env.DESK_COMMENTS !== 'false' });
  // Last, and never fatal: the sweep's own work is done by now.
  const fill = (reg: Registry) => sweepMetrics(reg, { result, counters, migrated: renamed.length, limits, startedAt, rateLimit: gh.rateLimitRemaining() });
  if (await pushRun({ fill, job: 'swarm_sweep', repository: gh.repo })) console.log('Pushed metrics.');
  console.log(`${result.fixed.length} fixed, ${result.overdue.length} overdue.`);
}

if (isEntry(import.meta)) await main(process.argv.slice(2));
