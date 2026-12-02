// One agent's tick (see PROTOCOL.md): what should this agent do next? Its
// role says, as an ordered list of functions (lib/functions/), which the
// engine (engine.ts) runs: for a general tick, fix a pull request that needs
// it, keep auto-merge right, review, carry on unfinished work, then start one
// ready work item. Takes a client from workitems.ts's tracker() (pull
// requests on GitHub, work items in the tracker), so tests pass a fake.
//
// What is here is the tick around the job: the heartbeat, the time it has
// left, its first job, and the queue a line records. The locks are in
// locks.ts and what the functions share is in work.ts; both are exported
// from here too, as they were before.

import { snapshot } from './snapshot.ts';
import { likelyWork } from './preflight.ts';
import { nextAcross as across, nextIn } from './engine.ts';
import { focusOf, byRank, isSweeps, rankCandidates } from './work.ts';
import { cameBack } from './verified.ts';
import { AGENT_PREFIX, BASE_BRANCH, DESK, handsOff, heartbeatId, heartbeatMarker, isReady, labelNames, linkedPulls, openParents, providers, whyNotClaimable } from './rules.ts';

import type { Client } from './client.ts';
import type { Checkout, LikelyWork } from './preflight.ts';
import type { Key, RepoName } from './refs.ts';
import type { Priority, WorkItem } from './trackers/types.ts';
import type { Ranked } from './work.ts';

export { claim, release, releaseAll } from './locks.ts';
export { finishedParts, focusOf, rankCandidates, returnedFrom, startOrder } from './work.ts';

/** Record that this agent ran, as one comment per agent on the Agent desk issue. */
export async function heartbeat(gh: Pick<Client, 'openIssues' | 'comments' | 'editComment' | 'comment'>, id: string, now = new Date()): Promise<void> {
  const [desk] = await gh.openIssues([DESK]);
  if (!desk) return; // the sweep creates it on its first run
  const body = `\`${id}\` last ticked ${now.toISOString()}\n\n${heartbeatMarker(id)}`;
  const mine = (await gh.comments(desk.number)).find((c) => heartbeatId(c) === id);
  if (mine) await gh.editComment(mine.id, body);
  else await gh.comment(desk.number, body);
}

/**
 * Whether a tick may start another job, and how long it has left. Until
 * `minutes` it keeps taking jobs; `ceiling` is its hard stop. A tick ends only
 * when its time is spent or nothing is left to do, never because one job is
 * finished. `left` (whole minutes to the ceiling) is for the agent to judge
 * the next job against: it starts one only if it will be done by then.
 */
export function mayContinue({ startedAt, now = Date.now(), minutes = 20, ceiling = 45 }: { startedAt?: string; now?: number; minutes?: number; ceiling?: number }): { ok: boolean; left?: number; why?: string } {
  const started = Date.parse(startedAt ?? '');
  if (Number.isNaN(started)) return { ok: false, why: 'no start time: pass --started with the time this tick began' };
  const spent = (now - started) / 60_000;
  const left = Math.max(0, Math.floor(ceiling - spent));
  if (spent >= minutes) return { ok: false, left, why: `${Math.round(spent)} minutes into this tick (limit ${minutes})` };
  return { ok: true, left };
}

/**
 * The job this agent does next in one repository, as its role orders it
 * (engine.ts, nextIn). opts: { role: 'general' (default), 'builder', 'pm' or
 * 'architect'; me: this agent's name; can: Set; doClaim: false to only look;
 * wrote: Set of PR numbers this session opened or pushed to; skip: Set of
 * what this session passed over: work items' keys and 'owner/name#57' }.
 * Returns { job: 'fix' | 'hold' | 'merge' | 'review' | 'implement' |
 * 'task-breakdown' | 'none', ... }. A job that changes code carries `lock`,
 * the issue or PR number to put the agent's label on while it works, and
 * `claimed` once that is done.
 *
 * Nothing here belongs to an agent. A label is a lock on work in progress:
 * any agent may fix, continue or finish any of the swarm's PRs and issues
 * that nobody is on right now, since every session starts from the same
 * issue, PR and code whatever its name.
 */
