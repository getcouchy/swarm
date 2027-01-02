// Posts the `reviewed` commit status on pull request heads (see PROTOCOL.md,
// "Merging", and docs/ci.md, "Reviewed check"): success once every gating
// function's latest verdict is `ok` (today the review's; lib/functions/,
// `gate`), failure on a `changes`, pending while one hasn't given one, once
// the PR has changed since its `ok` (lib/outdated.ts), or
// while `swarm/needs-human` or `swarm/hold` is on the PR. It gates
// the agents' PRs and people's PRs marked `swarm/review-only`. Made a
// required check on main, it is what lets auto-merge go on when a PR opens.
//
//   node ../swarm/jobs/reviewed.ts          every open pull request
//   node ../swarm/jobs/reviewed.ts 123      one
//
// Once the tools keep auto-merge right (the settings' `merge.keptBy`), it also
// keeps each PR's as it posts the status (lib/automerge.ts), so a PR set to
// merge waits minutes, not the sweep's ten; that needs a token that may merge.
// A PR with nothing left to wait for can't be set to merge (GitHub refuses one
// it would merge now), so the job merges that one itself (mergeNow).
//
// It also keeps each agent's PR's GitHub approval with its verdict (approvalLine):
// an agent can't approve a PR its own bot opened, so this job's App does.
//
// Needs GITHUB_TOKEN (statuses write, pull requests write) and GITHUB_REPOSITORY;
// REVIEWED_CREATOR is optional (see status); the app it names is also no agent (lib/rules.ts, agentFromLogin). A run over every pull request
// ends by pushing each one's status as a Prometheus metric (docs/metrics.md)
// when SWARM_PUSHGATEWAY_URL is set.

import { hostFromEnv } from '../lib/hosts/index.ts';
import { pushRun } from '../lib/metrics.ts';
import { APPROVAL, MERGE_METHOD, PERF, REVIEW, REVIEWED, agentFromLogin, checkToWaitFor, handsOff, isApproval, isReviewable, isSwarmPull, lastVerdict, markerIn, ownAppUnlisted, reviewFunction, reviewedStatus, sameApp } from '../lib/rules.ts';
import { markOutdated } from '../lib/outdated.ts';
import { autoMergeWanted, keepAutoMerge, nothingToWaitFor, toolsKeepAutoMerge } from '../lib/automerge.ts';
import { rolesFrom } from '../lib/roles/index.ts';
import type { Roles } from '../lib/roles/index.ts';
import type { CheckRun, CodeHost, PullRequest, Review } from '../lib/hosts/types.ts';
import type { Registry } from '../lib/metrics.ts';
import { isEntry } from '../lib/entry.ts';

/** What status() may be told instead of reading the environment and the settings. */
export interface StatusOptions { creator?: string; keepMerge?: boolean; gates?: ReturnType<Roles['gates']> }

/**
 * Posts the status for one PR unless its head already carries the same one. Returns { line, state }:
 * the line to log and the status's state.
 * `creator` (REVIEWED_CREATOR, e.g. `acme-swarm[bot]`) counts only that account's statuses as
 * already there: a ruleset that requires `reviewed` from one app ignores the same status from another,
 * so one GitHub Actions left behind must not stop this app writing its own.
 */
