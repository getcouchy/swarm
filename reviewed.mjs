#!/usr/bin/env node
// Posts the `reviewed` commit status on pull request heads (see PROTOCOL.md,
// "Merging", and docs/ci.md, "Reviewed check"): success once every gating
// function's latest verdict is `ok` (today the review's; lib/functions/,
// `gate`), failure on a `changes`, pending while one hasn't given one or
// while `swarm/needs-human` or `swarm/hold` is on the PR. It gates
// the agents' PRs and people's PRs marked `swarm/review-only`. Made a
// required check on main, it is what lets auto-merge go on when a PR opens.
//
//   node ../swarm/reviewed.mjs          every open pull request
//   node ../swarm/reviewed.mjs 123      one
//
// Once no role runs the `auto-merge` function, it also keeps each PR's
// auto-merge right as it posts the status (lib/automerge.mjs), so a PR set to
// merge waits minutes, not the sweep's ten; that needs a token that may merge.
//
// Needs GITHUB_TOKEN (statuses write, pull requests read) and GITHUB_REPOSITORY;
// REVIEWED_CREATOR is optional (see status). A run over every pull request
// ends by pushing each one's status as a Prometheus metric (docs/metrics.md)
// when SWARM_PUSHGATEWAY_URL is set.

import { pathToFileURL } from 'node:url';
import { fromEnv } from './lib/github.mjs';
import { pushRun } from './lib/metrics.mjs';
import { REVIEWED, checkToWaitFor, isReviewable, isSwarmPull, reviewedStatus } from './lib/rules.mjs';
import { keepAutoMerge, toolsKeepAutoMerge } from './lib/automerge.mjs';
import { gatesInUse } from './lib/engine.mjs';

/**
 * Posts the status for one PR unless its head already carries the same one. Returns { line, state }:
 * the line to log and the status's state.
 * `creator` (REVIEWED_CREATOR, e.g. `acme-swarm[bot]`) counts only that account's statuses as
 * already there: a ruleset that requires `reviewed` from one app ignores the same status from another,
 * so one GitHub Actions left behind must not stop this app writing its own.
 */
export async function status(gh, pr, { creator = process.env.REVIEWED_CREATOR || '', keepMerge = toolsKeepAutoMerge(), gates = gatesInUse() } = {}) {
  const reviews = await gh.reviews(pr.number);
  // Every function some role runs that gates a merge has its part: today the review's verdict.
  let want = reviewedStatus(pr, reviews, gates);
  if (want.state === 'success' && isReviewable(pr)) {
    const required = await gh.requiredChecks(pr.base?.ref);
    const wait = required.length ? checkToWaitFor(required, await gh.allChecks(pr.head.sha)) : null;
    if (wait) want = { state: 'pending', description: `Reviewed ok. ${wait}` };
  }
  // Statuses come newest first; GitHub keeps at most 1000 per commit and context, so don't repeat one.
  const have = (await gh.statuses(pr.head.sha)).find((s) => s.context === REVIEWED && (!creator || s.creator?.login === creator));
  let line = `#${pr.number}: ${want.state} (${want.description})`;
  if (have?.state === want.state && have.description === want.description) line += ', unchanged';
  else await gh.setStatus(pr.head.sha, { ...want, context: REVIEWED, target_url: pr.html_url });
  if (keepMerge) line += await mergeLine(gh, pr, reviews);
  return { line, state: want.state };
}

/**
 * Keep a swarm PR's auto-merge right, once no role does (automerge.mjs), and
 * say what changed for its line; '' when nothing did. A draft is looked at
 * only with auto-merge on, and checks are read only when they could matter:
 * where `reviewed` is required, GitHub waits for them itself.
 */
async function mergeLine(gh, pr, reviews) {
  if (!isSwarmPull(pr) || (pr.draft && !pr.auto_merge)) return '';
  const gated = (await gh.requiredChecks(pr.base?.ref)).includes(REVIEWED);
  const checks = gated || pr.auto_merge ? [] : await gh.checks(pr.head.sha);
  const kept = await keepAutoMerge(gh, pr, { reviews, checks, gated });
  if (!kept) return '';
  return kept.did ? `; auto-merge ${kept.did}` : `; auto-merge not turned ${kept.failed}: ${kept.error}`;
}

/**
 * status() for every open one of `pulls`. One that can't be worked out gets no
 * status and is named in `failed`; the rest get theirs, so one unreadable
 * author never holds up every merge.
 */
export async function reportAll(gh, pulls, { log = console.log, error = console.error, ...opts } = {}) {
  const posted = [];
  const failed = [];
  for (const pr of pulls.filter((p) => p.state === 'open')) {
    try {
      const { line, state } = await status(gh, pr, opts);
      log(line);
      posted.push({ number: pr.number, state });
    } catch (e) {
      error(`#${pr.number}: ${e.message}`);
      failed.push(pr.number);
    }
  }
  return { posted, failed };
}

/** status(), for callers that want only the line to log. */
export const report = async (gh, pr, opts) => (await status(gh, pr, opts)).line;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const startedAt = Date.now();
  const gh = fromEnv();
  const number = Number(process.argv[2] || process.env.PR_NUMBER);
  const pulls = number ? [await gh.pull(number)] : await gh.openPulls();
  const { posted, failed } = await reportAll(gh, pulls);
  if (failed.length) process.exitCode = 1; // the job shows as failed, with every other status posted
  // The statuses are all posted before a metric is touched: nothing about the
  // metrics may keep a pull request from its status. A push replaces everything
  // this job pushed before, so a run for one pull request doesn't push: it
  // would drop every other one's series.
  const fill = (reg) => {
    for (const p of posted) reg.set('swarm_reviewed_pulls', { number: String(p.number), state: p.state }, 1);
    reg.set('swarm_job_last_success_timestamp_seconds', {}, Date.now() / 1000);
    reg.set('swarm_job_duration_seconds', {}, (Date.now() - startedAt) / 1000);
    if (gh.rateLimitRemaining() !== null) reg.set('swarm_github_rate_limit_remaining', {}, gh.rateLimitRemaining());
  };
  // Nor does a run with a failure: the last success it pushed before stays, and ages.
  if (!number && !failed.length && await pushRun({ fill, job: 'swarm_reviewed', repository: gh.repo })) console.log('Pushed metrics.');
}