export const next = (client: Client, opts: Parameters<typeof nextIn>[1]) => nextIn(client, opts);

/**
 * `next` over several repositories: the job that comes first in the role's
 * order, wherever it is, with its `repo` (engine.ts, nextAcross).
 */
export const nextAcross = (clients: Client[], opts: Parameters<typeof across>[1]) => across(clients, opts);

/**
 * Every item `me` could start now, or has just claimed, across the
 * repositories: [{ key, repo, priority, unblocks }], the one to start first
 * first: what came back from QA, in focus or not, then the rest. `next` orders within a repository; this is one order over all of
 * them, for the record of what a run chose from. A repository this token can't
 * read is left out.
 */
/** An item `queueOf` lists, in the order to start them. */
export interface Queued { key: Key; repo: RepoName; priority: Priority; unblocks: number }

export async function queueOf(clients: Client[], { me, can = new Set() }: { me: string; can?: ReadonlySet<string> }): Promise<Queued[]> {
  const ranked: (Ranked & { repo: RepoName; back: boolean })[] = [];
  for (const gh of clients.map((c) => snapshot(c))) {
    try {
      const issues = await gh.openIssues();
      const open = issues.filter((i) => !handsOff(i));
      const focused = await focusOf(gh, open);
      const ctx = { can, linked: linkedPulls(await gh.openPulls()), parents: openParents(issues) };
      // My own lock is no reason it couldn't be taken: it is on what this command claimed.
      const mineOff = (i: WorkItem) => ({ ...i, labels: i.labels.filter((l) => labelNames({ labels: [l] })[0] !== AGENT_PREFIX + me) });
      const back = await cameBack(gh);
      const candidates: WorkItem[] = [];
      for (const issue of open.filter((i) => isReady(i) && (focused.of(i) || back(i)) && !whyNotClaimable(mineOff(i), ctx))) {
        if ((await gh.blockers(issue)).length || (!providers(issue).includes(me) && await isSweeps(gh, issue))) continue;
        candidates.push(issue);
      }
      ranked.push(...(await rankCandidates(gh, candidates, open)).map((r) => ({ ...r, repo: gh.repo, back: back(r.issue) })));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 403 && status !== 404) throw e;
    }
  }
  return ranked.sort((a, b) => Number(b.back) - Number(a.back) || byRank(a, b)).map(({ issue, repo, unblocks }) => ({ key: issue.number, repo, priority: issue.priority ?? 'none', unblocks }));
}

/**
 * The first job of a tick, given what the preflight found (preflight.ts).
 * A checkout that was left alone is the job: it holds work nobody has
 * published, so the tick claims nothing and offers nothing else until the
 * agent has dealt with it and started again from a clean main.
 * clients: one per repository, the home repository first.
 */
export async function firstJob(
  clients: Client[],
  checkout: Checkout | null | undefined,
  opts: Parameters<typeof across>[1],
): Promise<Awaited<ReturnType<typeof across>> | (Extract<Checkout, { state: 'left' }> & LikelyWork & { job: 'checkout'; then: string })> {
  if (checkout?.state !== 'left') return nextAcross(clients, opts);
  const gh = snapshot(clients[0]!); // the home repository: there is always one
  const [pulls, issues] = await Promise.all([gh.openPulls(), gh.openIssues()]);
  return {
    job: 'checkout',
    ...checkout,
    ...likelyWork(checkout, { me: opts.me, pulls, issues, linked: linkedPulls(pulls) }),
    then: `When this checkout is a clean ${BASE_BRANCH} at origin/${BASE_BRANCH} (or you have moved to a fresh worktree of it), run next again.`,
  };
}