export async function status(
  gh: CodeHost,
  pr: PullRequest,
  { creator = process.env.REVIEWED_CREATOR || '', keepMerge = toolsKeepAutoMerge(), gates = rolesFrom().gates() }: StatusOptions = {},
): Promise<{ line: string; state: string }> {
  // An `ok` given before the PR changed passes nothing (lib/outdated.ts).
  const reviews = await markOutdated(gh, pr, await gh.reviews(pr.number));
  // Every function some role runs that gates a merge has its part: today the review's verdict.
  const gated = reviewedStatus(pr, reviews, gates);
  let want = gated;
  if (want.state === 'success' && isReviewable(pr)) {
    const required = await gh.requiredChecks(pr.base?.ref);
    const wait = required.length ? checkToWaitFor(required, await gh.allChecks(pr.head.sha)) : null;
    if (wait) want = { state: 'pending', description: `Reviewed ok. ${wait}` };
  }
  // Statuses come newest first; GitHub keeps at most 1000 per commit and context, so don't repeat one.
  const have = (await gh.statuses(pr.head.sha)).find((s) => s.context === REVIEWED && (!creator || sameApp(s.creator?.login, creator)));
  let line = `#${pr.number}: ${want.state} (${want.description})`;
  if (have?.state === want.state && have.description === want.description) line += ', unchanged';
  else await gh.setStatus(pr.head.sha, { ...want, context: REVIEWED, target_url: pr.html_url });
  line += await approvalLine(gh, pr, reviews, gated.state);
  // Only a PR whose status is green now, its required checks waited for, may be merged where auto-merge can't go on.
  if (keepMerge) line += await mergeLine(gh, pr, reviews, want.state === 'success' ? gates : null);
  return { line, state: want.state };
}

/**
 * Keep an agent's or review-only PR's GitHub approval with its verdict, and say
 * what changed for its line; '' when nothing did. An agent can't approve a PR
 * its own bot opened, so this approves one whose gates are all green (`gate`,
 * before any wait for checks) and that nobody has approved since its latest
 * review verdict, and dismisses the swarm's approvals once that verdict is `changes`
 * and the agents' change requests once a later one is `ok`.
 * Like mergeLine, an error is said on the line and fails nothing.
 */
async function approvalLine(gh: CodeHost, pr: PullRequest, reviews: Review[], gate: string): Promise<string> {
  if (!isReviewable(pr) || handsOff(pr)) return '';
  try {
    const isAgentReview = (r: Review) => Boolean(markerIn(r.body)?.verdict || agentFromLogin(r.user?.login));
    const last = lastVerdict(pr, reviews);
    const lastPerf = lastVerdict(pr, reviews, PERF);
    const notes: string[] = [];
    let dismissedRequests = 0;

    if (lastPerf?.verdict === 'ok') {
      // A later `perf` `ok` clears older `perf` change requests only; code-review change requests stay theirs.
      const stalePerf = reviews.filter((r) => r.state === 'CHANGES_REQUESTED' && reviewFunction(r) === PERF && isAgentReview(r) && r.submitted_at < lastPerf.at);
      for (const r of stalePerf) await gh.dismissReview(pr.number, r.id, 'A later perf verdict is `ok`.');
      dismissedRequests += stalePerf.length;
    }

    if (last?.verdict === 'changes' || lastPerf?.verdict === 'changes') {
      // The swarm's approvals: this job's and the asking function's own agent approvals. A person's and the other function's stay theirs.
      const dismissedIds = new Set<number>();
      let dismissedApprovals = 0;
      if (last?.verdict === 'changes') {
        const ours = reviews.filter((r) => isApproval(r) || (r.state === 'APPROVED' && reviewFunction(r) === REVIEW && isAgentReview(r)));
        for (const r of ours) {
          await gh.dismissReview(pr.number, r.id, 'The latest review asks for changes.');
          dismissedIds.add(r.id);
        }
        dismissedApprovals += ours.length;
      }
      if (lastPerf?.verdict === 'changes') {
        const ours = reviews.filter((r) => !dismissedIds.has(r.id) && (isApproval(r) || (r.state === 'APPROVED' && reviewFunction(r) === PERF && isAgentReview(r))));
        for (const r of ours) await gh.dismissReview(pr.number, r.id, 'The latest perf verdict asks for changes.');
        dismissedApprovals += ours.length;
      }
      if (dismissedRequests) notes.push(`${dismissedRequests} change request(s) dismissed`);
      if (dismissedApprovals) notes.push(`${dismissedApprovals} approval(s) dismissed`);
      return notes.length ? `; ${notes.join('; ')}` : '';
    }

    if (gate !== 'success' || !last) {
      return dismissedRequests ? `; ${dismissedRequests} change request(s) dismissed` : '';
    }

    // An agent's older code-review change request: GitHub's review rule counts each account's latest review, so a
    // CHANGES_REQUESTED stands, and blocks the merge, until it is dismissed. A person's and `perf`'s stay theirs.
    const stale = reviews.filter((r) => r.state === 'CHANGES_REQUESTED' && reviewFunction(r) === REVIEW && isAgentReview(r) && r.submitted_at < last.at);
    for (const r of stale) await gh.dismissReview(pr.number, r.id, 'A later review verdict is `ok`.');
    dismissedRequests += stale.length;
    if (dismissedRequests) notes.push(`${dismissedRequests} change request(s) dismissed`);
    if (!reviews.some((r) => r.state === 'APPROVED' && r.submitted_at >= last.at)) {
      await gh.createReview(pr.number, `The latest review verdict is \`ok\`.\n\n${APPROVAL}`, 'ok');
      notes.push('approved');
    }
    return notes.length ? `; ${notes.join('; ')}` : '';
  } catch (e) {
    return `; approval not kept: ${(e as Error).message.split('\n')[0]}`;
  }
}

/**
 * Keep a swarm PR's auto-merge right, once the tools do (automerge.ts), and
 * say what changed for its line; '' when nothing did. A draft is looked at
 * only with auto-merge on. Checks are read only for a PR that would be set to
 * merge without them, since a failed check can only stop one that would; and
 * where `reviewed` is required, GitHub waits for them itself. Nothing here
 * fails the PR's status, which is posted already: an error is said on its line.
 * `green`: the gates this run found all green for the PR, null when its status isn't success.
 */
async function mergeLine(gh: CodeHost, pr: PullRequest, reviews: Review[], green: StatusOptions['gates'] | null): Promise<string> {
  if (!isSwarmPull(pr) || (pr.draft && !pr.auto_merge)) return '';
  try {
    const gated = (await gh.requiredChecks(pr.base?.ref)).includes(REVIEWED);
    const ready = !gated && !pr.auto_merge && autoMergeWanted(pr, { reviews, checks: [], gated })?.want === 'on';
    const checks = ready ? await gh.checks(pr.head.sha) : [];
    const kept = await keepAutoMerge(gh, pr, { reviews, checks, gated });
    if (!kept) return '';
    if (kept.failed === 'on' && green && nothingToWaitFor(kept.error)) return await mergeNow(gh, pr, { reviews, checks, gated }, green);
    return kept.did ? `; auto-merge ${kept.did}` : `; auto-merge not turned ${kept.failed}: ${kept.error}`;
  } catch (e) {
    return `; auto-merge not looked at: ${(e as Error).message.split('\n')[0]}`;
  }
}

/**
 * Merge a PR that should be set to merge and can't be: GitHub turns auto-merge on only for a PR that waits on
 * something, and this one's checks and review are all in (automerge.ts, nothingToWaitFor). Turning it on would
 * have merged it, so this does, by the same method, and only where every one of these holds:
 * - it should have auto-merge on by the rules (autoMergeWanted): the swarm's, not a draft, not held;
 * - its `reviewed` status is green on this run: every gate `ok` for what the PR changes now
 *   (lib/outdated.ts), no hold label, and each required check's real run passed;
 * - read again just before, it is still open, still all of that, its head is the commit that was judged and
 *   it merges into the branch that was judged;
 * - GitHub itself says, in that read, that it can merge now (`mergeable_state` is `clean`). Nothing is taken
 *   from the merge being let through: an App that may bypass a branch's rules is stopped by none of them, so
 *   a merge auto-merge would have held (a person asked for changes a moment ago) could go in. Any other
 *   value, `unknown` while GitHub works it out included, merges nothing.
 * The merge names that commit, so a push in between fails it. What stops it is said on the line, and the
 * next run looks again.
 */
async function mergeNow(gh: CodeHost, pr: PullRequest, facts: { reviews: Review[]; checks: CheckRun[]; gated: boolean }, gates: StatusOptions['gates']): Promise<string> {
  try {
    const now = await gh.pull(pr.number);
    if (now.state !== 'open') return '';
    if (now.head.sha !== pr.head.sha) return '; not merged: pushed to since it was judged';
    const still = !now.auto_merge && autoMergeWanted(now, facts)?.want === 'on' && reviewedStatus(now, facts.reviews, gates).state === 'success';
    if (!still || now.base?.ref !== pr.base?.ref) return '; not merged: changed since it was judged';
    if (now.mergeable_state !== 'clean') return `; not merged: GitHub says it is ${now.mergeable_state ?? 'unknown'}, not clean`;
    await gh.mergePull(pr.number, pr.head.sha, MERGE_METHOD);
    return `; merged by ${MERGE_METHOD}: nothing left for auto-merge to wait for`;
  } catch (e) {
    return `; not merged: ${(e as Error).message.split('\n')[0]}`;
  }
}

/**
 * status() for every open one of `pulls`. One that can't be worked out gets no
 * status and is named in `failed`; the rest get theirs, so one unreadable
 * author never holds up every merge.
 */
export async function reportAll(
  gh: CodeHost,
  pulls: PullRequest[],
  { log = console.log, error = console.error, ...opts }: StatusOptions & { log?: (line: string) => void; error?: (line: string) => void } = {},
): Promise<{ posted: { number: number; state: string }[]; failed: number[] }> {
  const posted: { number: number; state: string }[] = [];
  const failed: number[] = [];
  for (const pr of pulls.filter((p) => p.state === 'open')) {
    try {
      const { line, state } = await status(gh, pr, opts);
      log(line);
      posted.push({ number: pr.number, state });
    } catch (e) {
      error(`#${pr.number}: ${(e as Error).message}`);
      failed.push(pr.number);
    }
  }
  return { posted, failed };
}

/** status(), for callers that want only the line to log. */
export const report = async (gh: CodeHost, pr: PullRequest, opts?: StatusOptions) => (await status(gh, pr, opts)).line;

/** The command line. */
export async function main(argv: string[]) {
  const startedAt = Date.now();
  // Settings the roles don't agree with stop this job, as they stop every agent.ts command and the
  // sweep: never left running alone, deciding who merges from what's left of them.
  try {
    rolesFrom();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  // Said on every run until the settings name the app: this job is right either way, the agents' own runs are not.
  const unlisted = ownAppUnlisted();
  if (unlisted) console.error(unlisted);
  const gh = await hostFromEnv();
  const number = Number(argv[0] || process.env.PR_NUMBER);
  const pulls = number ? [await gh.pull(number)] : await gh.openPulls();
  const { posted, failed } = await reportAll(gh, pulls);
  if (failed.length) process.exitCode = 1; // the job shows as failed, with every other status posted
  // The statuses are all posted before a metric is touched: nothing about the
  // metrics may keep a pull request from its status. A push replaces everything
  // this job pushed before, so a run for one pull request doesn't push: it
  // would drop every other one's series.
  const fill = (reg: Registry) => {
    for (const p of posted) reg.set('swarm_reviewed_pulls', { number: String(p.number), state: p.state }, 1);
    reg.set('swarm_job_last_success_timestamp_seconds', {}, Date.now() / 1000);
    reg.set('swarm_job_duration_seconds', {}, (Date.now() - startedAt) / 1000);
    const left = gh.rateLimitRemaining();
    if (left !== null) reg.set('swarm_github_rate_limit_remaining', {}, left);
  };
  // Nor does a run with a failure: the last success it pushed before stays, and ages.
  if (!number && !failed.length && await pushRun({ fill, job: 'swarm_reviewed', repository: gh.repo })) console.log('Pushed metrics.');
}

if (isEntry(import.meta)) await main(process.argv.slice(2));
