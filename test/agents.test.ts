// node --test
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  agentFromLogin, agentOf, trustedAuthor, refText, markerIn, verdictMarker, lastVerdict, needsReview, whyNotMerge, verdictGate, labelNames, checkToWaitFor, bodyBlockers, claimWinner, closingIssues, fixReasons, independentReviews, canonical, lockLapsed, openParents, pullState, isBotPull, isReviewOnly, isReviewable, isSwarmPull, oldName, providers, linkedPulls, reviewedStatus, requestKind, whyNotClaimable, whyNotBreakdown,
} from '../lib/rules.ts';
import { client as githubClient } from '../lib/hosts/github/client.ts';
import { LABELS, countLabelled as countLabelledOf, deskBody, migrateLabels as migrateLabelsOf, readCounters, sweep, sweepMetrics as sweepMetricsOf, writeDesk } from '../jobs/sweep.ts';
import { registry } from '../lib/metrics.ts';
import { claim, releaseAll } from '../lib/locks.ts';
import { focusOf, returnedFrom } from '../lib/work.ts';
import { queueOf } from '../lib/roles/lines.ts';
import { UsageError, writeEvent } from '../lib/commands.ts';
import { firstJob, mayContinue, next, nextAcross, run, runnerOf } from './runner.ts';
import { run as tick } from '../lib/roles/tick.ts';
import { timeCommand } from '../lib/timing.ts';
import type { EventLine } from '../lib/events.ts';
import { report as reportOf, reportAll, status } from '../jobs/reviewed.ts';
import { likelyWork, sync, toolsCommit, toolsStale } from '../lib/preflight.ts';
import { snapshot } from '../lib/snapshot.ts';
import { markOutdated } from '../lib/outdated.ts';
import { config } from '../lib/config.ts';
import { FUNCTIONS as REGISTRY } from '../lib/functions/index.ts';
import type { Untyped } from './untyped.ts';
// The tests hand the sweep fakes and partial results, so these are loose here.
const countLabelled = countLabelledOf as (...args: Untyped[]) => Untyped;
const migrateLabels = migrateLabelsOf as (...args: Untyped[]) => Untyped;
const sweepMetrics = sweepMetricsOf as (...args: Untyped[]) => Untyped;
const report = reportOf as (...args: Untyped[]) => Promise<string>;
// The tests hand the functions fakes: a view with only the reads one makes, a ctx with only what it reads.
const FUNCTIONS: Record<string, Untyped> = REGISTRY;

// The tests' fetch fakes answer with only what each test needs: client() takes them as they are.
const client = (options: Untyped) => githubClient(options);

const NOW = Date.parse('2026-11-10T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3_600_000).toISOString();
const L = (...names) => names.map((name) => ({ name }));
// A work item, shaped as plane.mjs shapes one; in Todo unless `stage` says
// otherwise, and in focus (agents start nothing else) unless `labels` says otherwise.
const issue = (number, labels = ['couchy-ux/approved', 'swarm/focus'], extra = {}) =>
  ({ number, title: `Issue ${number}`, state: 'open', stage: 'unstarted', labels: L(...labels), created_at: ago(100), updated_at: ago(100), ...extra });
const pull = (number, labels, extra = {}) => ({
  number, title: `PR ${number}`, labels: L(...labels), draft: false, body: '', head: { sha: `sha${number}` },
  user: { login: 'owner' }, created_at: ago(1), ...extra,
});

/** An in-memory GitHub: issues and pulls by number, with the calls the tools make. */
function fake({ issues = [], pulls = [], subIssues = {}, reviews = {}, checks = {}, events = {}, comments = {}, blockers = {}, blocking = {}, qa = [], closed = [], closedPulls = [], from = [], pushed = {}, required = [], statuses = {}, links = {}, merged = {}, diffs = {}, contains = () => true, repo = 'getcouchy/couchy', onAdd }: Untyped = {}): Untyped {
  const log = [];
  const find = (n) => [...issues, ...closed, ...qa, ...pulls, ...closedPulls].find((i) => i.number === n);
  const has = (i, names) => names.every((n) => i.labels.some((l) => l.name === n));
  return {
    log,
    pulls, // for a test whose stand-in methods read them
    repo,
    requiredChecks: async () => required,
    statuses: async (sha) => statuses[sha] ?? [],
    setStatus: async (sha, st) => { log.push(`status ${sha} ${st.state}`); (statuses[sha] ??= []).unshift(st); },
    openIssues: async (labels = []) => issues.filter((i) => i.state === 'open' && has(i, labels)),
    subIssues: async (n) => subIssues[n] ?? [],
    openPulls: async () => pulls,
    closedPulls: async () => closedPulls,
    pullsFrom: async (branch) => from.filter((p) => p.head.ref === branch && p.base.ref === 'main'),
    issue: async (n) => structuredClone(find(n)),
    addLabel: async (n, name) => {
      log.push(`add ${n} ${name}`);
      const i = find(n);
      if (!has(i, [name])) i.labels.push({ name });
      onAdd?.(i);
    },
    removeLabel: async (n, name) => {
      log.push(`remove ${n} ${name}`);
      const i = find(n);
      i.labels = i.labels.filter((l) => l.name !== name);
    },
    comments: async (n) => comments[n] ?? [],
    comment: async (n, body) => { log.push(`comment ${n}`); (comments[n] ??= []).push({ id: Math.random(), body, created_at: ago(0), updated_at: ago(0) }); },
    editComment: async (id) => { log.push(`edit comment ${id}`); },
    createReview: async (n, body, verdict) => { log.push(`review ${n} ${verdict ?? 'comment'}`); (reviews[n] ??= []).push({ id: Math.random(), body, state: verdict === 'ok' ? 'APPROVED' : 'COMMENTED', submitted_at: ago(0), user: { login: 'couchy-swarm[bot]', type: 'Bot' } }); },
    dismissReview: async (n, id) => { log.push(`dismiss ${n}`); for (const r of reviews[n] ?? []) if (r.id === id) r.state = 'DISMISSED'; },
    events: async (n) => events[n] ?? [],
    // A review is given on a commit: the PR's head, unless it says which. A verdict left in a comment has none (`commit_id: null`).
    reviews: async (n) => (reviews[n] ?? []).map((r) => by({ commit_id: find(n)?.head?.sha, ...r })),
    checks: async (sha) => checks[sha] ?? [],
    allChecks: async (sha) => { log.push(`all checks ${sha}`); return checks[sha] ?? []; },
    commit: async (sha) => ({ commit: { committer: { date: pushed[sha] ?? ago(1) } } }),
    blockers: async (i) => blockers[i.number] ?? [],
    blocking: async (i) => blocking[i.number] ?? [],
    inQA: async () => qa,
    // What shipped a work item: the PRs linked to it, as GitHub has them once merged.
    links: async (n) => links[n] ?? [],
    pull: async (n) => merged[n] ?? find(n),
    contains: async (head, base) => { log.push(`contains ${head} ${base}`); return contains(head, base); },
    // What a commit changes against a branch, for the tests that say (`diffs`): a commit nobody named is one the host doesn't have.
    compare: async (base, head) => {
      log.push(`compare ${base}...${head}`);
      if (!(head in diffs)) throw Object.assign(new Error(`GET /compare/${base}...${head}: 404`), { status: 404 });
      return { status: 'ahead', ahead_by: 1, behind_by: 0, merge_base_commit: { sha: `base-of-${head}` }, ...diffs[head] };
    },
    setStage: async (n, stage) => { log.push(`stage ${n} ${stage}`); find(n).stage = stage; return stage; },
    labelledItems: async (name) => [...issues, ...closed].filter((i) => i.labels.some((l) => l.name === name)),
    createIssue: async (title, body, labels) => { log.push(`create ${title}`); const i = issue(999, labels, { title, body }); issues.push(i); return i; },
    editIssue: async (n, patch) => { log.push(`edit ${n}`); Object.assign(find(n), patch); },
  };
}
// A review by someone who may push, unless it says otherwise.
const by = (r) => ({ trusted: true, ...r });
const LIMITS = { claim: 90, ready: 4, review: 4, uiReview: 12, fix: 2, hold: 24, heartbeat: 8 };

test('closing keywords', () => {
  assert.deepEqual(closingIssues('Closes #12.\n\nAlso fixes #3, #4 and resolves: #5. See #99.'), [12, 3, 4, 5]);
  assert.deepEqual(closingIssues('Discloses #7'), []);
  // As agents often write it, the key inside a link.
  const link = (key) => `[${key}](https://linear.app/couchy/issue/${key}/a-title)`;
  assert.deepEqual(closingIssues(`Closes ${link('COU-480')} and ${link('COU-481')} (part of ${link('COU-447')}).`), ['COU-480', 'COU-481']);
  assert.deepEqual([...linkedPulls([{ number: 1, body: `Part of ${link('COU-447')}: the first slice.` }]).keys()], ['COU-447']);
  assert.deepEqual(closingIssues(null), []);
});

test('blockers are read from the issue body', () => {
  const refs = (body) => bodyBlockers(body).map((b) => `${b.repo ?? ''}#${b.number}`);
  assert.deepEqual(refs('Part of #639.\nBlocked by: #640, #641\nBlocks: the Promote to prod sub-issue'), ['#640', '#641']);
  assert.deepEqual(refs('Part of #901 (step 3 of 7). Blocked by #902. Blocks #906.'), ['#902']);
  assert.deepEqual(refs('Blocked by #902 and #904, blocks #906'), ['#902', '#904']);
  assert.deepEqual(refs('Blocked by getcouchy/couchy-agent#5, #966 (connections) and #883.'), ['getcouchy/couchy-agent#5', '#966', '#883']);
  assert.deepEqual(refs('Blocked by: none. The slices are independent. See #12.'), []);
  assert.deepEqual(refs('Blocked by nothing beyond the shell. It follows #1054.'), []);
  assert.deepEqual(refs(null), []);
});

test('a blocker counts while it is open or unreadable', async () => {
  const state = { '/repos/o/r/issues/1': 'closed', '/repos/o/r/issues/2': 'open' };
  const calls = [];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path.endsWith('/dependencies/blocked_by')) return { ok: true, status: 200, json: async () => [{ number: 9, state: 'open' }] };
    if (!state[path]) return { ok: false, status: 404, text: async () => 'Not Found' };
    return { ok: true, status: 200, json: async () => ({ state: state[path] }) };
  };
  const gh = client({ token: 't', repo: 'o/r', fetchImpl });
  const issue = { number: 5, body: 'Blocked by #1, #2 and o/other#3.' };
  assert.deepEqual(await gh.blockers(issue), ['#2', "o/other#3 (can't read it)", '#9']);
  await gh.blockers(issue);
  assert.equal(calls.filter((p) => p === '/repos/o/r/issues/2').length, 1, 'states are fetched once per run');
});

test('two providers on one issue: the alphabetically first keeps it', () => {
  assert.equal(claimWinner(issue(1, ['swarm/agent/grok', 'swarm/agent/codex'])), 'codex');
  assert.equal(claimWinner(issue(1)), null);
});

test('what makes an issue unclaimable', () => {
  const ctx = { can: new Set(['ios-sim']), linked: linkedPulls([pull(50, [], { body: 'Closes #6' })]) };
  assert.equal(whyNotClaimable(issue(1), ctx), null);
  assert.equal(whyNotClaimable(issue(1, ['couchy-ux/approved', 'swarm/needs/ios-sim']), ctx), null);
  assert.match(whyNotClaimable(issue(2, ['couchy-ux/needs-review'], { stage: 'backlog' }), ctx), /not ready: in backlog/);
  assert.equal(whyNotClaimable(issue(2, [], { stage: 'started' }), ctx), null, 'In Progress with nobody on it and no PR is work let go of');
  assert.match(whyNotClaimable(issue(9, ['swarm/desk'], { stage: 'backlog' }), ctx), /Agent desk/);
  assert.match(whyNotClaimable(issue(3, ['couchy-ux/approved', 'swarm/agent/grok']), ctx), /held by grok/);
  assert.match(whyNotClaimable(issue(4, ['couchy-ux/approved', 'swarm/needs/design']), ctx), /needs design/);
  assert.equal(whyNotClaimable(issue(5, ['couchy-ux/approved', 'area/app']), ctx), null, 'an area label does not queue the work');
  assert.match(whyNotClaimable(issue(6), ctx), /PR #50/);
  assert.match(whyNotClaimable(issue(7, [], { id: 'i7' }), { ...ctx, parents: openParents([issue(70, [], { parent: 'i7' })]) }), /sub-issues/);
  assert.equal(openParents([issue(70, [], { parent: 'i7', state: 'closed' })]).size, 0, 'a closed child leaves its parent to be built');
  assert.match(whyNotClaimable(issue(8, ['couchy-ux/approved', 'swarm/needs-human']), ctx), /needs-human/);
  assert.match(whyNotClaimable(issue(10, [], { stage: 'needs-human' }), ctx), /Needs Human/);
});

test('a verdict in a comment counts as a review; a bare marker does not', async () => {
  const by = { user: { login: 'couchybot', type: 'User' }, author_association: 'MEMBER' };
  const fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => (url.includes('/collaborators/') ? { permission: 'write' } : new URL(url).pathname.endsWith('/reviews') ? [] : [
    { id: 1, body: 'Claimed. <!-- agent: claude-1 -->', created_at: ago(3), ...by },
    { id: 2, body: 'Looks right. <!-- agent: claude-3 verdict: ok -->', created_at: ago(2), ...by },
  ]) });
  const reviews = await client({ token: 't', repo: 'o/r', fetchImpl }).reviews(9);
  assert.deepEqual(reviews.map((r) => [r.id, r.state, r.submitted_at]), [[2, 'COMMENTED', ago(2)]]);
  assert.equal(reviewedStatus(pull(9, ['swarm/pr']), reviews).state, 'success');
});

test("an outsider's marker is not a review", () => {
  const r = (trusted, user = { login: 'x', type: 'User' }) => ({ body: '<!-- agent: codex verdict: ok -->', state: 'COMMENTED', submitted_at: ago(1), user, author_association: 'MEMBER', trusted });
  const counts = (x) => independentReviews(pull(9, ['swarm/pr']), [x]).length;
  assert.deepEqual([undefined, false, true].map((t) => counts(r(t))), [0, 0, 1], 'what the association says changes nothing');
  assert.equal(counts(r(undefined, { login: 'couchy-codex[bot]', type: 'Bot' })), 1, "an agent's own App");
});

test('one pull request whose verdict cannot be read costs its status, not the others', async () => {
  const gh = fake({ pulls: [pull(1, ['swarm/pr']), pull(2, ['swarm/pr']), pull(3, ['swarm/pr'])], reviews: { 1: [verdict('ok')], 3: [verdict('changes')] } });
  const readable = gh.reviews;
  gh.reviews = async (n) => { if (n === 2) throw new Error('403 Resource not accessible'); return readable(n); };
  const said = [];
  const { posted, failed } = await reportAll(gh, (await gh.openPulls()).map((p) => ({ ...p, state: 'open' })), { log: (l) => said.push(l), error: (l) => said.push(`ERROR ${l}`) });
  assert.deepEqual(posted, [{ number: 1, state: 'success' }, { number: 3, state: 'failure' }]);
  assert.deepEqual(failed, [2]);
  assert.deepEqual(gh.log, ['status sha1 success', 'review 1 ok', 'status sha3 failure'], 'the one that failed gets no status at all');
  assert.match(said[1], /^ERROR #2: 403/);
});

test("whether a reviewer counts is the repository's answer, whoever asks", async () => {
  // GitHub shows a private member as CONTRIBUTOR to a token that can't see the membership.
  const permission = { couchybot: 'admin', writer: 'write', reader: 'read' };
  const asked = [];
  const said = (id, login, type = 'User', body = '<!-- agent: codex verdict: ok -->') => ({ id, body, state: 'COMMENTED', submitted_at: ago(1), user: { login, type }, author_association: 'CONTRIBUTOR' });
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    const login = /\/collaborators\/([^/]+)\/permission$/.exec(path)?.[1];
    if (login) asked.push(login);
    if (login && !permission[login]) return { ok: false, status: login === 'gone' ? 404 : 403, text: async () => 'no' };
    if (login) return { ok: true, status: 200, json: async () => ({ permission: permission[login] }) };
    return { ok: true, status: 200, json: async () => (path.endsWith('/reviews')
      ? [said(1, 'couchybot'), { ...said(2, 'reader'), author_association: 'COLLABORATOR' }, said(3, 'writer'), said(4, 'gone'), said(5, 'couchy-codex[bot]', 'Bot'), said(6, 'couchybot'), { ...said(7, 'x'), user: null }]
      : []) };
  };
  const gh = client({ token: 't', repo: 'o/r', fetchImpl });
  const reviews = await gh.reviews(9);
  assert.deepEqual(independentReviews(pull(9, ['swarm/pr']), reviews).map((r) => r.id), [1, 3, 5, 6]);
  await gh.reviews(10);
  assert.deepEqual(asked.sort(), ['couchybot', 'gone', 'reader', 'writer'], 'each is asked about once, and a bot never');

  // An answer it may not read must not turn every verdict off: the command fails instead.
  const blind = client({ token: 't', repo: 'o/r', fetchImpl: async (url) => (new URL(url).pathname.includes('/collaborators/')
    ? { ok: false, status: 403, text: async () => 'Resource not accessible' }
    : { ok: true, status: 200, json: async () => (new URL(url).pathname.endsWith('/reviews') ? [said(1, 'couchybot')] : []) }) });
  await assert.rejects(() => blind.reviews(9), /403/);
});

test('a review counts when an agent marked it or another account wrote it, never a bot', () => {
  const pr = pull(9, ['swarm/pr']);
  const r = (body, login = 'owner', type = 'User') => ({ body, state: 'COMMENTED', user: { login, type }, submitted_at: ago(1), trusted: type === 'User' });
  assert.equal(independentReviews(pr, [r('Looks fine <!-- agent: codex -->')]).length, 1, 'an agent with the author\'s name: a fresh session');
  assert.equal(independentReviews(pr, [r('replying in a thread')]).length, 0, 'unmarked, same account');
  assert.equal(independentReviews(pr, [r('nit', 'cubic-dev-ai[bot]', 'Bot')]).length, 0, 'a bot');
  assert.equal(independentReviews(pr, [r('Checked. <!-- agent: grok -->')]).length, 1, 'another agent');
  assert.equal(independentReviews(pr, [r('ok', 'someone-else')]).length, 1, 'a person');
  const byBot = pull(10, ['swarm/pr'], { user: { login: 'couchy-codex[bot]', type: 'Bot' } });
  assert.equal(independentReviews(byBot, [r('Checked.', 'couchy-grok[bot]', 'Bot')]).length, 1, 'another agent\'s bot');
  assert.equal(independentReviews(byBot, [r('replying', 'couchy-codex[bot]', 'Bot')]).length, 0, 'the author\'s bot, unmarked');
  assert.equal(independentReviews(byBot, [r('Fresh look <!-- agent: codex -->', 'couchy-codex[bot]', 'Bot')]).length, 1, 'the author\'s bot, marked');
  assert.equal(independentReviews(byBot, [r('nit', 'cubic-dev-ai[bot]', 'Bot')]).length, 0, 'a review bot');
});

test('a bot login names its agent', () => {
  assert.equal(agentFromLogin('couchy-claude-2[bot]'), 'claude-2');
  assert.equal(agentFromLogin('couchy-reviewbot[bot]'), 'reviewbot');
  assert.equal(agentFromLogin('couchy-claude-2'), null);
  assert.equal(agentFromLogin('couchy-[bot]'), null);
  assert.equal(agentFromLogin('orca-couchy-reviewer[bot]'), 'orca-couchy-reviewer');
  assert.equal(agentFromLogin('orca-couchy-builder[bot]'), 'orca-couchy-builder');
  assert.equal(agentFromLogin('orca-couchy-designer[bot]'), 'orca-couchy-designer');
  assert.equal(agentFromLogin('Orca-Couchy-Reviewer[bot]'), 'orca-couchy-reviewer');
  assert.equal(agentFromLogin('orca-couchy-reviewer'), null);
  assert.equal(agentFromLogin('orca-couchy-[bot]'), null);
  assert.equal(agentFromLogin('agent-calcifer-1[bot]'), 'agent-calcifer-1');
  assert.equal(agentFromLogin('agent-calcifer-1'), null);
  assert.equal(agentFromLogin('agent-calcifer-10[bot]'), null);
  assert.equal(agentFromLogin('cubic-dev-ai[bot]'), null);
  assert.equal(agentFromLogin('dependabot[bot]'), null);
});

test('the swarm\'s own app is no agent, though its name has the agents\' prefix', () => {
  const own = { login: 'couchy-swarm[bot]', type: 'Bot' };
  assert.deepEqual(config.bots.own, ['couchy-swarm']);
  for (const login of ['couchy-swarm[bot]', 'Couchy-Swarm[bot]']) assert.equal(agentFromLogin(login), null, login);
  // Its name alone takes it out: every other app with the prefix is an agent's, as before.
  for (const [login, agent] of [['couchy-reviewer[bot]', 'reviewer'], ['couchy-builder[bot]', 'builder'], ['couchy-architect[bot]', 'architect'], ['couchy-swarm-2[bot]', 'swarm-2'], ['couchy-swarmer[bot]', 'swarmer']] as const) {
    assert.equal(agentFromLogin(login), agent, login);
  }
  // A pull request it opens is with no agent, and is a bot's all the same: see the next test.
  const opened = pull(94, [], { user: own });
  assert.deepEqual([isBotPull(opened), agentOf(opened)], [true, '']);
  assert.equal(agentOf(pull(95, [], { user: { login: 'couchy-builder[bot]', type: 'Bot' } })), 'builder');
  // Its review is no agent's, whatever it says: approved, marked with a verdict, or asking for changes.
  const pr = pull(96, ['swarm/pr'], { user: { login: 'couchy-builder[bot]', type: 'Bot' } });
  const said = (user: Untyped, state: string, body: string, h = 1) => ({ id: h, body, state, user, submitted_at: ago(h) });
  const reviewer = { login: 'couchy-reviewer[bot]', type: 'Bot' };
  for (const [state, body] of [['APPROVED', 'Approved.'], ['COMMENTED', 'Ship it. <!-- agent: swarm verdict: ok -->'], ['CHANGES_REQUESTED', 'No.']] as const) {
    const review = said(own, state, body);
    assert.equal(trustedAuthor(review), false, state);
    assert.equal(independentReviews(pr, [review]).length, 0, state);
    assert.equal(lastVerdict(pr, [review]), null, state);
    assert.equal(needsReview(pr, [review]), true, state);
    assert.equal(reviewedStatus(pr, [review]).state, 'pending', state);
  }
  // An agent's counts exactly as it did, and the app's later word changes nothing of it.
  const ok = said(reviewer, 'APPROVED', 'Looks right.', 2);
  assert.equal(trustedAuthor(ok), true);
  assert.equal(reviewedStatus(pr, [ok]).state, 'success');
  assert.equal(reviewedStatus(pr, [ok, said(own, 'CHANGES_REQUESTED', 'No.', 1)]).state, 'success');
  assert.equal(reviewedStatus(pr, [said(reviewer, 'CHANGES_REQUESTED', 'Fix it.', 2), said(own, 'APPROVED', 'Approved.', 1)]).state, 'failure');
});

test('a pull request the swarm\'s own app opened waits for an independent review, as an agent\'s does', async () => {
  const own = { login: 'couchy-swarm[bot]', type: 'Bot' };
  const said = (user: Untyped, state: string, body: string, h = 1, extra: Untyped = {}) => ({ id: 400 + h, body, state, user, submitted_at: ago(h), ...extra });
  // Ready, with no swarm/pr (a project's, marked ready by hand): held until someone independent says ok.
  const ready: Untyped = pull(98, ['scope/project'], { user: own });
  assert.deepEqual([isBotPull(ready), isSwarmPull(ready), isReviewable(ready)], [true, false, true]);
  assert.deepEqual(reviewedStatus(ready, []), { state: 'pending', description: 'Waiting for a review verdict' });
  // A draft is not held, and neither is one marked hands-off.
  assert.deepEqual([isReviewable({ ...ready, draft: true }), reviewedStatus({ ...ready, draft: true }, []).state], [false, 'success']);
  assert.equal(reviewedStatus(pull(98, ['swarm/hands-off'], { user: own }), []).state, 'success');
  // The app's own approval never releases it: marked as the job's, bare, or with an agent's verdict written in.
  const approvals = [said(own, 'APPROVED', 'The latest review verdict is `ok`.\n\n<!-- swarm: approval -->'), said(own, 'APPROVED', 'Approved.'), said(own, 'COMMENTED', 'Fine. <!-- agent: swarm verdict: ok -->')];
  for (const approval of approvals) assert.equal(reviewedStatus(ready, [approval]).state, 'pending', approval.body);
  assert.equal(reviewedStatus(ready, approvals.map((a, i) => ({ ...a, id: 410 + i }))).state, 'pending');
  // An agent's approval does, and so does the owner's; a change request holds it red.
  const agentOk = said({ login: 'couchy-reviewer[bot]', type: 'Bot' }, 'APPROVED', 'Looks right.');
  const ownerOk = said({ login: 'owner', type: 'User' }, 'APPROVED', 'Fine.', 1, { trusted: true });
  assert.equal(reviewedStatus(ready, [agentOk]).state, 'success');
  assert.equal(reviewedStatus(ready, [ownerOk]).state, 'success');
  assert.equal(reviewedStatus(ready, [said({ login: 'stranger', type: 'User' }, 'APPROVED', 'LGTM')]).state, 'pending', 'an outsider');
  assert.equal(reviewedStatus(ready, [said({ login: 'couchy-reviewer[bot]', type: 'Bot' }, 'CHANGES_REQUESTED', 'Fix it.')]).state, 'failure');
  // The job says the same: pending with only the app's word, green once an agent approved.
  const held = fake({ pulls: [ready], reviews: { 98: [approvals[1]] } });
  assert.match((await status(held, ready)).line, /^#98: pending \(Waiting for a review verdict\)/);
  const passed = fake({ pulls: [ready], reviews: { 98: [approvals[1], { ...agentOk, commit_id: 'sha98' }] } });
  assert.match((await status(passed, ready)).line, /^#98: success /);
  const draft = { ...ready, draft: true };
  assert.match((await status(fake({ pulls: [draft], reviews: {} }), draft)).line, /^#98: success /);
});

test('reviewed status: REVIEWED_CREATOR matches its app\'s status whatever the case, with or without [bot]', async () => {
  const pr = pull(41, ['swarm/pr']);
  const reviews = [verdict('ok')];
  const mine = { ...reviewedStatus(pr, reviews), context: 'reviewed', creator: { login: 'couchy-swarm[bot]' } };
  for (const creator of ['couchy-swarm[bot]', 'Couchy-Swarm[bot]', 'couchy-swarm', ' couchy-swarm[bot] ']) {
    const gh = fake({ pulls: [pr], reviews: { 41: reviews }, statuses: { sha41: [mine] } });
    assert.match(await report(gh, pr, { creator }), /unchanged/, creator);
    assert.ok(!gh.log.some((l: string) => l.startsWith('status')), creator);
  }
  const other = fake({ pulls: [pr], reviews: { 41: reviews }, statuses: { sha41: [mine] } });
  assert.doesNotMatch(await report(other, pr, { creator: 'couchy-swarm-ops[bot]' }), /unchanged/);
});

test('jobs/reviewed.ts keeps its own app\'s approval apart from an agent\'s', async () => {
  const pr: Untyped = pull(97, ['swarm/pr'], { user: { login: 'couchy-builder[bot]', type: 'Bot' } });
  const own = { login: 'couchy-swarm[bot]', type: 'Bot' };
  // An approval of the app's that lost its marker passes nothing, and is not dismissed as an agent's change request would be.
  const bare = { id: 301, body: 'Approved.', state: 'APPROVED', user: own, submitted_at: ago(2) };
  const alone = fake({ pulls: [pr], reviews: { 97: [bare] } });
  assert.match((await status(alone, pr)).line, /^#97: pending /);
  assert.deepEqual(alone.log.filter((l: string) => l.startsWith('review') || l.startsWith('dismiss')), []);
  // An agent's ok passes it, as before.
  const agentOk = { id: 302, body: 'Looks right.', state: 'APPROVED', user: { login: 'couchy-reviewer[bot]', type: 'Bot' }, submitted_at: ago(1), commit_id: 'sha97' };
  const passed = fake({ pulls: [pr], reviews: { 97: [bare, agentOk] } });
  assert.match((await status(passed, pr)).line, /^#97: success /);
  // The app's change request is not an agent's to dismiss once a later verdict is ok.
  const asked = { id: 303, body: 'No.', state: 'CHANGES_REQUESTED', user: own, submitted_at: ago(3) };
  const kept = fake({ pulls: [pr], reviews: { 97: [asked, agentOk] } });
  await status(kept, pr);
  assert.deepEqual(kept.log.filter((l: string) => l.startsWith('dismiss')), []);
});

test('changes requested stop counting once the author pushes', () => {
  const pr = pull(9, ['swarm/pr']);
  const reviews = [{ body: '<!-- agent: grok -->', state: 'CHANGES_REQUESTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(3) }].map(by);
  assert.deepEqual(fixReasons(pr, { reviews, pushedAt: ago(5) }), ['changes requested']);
  assert.deepEqual(fixReasons(pr, { reviews, pushedAt: ago(1) }), []);
  assert.deepEqual(
    fixReasons(pull(9, ['swarm/pr', 'conflicts-with-main']), { checks: [{ name: 'check', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }] }),
    ['conflicts with main', 'failed checks: check'],
  );
  // A PR into a project's branch conflicts with that branch, and says so. The project's own PR conflicts with main.
  const conflicts = (extra) => pull(9, ['swarm/pr', 'conflicts-with-main'], extra);
  assert.deepEqual(fixReasons(conflicts({ base: { ref: 'project/P-COU-7/abc' } })), ['conflicts with project/P-COU-7/abc']);
  assert.equal(whyNotMerge(conflicts({ base: { ref: 'project/P-COU-7/abc' } }), { reviews: [{ body: '<!-- agent: grok verdict: ok -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(1) }].map(by) })?.why, 'conflicts with project/P-COU-7/abc');
  assert.deepEqual(fixReasons(conflicts({ head: { sha: 'sha9', ref: 'project/P-COU-7/abc' }, base: { ref: 'main' } })), ['conflicts with main']);
});

test('a held PR is not fix work, except for a changes verdict on one held with swarm/hold', () => {
  const checks = [{ name: 'smoke', conclusion: 'failure' }];
  const reviews = [{ body: '<!-- agent: grok verdict: changes -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(1) }].map(by);
  const held = (label) => pull(9, ['swarm/pr', 'conflicts-with-main', label]);
  // Waiting on a person: nothing moves until the label comes off.
  assert.deepEqual(fixReasons(held('swarm/needs-human'), { checks, reviews, pushedAt: ago(2) }), []);
  // Waiting on something else to land: a red check or a conflict is expected
  // until it does, but a reviewer's changes are about this PR's own code.
  assert.deepEqual(fixReasons(held('swarm/hold'), { checks }), []);
  assert.deepEqual(fixReasons(held('swarm/hold'), { checks, reviews, pushedAt: ago(2) }), ['changes requested']);
});

test('claim: taken, won, and lost to a simultaneous claim', async () => {
  let gh = fake({ issues: [issue(1, ['couchy-ux/approved', 'swarm/agent/codex'])] });
  assert.equal(await claim(gh, 1, 'grok'), false);
  assert.deepEqual(gh.log, [], 'a held issue is not touched');

  gh = fake({ issues: [issue(1)] });
  assert.equal(await claim(gh, 1, 'grok'), true);

  // Codex labels it between Grok's look and Grok's label.
  gh = fake({ issues: [issue(1)], onAdd: (i) => i.labels.some((l) => l.name === 'swarm/agent/codex') || i.labels.push({ name: 'swarm/agent/codex' }) });
  assert.equal(await claim(gh, 1, 'grok'), false);
  assert.deepEqual(gh.log, ['add 1 swarm/agent/grok', 'remove 1 swarm/agent/grok']);
  gh = fake({ issues: [issue(1)], onAdd: (i) => i.labels.some((l) => l.name === 'swarm/agent/grok') || i.labels.push({ name: 'swarm/agent/grok' }) });
  assert.equal(await claim(gh, 1, 'codex'), true, 'the winner of the same race keeps its label');

  // A draft is its work item's work in progress: while another agent holds the item, the draft's lock is lost and comes back off.
  const draftFor = (labels) => fake({ issues: [issue(1, labels)], pulls: [pull(20, ['swarm/pr'], { draft: true, body: 'Closes #1' })] });
  gh = draftFor(['couchy-ux/approved', 'swarm/agent/grok']);
  assert.equal(await claim(gh, 20, 'codex'), false);
  assert.deepEqual(gh.log, ['add 20 swarm/agent/codex', 'remove 20 swarm/agent/codex']);
  assert.equal(await claim(draftFor(['couchy-ux/approved', 'swarm/agent/codex']), 20, 'codex'), true, 'my own lock on the item is no one else\'s');
  assert.equal(await claim(draftFor(['couchy-ux/approved']), 20, 'codex'), true);
  // A PR that is no draft is its author's turn or a reviewer's, whoever is on the item: fix and review are unchanged.
  gh = fake({ issues: [issue(1, ['couchy-ux/approved', 'swarm/agent/grok'])], pulls: [pull(20, ['swarm/pr'], { body: 'Closes #1' })] });
  assert.equal(await claim(gh, 20, 'codex'), true);
});

test('next: a label is a lock on work in progress, and any agent carries the swarm\'s work on', async () => {
  const a = pull(20, ['swarm/pr'], { body: 'Closes #1' });
  const b = pull(21, ['swarm/pr'], { body: 'Closes #2' });
  const issues = () => [issue(1), issue(2), issue(3), issue(4)];
  const failing = { sha20: [{ name: 'check', conclusion: 'failure' }] };
  const rev = (v, h = 0) => [{ body: `<!-- agent: grok${v ? ` verdict: ${v}` : ''} -->`, state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(h) }].map(by);

  // A red PR nobody is on is anyone's to fix, and the fixer locks it.
  let gh = fake({ issues: issues(), pulls: structuredClone([a, b]), checks: failing });
  let job = await next(gh, { me: 'grok' });
  assert.deepEqual([job.job, job.pull, job.lock, job.claimed], ['fix', 20, 20, true]);
  assert.deepEqual(gh.log, ['add 20 swarm/agent/grok']);
  // While grok is on it, codex leaves it alone, reviews included, and takes the next thing.
  job = await next(gh, { me: 'codex' });
  assert.deepEqual([job.job, job.pull], ['review', 21]);
  // Grok's tick died: its next tick picks the same PR back up.
  job = await next(gh, { me: 'grok' });
  assert.deepEqual([job.job, job.pull], ['fix', 20]);

  // A changes verdict is work for whoever ticks; once pushed, it is a review again.
  job = await next(fake({ issues: issues(), pulls: [a], reviews: { 20: rev('changes', 0.5) } }), { me: 'claude-2' });
  assert.deepEqual([job.job, job.reasons], ['fix', ['changes requested']]);
  job = await next(fake({ issues: issues(), pulls: [a], reviews: { 20: rev('changes', 3) } }), { me: 'claude-2' });
  assert.deepEqual([job.job, job.pull], ['review', 20], 'pushed since the changes verdict');
  // Never the PR this session pushed to.
  job = await next(fake({ issues: [], pulls: [a] }), { me: 'codex', wrote: new Set([20]) });
  assert.equal(job.job, 'none');

  // A review that says ok: turn on auto-merge, unless it is on, held, or red.
  const ok = { 20: rev(null), 21: rev('ok') };
  job = await next(fake({ issues: [], pulls: [a, b], reviews: ok }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull], ['merge', 21]);
  for (const label of ['swarm/needs-human', 'swarm/hold']) {
    job = await next(fake({ issues: [], pulls: [a, pull(21, ['swarm/pr', label], { body: 'Closes #2' })], reviews: ok }), { me: 'codex' });
    assert.equal(job.job, 'none', `${label} holds the merge`);
  }
  // A held PR's red check is not a fix job. It still gets its review.
  for (const label of ['swarm/needs-human', 'swarm/hold']) {
    job = await next(fake({ issues: [], pulls: [pull(20, ['swarm/pr', label], { body: 'Closes #1' })], checks: failing }), { me: 'codex' });
    assert.deepEqual([job.job, job.pull], ['review', 20], `${label} is not offered as a fix`);
    job = await next(fake({ issues: [], pulls: [pull(20, ['swarm/pr', label], { body: 'Closes #1' })], checks: failing, reviews: { 20: rev('ok') } }), { me: 'codex' });
    assert.equal(job.job, 'none', `${label}, once reviewed, is no job at all`);
  }
  // A failed check is work, not a merge.
  job = await next(fake({ issues: [], pulls: [b], reviews: ok, checks: { sha21: [{ name: 'check', conclusion: 'failure' }] } }), { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.claimed], ['fix', undefined]);

  const merging = { ...b, auto_merge: { merge_method: 'squash' } };
  // Auto-merge already on, and then something holds the PR: take it off.
  for (const [label, why] of [['swarm/needs-human', /needs-human/], ['swarm/hold', /swarm\/hold/]]) {
    job = await next(fake({ issues: [], pulls: [a, { ...merging, labels: [...merging.labels, { name: label }] }], reviews: ok }), { me: 'codex' });
    assert.deepEqual([job.job, job.pull], ['hold', 21]);
    assert.match(job.why, why as RegExp);
  }

  // A draft nobody is on is carried on before a new issue is started, whoever opened it.
  const draft = pull(22, ['swarm/pr'], { body: 'Part of #3', draft: true, head: { sha: 'sha22', ref: 'codex/3-part-1' } });
  gh = fake({ issues: issues(), pulls: [draft] });
  job = await next(gh, { me: 'grok' });
  assert.deepEqual([job.job, job.pull, job.issue, job.branch, job.resumed], ['implement', 22, 3, 'codex/3-part-1', true]);
  assert.deepEqual(gh.log, ['add 22 swarm/agent/grok']);
  // With grok on the draft, the next agent starts something new; #3 is in progress there, so not that.
  job = await next(gh, { me: 'codex' });
  assert.deepEqual([job.job, job.issue], ['implement', 1]);

  // New issues: the blocked one is skipped, a locked one is somebody's, --look claims nothing.
  gh = fake({ issues: [issue(1, ['couchy-ux/approved', 'swarm/agent/grok']), issue(3), issue(4)], blockers: { 3: ['#77'] } });
  job = await next(gh, { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.issue, job.lock, job.claimed], ['implement', 4, 4, undefined]);
  assert.deepEqual(gh.log, []);
  job = await next(gh, { me: 'codex' });
  assert.deepEqual(gh.log, ['add 4 swarm/agent/codex']);
  job = await next(gh, { me: 'codex' });
  assert.deepEqual([job.issue, job.resumed], [4, true], 'my lock with no PR yet is picked back up');
  // Nothing limits how many issues one name has open PRs for.
  const many = [pull(30, ['swarm/pr'], { body: 'Closes #1' }), pull(31, ['swarm/pr'], { body: 'Closes #2' }), pull(32, ['swarm/pr'], { body: 'Closes #3' })];
  const seen = Object.fromEntries([30, 31, 32].map((n) => [n, rev(null)]));
  job = await next(fake({ issues: issues(), pulls: many, reviews: seen }), { me: 'codex' });
  assert.deepEqual([job.job, job.issue], ['implement', 4]);

  // A person's PR is nobody's job.
  job = await next(fake({ issues: [], pulls: [pull(40, [], {}), pull(41, ['swarm/pr'])] }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull], ['review', 41]);
  assert.equal(isSwarmPull(pull(40, [])), false);

  // The end of a job or a tick: my lock comes off everything.
  gh = fake({ issues: [issue(1, ['couchy-ux/approved', 'swarm/agent/codex']), issue(2, ['couchy-ux/approved', 'swarm/agent/grok'])], pulls: [pull(50, ['swarm/pr', 'swarm/agent/codex'])] });
  assert.deepEqual(await releaseAll(gh, 'codex'), [{ number: 1, type: 'issue', title: 'Issue 1' }, { number: 50, type: 'pull', title: 'PR 50' }]);
  assert.deepEqual(gh.log, ['remove 1 swarm/agent/codex', 'remove 50 swarm/agent/codex']);
});

test('a lock on a pull request that has merged comes off: at the end of the tick, else by the sweep', async () => {
  const merged = (n, agent) => pull(n, ['swarm/pr', `swarm/agent/${agent}`], { state: 'closed', merged_at: ago(200) });
  const gh = fake({ pulls: [pull(50, ['swarm/pr', 'swarm/agent/codex'])], closedPulls: [merged(48, 'codex'), merged(49, 'grok')] });
  assert.deepEqual((await releaseAll(gh, 'codex')).map((i) => i.number), [50, 48]);
  assert.deepEqual(gh.log, ['remove 50 swarm/agent/codex', 'remove 48 swarm/agent/codex'], "another agent's lock is its own to take off");

  // Its run died before that: no event says when the lock went on, and none is needed.
  const { fixed, locks } = await sweep(gh, { now: NOW, limits: LIMITS });
  assert.ok(gh.log.includes('remove 49 swarm/agent/grok'), gh.log.join());
  assert.ok(fixed.includes("#49: closed with grok's lock on; removed."), fixed.join());
  assert.equal(locks.some((l) => l.number === 49), false);
});

test('sweep: a lock with no event saying when it went on counts from when its item was made', async () => {
  // Linear folds a label added in an item's first moments into its creation: a sub-issue an agent
  // creates and claims at once has a lock and no "labeled" event. That is not a lock older than any tick.
  const gh = fake({
    issues: [
      issue(1, ['couchy-ux/approved', 'swarm/agent/claude-1'], { created_at: ago(1 / 60) }), // made and claimed a minute ago
      issue(2, ['couchy-ux/approved', 'swarm/agent/builder-1'], { created_at: ago(1.4) }), // 84 minutes ago: within a tick
      issue(3, ['couchy-ux/approved', 'swarm/agent/grok'], { created_at: ago(3) }), // older than a lock may be
      issue(4, ['couchy-ux/approved', 'swarm/agent/codex'], { created_at: ago(100) }), // an old item, locked 10 minutes ago
    ],
    pulls: [pull(50, ['swarm/pr', 'swarm/agent/claude-2'], { created_at: ago(0.1), draft: true })], // opened and locked just now
    events: { 4: [{ event: 'labeled', label: { name: 'swarm/agent/codex' }, created_at: ago(1 / 6) }] },
  });
  const result = await sweep(gh, { now: NOW, limits: LIMITS });
  assert.deepEqual(gh.log, ['remove 3 swarm/agent/grok'], gh.log.join());
  assert.deepEqual(result.fixed, ["#3: grok's lock had been on for over 90 minutes; removed."]);
  assert.deepEqual(result.fixedCounts, { lock_lapsed: 1, lock_doubled: 0 });
  assert.deepEqual(Object.fromEntries(result.locks.map((l) => [`${l.type}:${l.number}:${l.agent}`, l.since])), {
    'issue:1:claude-1': ago(1 / 60), 'issue:2:builder-1': ago(1.4), 'issue:4:codex': ago(1 / 6), 'pull:50:claude-2': ago(0.1),
  }, 'an event wins over the item\'s age; with none, the lock is as old as the item');
});

test('sweep: takes off locks that outlived a tick, settles doubled ones, reports the rest', async () => {
  const labeled = (name, h) => ({ event: 'labeled', label: { name }, created_at: ago(h) });
  const gh = fake({
    issues: [
      issue(1, ['couchy-ux/approved', 'swarm/agent/grok']), // lapsed
      issue(2, ['couchy-ux/approved', 'swarm/agent/grok', 'swarm/agent/codex']), // doubled, has a PR
      issue(3, ['couchy-ux/approved', 'swarm/agent/claude']), // fresh
      issue(4, undefined, { updated_at: ago(5) }), // ready too long
      issue(5, undefined, { updated_at: ago(1) }), // ready, but only just
      issue(7, ['swarm/needs-human']),
      issue(90, ['swarm/desk'], { title: 'Agent desk', body: '<!-- agent-desk-state: ["ready:4"] -->' }),
    ],
    pulls: [
      pull(30, ['swarm/pr'], { body: 'Closes #2', created_at: ago(9) }), // unreviewed
      pull(31, ['swarm/pr'], { created_at: ago(9) }), // red and stale
      pull(32, ['swarm/pr'], { created_at: ago(1) }), // new
      pull(33, ['swarm/pr', 'swarm/hold'], { created_at: ago(1), auto_merge: {} }), // held, yet set to merge
      pull(34, ['swarm/pr', 'swarm/hold'], { created_at: ago(30) }), // held for too long
      pull(35, ['swarm/agent/grok'], { created_at: ago(1), draft: true }), // an old lock, and not yet marked the swarm's
      pull(36, ['swarm/pr'], { created_at: ago(9), draft: true }), // a draft nobody is on
    ],
    events: {
      1: [labeled('swarm/agent/grok', 8)], 2: [labeled('swarm/agent/grok', 0.5), labeled('swarm/agent/codex', 0.5)], 3: [labeled('swarm/agent/claude', 1)],
      35: [labeled('swarm/agent/grok', 3)],
      33: [labeled('swarm/hold', 1)], 34: [labeled('swarm/hold', 30)],
    },
    checks: { sha31: [{ name: 'check', conclusion: 'failure', completed_at: ago(3) }] },
    pushed: { sha31: ago(4), sha36: ago(8) },
    comments: { 90: [
      { id: 1, body: '<!-- agent-heartbeat: grok/1 -->', updated_at: ago(20) },
      { id: 2, body: '<!-- agent-heartbeat: codex/1 -->', updated_at: ago(1) },
    ] },
  });
  const result = await sweep(gh, { now: NOW, limits: LIMITS });
  // #35 is marked the swarm's before its lock comes off; lapsed locks go without a comment.
  assert.deepEqual(gh.log, ['add 35 swarm/pr', 'remove 1 swarm/agent/grok', 'remove 35 swarm/agent/grok', 'remove 2 swarm/agent/grok']);
  assert.equal(result.fixed.length, 3);
  assert.deepEqual((await gh.issue(35)).labels.map((l) => l.name), ['swarm/pr']);
  // #1 was only just released, so it is not yet "waiting".
  assert.deepEqual(result.overdue.map((o) => o.key).sort(), ['draft:36', 'fix:31', 'held:33', 'hold:34', 'human:7', 'quiet:grok/1', 'ready:4', 'review:30', 'review:34']);

  await writeDesk(gh, { ...result, now: NOW });
  const posted = gh.log.slice(4);
  assert.deepEqual(posted, ['edit 90', 'comment 90']);
  const desk = await gh.issue(90);
  assert.match(desk.body, /### Needs you\n\n- #7 Issue 7/);
  assert.match(desk.body, /agent-desk-state: \["draft:36","fix:31","held:33","hold:34","human:7","quiet:grok\/1","ready:4","review:30","review:34"\]/);

  const by = (rows) => Object.fromEntries(rows.map((r) => [r.number, r]));
  assert.equal(by(result.pulls)[36].state, 'draft');
  assert.equal(by(result.pulls)[33].state, 'hold');
  assert.equal(by(result.pulls)[31].state, 'needs_work');
  assert.equal(by(result.pulls)[30].state, 'needs_review');
  assert.equal(by(result.pulls)[30].agent, '');
  assert.deepEqual(by(result.issues)[3], { number: 3, state: 'locked', agent: 'claude' });
  assert.equal(by(result.issues)[4].state, 'claimable');
  assert.deepEqual(result.locks.map((l) => `${l.type}:${l.number}:${l.agent}`).sort(), ['issue:2:codex', 'issue:3:claude']);
  assert.deepEqual(result.heartbeats.map((h) => h.agent).sort(), ['codex/1', 'grok/1']);
  assert.deepEqual(result.fixedCounts, { lock_lapsed: 2, lock_doubled: 1 });
  assert.deepEqual(result.labelled.needsHuman, [{ number: 7, type: 'issue', agent: '' }]);
  assert.deepEqual(result.labelled.hold.map((h) => h.number).sort(), [33, 34]);
  const fix = result.overdue.find((o) => o.key === 'fix:31');
  assert.deepEqual([fix.kind, fix.number, fix.since], ['fix', 31, ago(3)]);
  const quiet = result.overdue.find((o) => o.key === 'quiet:grok/1');
  assert.deepEqual([quiet.number, quiet.agent], [null, 'grok/1']);
});

test('sweep: only work in focus is waiting for an agent; Needs you says what each item holds up', async () => {
  const issues = [
    issue(1, ['couchy-ux/approved']), // ready for days, but outside focus
    issue(2), // ready for days, in focus
    issue(5, ['swarm/needs-human'], { body: 'Which one?' }),
    issue(6, undefined, { body: 'Blocked by #5.' }),
    issue(7, ['couchy-ux/approved'], { body: 'Blocked by #6.' }),
    issue(8, ['swarm/needs-human']),
  ];
  const { overdue } = await sweep(fake({ issues, blockers: { 6: [5], 7: [6] }, blocking: { 8: [1] } }), { now: NOW, limits: LIMITS });
  const lines = (section) => overdue.filter((o) => o.section === section).map((o) => o.line);
  assert.deepEqual(lines('Waiting for an agent').map((l) => l.split(' ')[0]), ['#2'], '#1 is ready too, but outside focus');
  assert.deepEqual(lines('Needs you'), [
    '#5 Issue 5. Holds up #6 (in focus), and 1 more further down.',
    '#8 Issue 8. Holds up #1.',
  ]);
  // A code host's own issue has no `stage`, and its label still says what it holds up.
  const { stage: _, ...hosted } = issue(5, ['swarm/needs-human']);
  const host = await sweep(fake({ issues: [hosted, issue(6, undefined, { body: 'Blocked by #5.' })], blockers: { 6: [5] } }), { now: NOW, limits: LIMITS });
  assert.deepEqual(host.overdue.filter((o) => o.section === 'Needs you').map((o) => o.line), ['#5 Issue 5. Holds up #6 (in focus).']);
  // swarm/blocked follows the blockers: on while one is open, off once none is or the item closes.
  const tagged = [issue(30), issue(31, ['couchy-ux/approved', 'swarm/blocked']), issue(32, ['couchy-ux/approved', 'swarm/blocked'])];
  const done = issue(33, ['area/app', 'swarm/blocked'], { state: 'closed', stage: 'completed' });
  const gh = fake({ issues: tagged, closed: [done], blockers: { 30: ['#9'], 31: ['#9'] } });
  await sweep(gh, { now: NOW, limits: LIMITS });
  assert.deepEqual(gh.log.filter((l) => l.includes('swarm/blocked')), ['add 30 swarm/blocked', 'remove 32 swarm/blocked', 'remove 33 swarm/blocked']);
  // Merged work waiting for the owner's QA is on the desk too.
  const withQA = await sweep(fake({ qa: [issue(9, ['area/app'], { stage: 'qa', state: 'closed', updated_at: ago(3) })] }), { now: NOW, limits: LIMITS });
  assert.deepEqual(withQA.overdue.filter((o) => o.section === 'Waiting for your review').map((o) => [o.line, o.since]), [['#9 Issue 9', ago(3)]]);
});

test('sweep: an agent with several heartbeat comments is listed once, by its newest', async () => {
  const comments = (...hours) => ({ 90: hours.map(([agent, h], i) => ({ id: i + 1, body: `<!-- agent-heartbeat: ${agent} -->`, updated_at: ago(h) })) });
  const desk = issue(90, ['swarm/desk']);
  const stale = await sweep(fake({ issues: [desk], comments: comments(['grok', 30], ['grok', 12], ['grok', 20]) }), { now: NOW, limits: LIMITS });
  const quiet = stale.overdue.filter((o) => o.kind === 'quiet');
  assert.deepEqual(quiet.map((o) => [o.key, o.since]), [['quiet:grok', ago(12)]]);
  assert.match(quiet[0].line, /last ticked 12 hours ago/);
  // A fresh comment beside stale ones means the agent is ticking.
  const ticking = await sweep(fake({ issues: [desk], comments: comments(['grok', 30], ['grok', 1]) }), { now: NOW, limits: LIMITS });
  assert.deepEqual(ticking.overdue.filter((o) => o.kind === 'quiet'), []);
});

test('counters: a newly labelled item adds one; the first run only records', () => {
  const now = { needsHuman: [{ number: 7, type: 'issue', agent: 'claude' }], hold: [{ number: 34, agent: '' }] };
  const first = countLabelled(readCounters('no marker here'), now);
  assert.deepEqual(first, { needsHuman: {}, hold: {}, labelled: { needsHuman: [7], hold: [34] } });
  const second = countLabelled(readCounters(deskBody([], NOW, first)), {
    needsHuman: [...now.needsHuman, { number: 9, type: 'pull', agent: 'codex' }], hold: [],
  });
  assert.deepEqual(second.needsHuman, { 'pull|codex': 1 });
  assert.deepEqual(second.labelled, { needsHuman: [7, 9], hold: [] });
  // #34 comes back on hold: counted again.
  const third = countLabelled(readCounters(deskBody([], NOW, second)), { needsHuman: now.needsHuman, hold: now.hold });
  assert.deepEqual(third.hold, { '': 1 });
  assert.equal(readCounters('<!-- swarm-counters: {oops -->').fresh, true);
});

test('counters: a work item in Needs Human, stored by its key, keeps the totals counting', () => {
  // COU-1166: a key among the stored items read back as a broken marker, so every run started from zero.
  const now = { needsHuman: [{ number: 'COU-12', type: 'issue', agent: 'codex' }, { number: 40, type: 'pull', agent: 'grok' }], hold: [] };
  const first = countLabelled(readCounters(''), now);
  assert.deepEqual(first.labelled.needsHuman, [40, 'COU-12'], 'numbers first, then keys');
  const stored = readCounters(deskBody([], NOW, { ...first, needsHuman: { 'pull|grok': 2 } }));
  assert.equal(stored.fresh, false);
  assert.deepEqual(stored.needsHuman, { 'pull|grok': 2 }, 'the totals come back as written');
  const second = countLabelled(stored, { ...now, needsHuman: [...now.needsHuman, { number: 41, type: 'pull', agent: 'grok' }] });
  assert.deepEqual(second.needsHuman, { 'pull|grok': 3 }, 'only #41 is new');
  assert.deepEqual(second.labelled.needsHuman, [40, 41, 'COU-12']);
});

test('desk: comments can be turned off; the body still carries state and counters', async () => {
  const gh = fake({ issues: [issue(90, ['swarm/desk'], { body: '' })] });
  const overdue = [{ section: 'Needs you', key: 'human:7', line: '#7 x' }];
  const counters = await writeDesk(gh, { desk: await gh.issue(90), overdue, fixed: ['f'], labelled: { needsHuman: [], hold: [] }, now: NOW, comments: false });
  assert.deepEqual(gh.log, ['edit 90']);
  assert.match((await gh.issue(90)).body, /agent-desk-state: \["human:7"\] -->\n<!-- swarm-counters: /);
  assert.deepEqual(counters.labelled, { needsHuman: [], hold: [] });
});

test('desk: created on the first run with a counters marker', async () => {
  const gh = fake();
  await writeDesk(gh, { desk: null, overdue: [], fixed: [], labelled: { needsHuman: [], hold: [] }, now: NOW });
  assert.match((await gh.issue(999)).body, /swarm-counters: /);
});

test('sweep metrics: one series per item, limits in seconds', () => {
  const reg = registry();
  sweepMetrics(reg, {
    result: {
      pulls: [{ number: 30, state: 'needs_review', agent: '' }], issues: [{ number: 3, state: 'locked', agent: 'claude' }],
      locks: [{ number: 3, agent: 'claude', type: 'issue', since: ago(1) }], heartbeats: [{ agent: 'grok/1', at: ago(20) }],
      overdue: [{ kind: 'quiet', number: null, agent: 'grok/1', since: ago(20) }, { kind: 'human', number: 6, agent: '', since: null }],
      fixedCounts: { lock_lapsed: 2, lock_doubled: 1 },
    },
    counters: { needsHuman: { 'issue|claude': 3 }, hold: {} }, migrated: 0, limits: LIMITS, now: NOW, startedAt: NOW - 4000, rateLimit: 4321,
  });
  const out = reg.render();
  assert.match(out, /swarm_pulls\{number="30",state="needs_review",agent=""\} 1\n/);
  assert.match(out, /swarm_lock_age_seconds\{number="3",agent="claude",type="issue"\} 3600\n/);
  assert.match(out, /swarm_overdue_age_seconds\{number="",kind="quiet",agent="grok\/1"\} 72000\n/);
  assert.match(out, /swarm_overdue_age_seconds\{number="6",kind="human",agent=""\} 0\n/);
  assert.match(out, /swarm_limit_seconds\{limit="claim"\} 5400\n/);
  assert.match(out, /swarm_limit_seconds\{limit="heartbeat"\} 28800\n/);
  assert.match(out, /swarm_sweep_fixed\{action="label_migrated"\} 0\n/);
  assert.match(out, /swarm_needs_human_total\{type="issue",agent="claude"\} 3\n/);
  assert.match(out, /swarm_hold_total\{agent=""\} 0\n/);
  assert.match(out, /swarm_job_duration_seconds 4\n/);
  assert.match(out, /swarm_github_rate_limit_remaining 4321\n/);
});

test('sweep metrics: an agent with several heartbeat comments reports its newest', () => {
  const reg = registry();
  sweepMetrics(reg, {
    result: {
      pulls: [], issues: [], locks: [], overdue: [], fixedCounts: { lock_lapsed: 0, lock_doubled: 0 },
      heartbeats: [{ agent: 'grok', at: ago(16) }, { agent: 'grok', at: ago(8) }, { agent: 'grok', at: ago(14) }],
    },
    counters: { needsHuman: {}, hold: {} }, limits: LIMITS, now: NOW,
  });
  assert.match(reg.render(), new RegExp(`swarm_agent_last_tick_timestamp_seconds\\{agent="grok"\\} ${(NOW - 8 * 3_600_000) / 1000}\\n`));
});

test('sweep metrics: each agent seen in a run has its counters, at 0 until it is counted', () => {
  // increase() reads nothing from a series that is born at 1, so the 0 has to be there first.
  const reg = registry();
  sweepMetrics(reg, {
    result: {
      pulls: [{ number: 30, state: 'needs_review', agent: 'codex' }], issues: [], locks: [{ number: 3, agent: 'claude', type: 'issue', since: ago(1) }],
      heartbeats: [], overdue: [], fixedCounts: { lock_lapsed: 0, lock_doubled: 0 },
    },
    counters: { needsHuman: { 'issue|claude': 3 }, hold: {} }, limits: LIMITS, now: NOW,
  });
  const out = reg.render();
  assert.match(out, /swarm_needs_human_total\{type="issue",agent="claude"\} 3\n/);
  assert.match(out, /swarm_needs_human_total\{type="pull",agent="claude"\} 0\n/);
  assert.match(out, /swarm_needs_human_total\{type="pull",agent="codex"\} 0\n/);
  assert.match(out, /swarm_needs_human_total\{type="issue",agent=""\} 0\n/);
  assert.match(out, /swarm_hold_total\{agent="codex"\} 0\n/);
});

test('counters: a marker of the wrong shape is a fresh start', () => {
  const marker = (c) => `<!-- swarm-counters: ${JSON.stringify(c)} -->`;
  const ok = { needsHuman: { 'issue|claude': 3 }, hold: {}, labelled: { needsHuman: [7], hold: [] } };
  assert.equal(readCounters(marker(ok)).fresh, false);
  assert.equal(readCounters(marker({ ...ok, hold: 'ab' })).fresh, true);
  assert.equal(readCounters(marker({ ...ok, needsHuman: { 'issue|claude': '3' } })).fresh, true);
  assert.equal(readCounters(marker({ ...ok, labelled: { needsHuman: 'x', hold: [] } })).fresh, true);
  assert.equal(readCounters(marker({ ...ok, labelled: { needsHuman: ['not a key'], hold: [] } })).fresh, true);
});

test('desk: with comments off, the body does not promise one', () => {
  assert.match(deskBody([], NOW), /A comment is added once/);
  const quiet = deskBody([], NOW, undefined, { comments: false });
  assert.doesNotMatch(quiet, /A comment is added/);
  assert.match(quiet, /heartbeats/);
});

test('client: remembers the rate limit left', async () => {
  const gh = client({ token: 't', repo: 'a/b', fetchImpl: async () => ({ ok: true, status: 200, json: async () => [], headers: new Headers({ 'x-ratelimit-remaining': '4999' }) }) });
  assert.equal(gh.rateLimitRemaining(), null);
  await gh.labels();
  assert.equal(gh.rateLimitRemaining(), 4999);
});

test('reviewed: status returns the state it posted', async () => {
  const gh = fake({ pulls: [pull(40, ['swarm/pr'])] });
  const { line, state } = await status(gh, (await gh.openPulls())[0]);
  assert.equal(state, 'pending');
  assert.match(line, /^#40: pending/);
});

test('pullState: first match wins', () => {
  const ctx = { reviews: [], checks: [], pushedAt: ago(1), gated: false };
  assert.equal(pullState(pull(1, ['swarm/pr', 'swarm/hold'], { draft: true }), ctx), 'draft');
  assert.equal(pullState(pull(1, ['swarm/pr', 'swarm/hold', 'swarm/needs-human']), ctx), 'needs_human');
  assert.equal(pullState(pull(1, ['swarm/pr', 'swarm/hold']), ctx), 'hold');
  assert.equal(pullState(pull(1, ['swarm/pr', 'conflicts-with-main']), ctx), 'needs_work');
  assert.equal(agentOf(pull(1, ['swarm/pr'], { user: { login: 'couchy-codex[bot]' } })), 'codex');
  assert.equal(agentOf(pull(1, ['swarm/pr'])), '');
});

test('desk: nothing new means no comment; an empty desk says so', async () => {
  const overdue = [{ section: 'Needs you', key: 'human:7', line: '#7 x' }];
  const gh = fake({ issues: [issue(90, ['swarm/desk'], { body: deskBody(overdue, NOW) })] });
  await writeDesk(gh, { desk: await gh.issue(90), overdue, fixed: [], now: NOW });
  assert.deepEqual(gh.log, ['edit 90']);
  assert.match(deskBody([], NOW), /Nothing is overdue\./);
  const fresh = fake();
  await writeDesk(fresh, { desk: null, overdue, fixed: [], now: NOW });
  assert.deepEqual(fresh.log, ['create Agent desk', 'comment 999']);
});

test('desk: comments only for what waits on the owner, and not again for an item back within a day', async () => {
  const human = { section: 'Needs you', key: 'human:7', line: '#7 x' };
  const ready = { section: 'Waiting for an agent', key: 'ready:4', line: '#4 ready' };
  const gh = fake({ issues: [issue(90, ['swarm/desk'], { body: '' })] });
  const run = async (overdue, hours) => {
    gh.log.length = 0;
    await writeDesk(gh, { desk: await gh.issue(90), overdue, fixed: [], now: NOW + hours * 3600_000 });
    return gh.log;
  };
  assert.deepEqual(await run([ready], 0), ['edit 90'], 'the ready queue is listed, not announced');
  assert.deepEqual(await run([human, ready], 1), ['edit 90', 'comment 90']);
  assert.doesNotMatch((await gh.comments(90)).at(-1).body, /#4/);
  assert.deepEqual(await run([], 2), ['edit 90']);
  assert.deepEqual(await run([human], 3), ['edit 90'], 'off the desk for a run: still remembered');
  assert.deepEqual(await run([], 4), ['edit 90']);
  assert.deepEqual(await run([human], 28), ['edit 90', 'comment 90'], 'gone for over a day: new again');
});

test('desk: merged work in Review is listed, not announced', async () => {
  const qa = { section: 'Waiting for your review', key: 'qa:5', line: '#5 merged' };
  const gh = fake({ issues: [issue(90, ['swarm/desk'], { body: '' })] });
  await writeDesk(gh, { desk: await gh.issue(90), overdue: [qa], fixed: [], now: NOW });
  assert.deepEqual(gh.log, ['edit 90'], 'every merge that needs QA would otherwise be a notification');
  assert.match((await gh.issue(90)).body, /#5 merged/);
});

test('a tick goes on to the next job until its time is spent', async () => {
  const at = (min) => ({ startedAt: new Date(NOW - min * 60_000).toISOString(), now: NOW });
  assert.deepEqual(mayContinue(at(5)), { ok: true, left: 40 });
  assert.equal(mayContinue({ ...at(18.5), ceiling: 30 }).left, 11);
  assert.equal(mayContinue(at(50)).left, 0);
  assert.equal(mayContinue(at(19.9)).ok, true);
  assert.match(mayContinue(at(25)).why, /25 minutes/);
  assert.equal(mayContinue({ ...at(5), minutes: 4 }).ok, false);
  assert.match(mayContinue({ startedAt: undefined }).why, /no start time/);

  // A PR this session wrote is not offered back to it for review.
  const mine = pull(20, ['swarm/pr'], { body: 'Closes #1' });
  const theirs = pull(21, ['swarm/pr'], { body: 'Closes #2' });
  const issues = [issue(1, ['couchy-ux/approved', 'swarm/agent/codex']), issue(2, ['couchy-ux/approved', 'swarm/agent/grok'])];
  let job = await next(fake({ issues, pulls: [mine, theirs] }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull], ['review', 20]);
  job = await next(fake({ issues, pulls: [mine, theirs] }), { me: 'codex', wrote: new Set([20]) });
  assert.deepEqual([job.job, job.pull], ['review', 21]);
});

const verdict = (v, h = 0) => by({ body: `<!-- agent: codex verdict: ${v} -->`, state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(h) });

test('reviewed status: the verdict and the hold labels, posted once', async () => {
  const pr = pull(40, ['swarm/pr']);
  const state = (p, reviews) => reviewedStatus(p, reviews).state;
  assert.equal(state(pr, []), 'pending');
  assert.equal(state(pr, [verdict('changes')]), 'failure');
  assert.equal(state(pr, [verdict('changes', 2), verdict('ok')]), 'success');
  assert.equal(state(pull(40, ['swarm/pr', 'swarm/needs-human']), [verdict('ok')]), 'pending');
  assert.equal(state(pull(40, ['swarm/pr', 'swarm/hold']), [verdict('ok')]), 'pending');
  assert.equal(state(pull(40, []), []), 'success', "a person's PR is not gated");

  const gh = fake({ pulls: [pr], reviews: { 40: [verdict('ok')] } });
  assert.match(await report(gh, pr), /#40: success/);
  assert.match(await report(gh, pr), /unchanged/);
  assert.deepEqual(gh.log, ['status sha40 success', 'review 40 ok'], 'approved once');
});

test("`reviewed` gates only what merges into main: a held, stacked pull request is not offered for merging", async () => {
  // The base is another pull request's branch, where nothing is required.
  const stacked = (labels, extra = {}) => pull(50, ['swarm/pr', ...labels], { base: { ref: 'claude-3/parent' }, ...extra });
  const job = async (pr, reviews = {}) => (await next(fake({ pulls: [pr], required: ['reviewed'], reviews }), { me: 'codex', doClaim: false })).job;
  assert.notEqual(await job(stacked(['swarm/hold'])), 'merge');
  assert.notEqual(await job(stacked(['swarm/hold']), { 50: [verdict('ok')] }), 'merge');
  assert.equal(await job(stacked([])), 'review', 'with no verdict it is reviewed first, as where nothing gates it');
  assert.equal(await job(stacked([]), { 50: [verdict('ok')] }), 'merge');
  assert.equal(await job(stacked(['swarm/hold'], { auto_merge: {} })), 'hold', 'one already set to merge is taken off');
  // On main nothing changes, and neither does a pull request whose base isn't given.
  assert.equal(await job(pull(50, ['swarm/pr', 'swarm/hold'], { base: { ref: 'main' } })), 'merge');
  assert.equal(await job(pull(50, ['swarm/pr', 'swarm/hold'])), 'merge');
});

test('swarm/review-only: agents review a person\'s PR and the gate holds it, but nobody fixes, continues or merges it', async () => {
  const pr = pull(80, ['swarm/review-only']);
  assert.equal(isReviewOnly(pr), true);
  assert.equal(isSwarmPull(pr), false, 'not the swarm\'s');
  assert.equal(isSwarmPull(pull(80, ['swarm/review-only', 'swarm/pr'])), false, 'review-only wins over swarm/pr');
  assert.equal(isReviewOnly(pull(80, ['swarm/review-only', 'swarm/hands-off'])), false, 'hands-off wins over review-only');

  // The gate applies.
  const state = (p, reviews) => reviewedStatus(p, reviews).state;
  assert.equal(state(pr, []), 'pending');
  assert.equal(state(pr, [verdict('changes')]), 'failure');
  assert.equal(state(pr, [verdict('ok')]), 'success');
  assert.equal(state(pull(80, ['swarm/review-only', 'swarm/hold']), [verdict('ok')]), 'pending');

  // It is reviewed, and the job says to leave merging to its author.
  let job = await next(fake({ pulls: [pr] }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull, job.reviewOnly], ['review', 80, true]);
  // Never a fix, even when red or asked for changes.
  const red = { checks: { sha80: [{ name: 'check', conclusion: 'failure' }] } };
  job = await next(fake({ pulls: [pull(80, ['swarm/review-only', 'conflicts-with-main'])], ...red }), { me: 'codex' });
  assert.equal(job.job, 'review');
  job = await next(fake({ pulls: [pr], reviews: { 80: [verdict('changes', 2)] }, pushed: { sha80: ago(3) } }), { me: 'codex' });
  assert.equal(job.job, 'none', 'its author fixes it');
  // Never set to merge or unset, gated or not.
  for (const required of [[], ['reviewed']]) {
    job = await next(fake({ pulls: [pr], reviews: { 80: [verdict('ok')] }, required }), { me: 'codex' });
    assert.equal(job.job, 'none');
    job = await next(fake({ pulls: [{ ...pr, auto_merge: {}, labels: L('swarm/review-only', 'swarm/hold') }], reviews: { 80: [verdict('ok')] }, required }), { me: 'codex' });
    assert.equal(job.job, 'none', 'auto-merge its author set stays as it is');
  }
  // A draft is not carried on.
  job = await next(fake({ pulls: [{ ...pr, draft: true }] }), { me: 'codex', doClaim: false });
  assert.equal(job.job, 'none');
});

test("a required check's real run is waited for, whatever skipped run hides it", () => {
  const at = (m) => `2026-11-10T08:${String(m).padStart(2, '0')}:00Z`;
  const run = (name, m, conclusion, status = 'completed') => ({ id: m, name, status, conclusion, started_at: at(m) });
  const wait = (...checks) => checkToWaitFor(['simulator', 'check', 'reviewed'], checks);
  const passed = run('check', 1, 'success');
  // A lock label's skipped run, newer than the real one still going.
  assert.equal(wait(passed, run('simulator', 40, null, 'in_progress'), run('simulator', 43, 'skipped')), 'Waiting for simulator');
  assert.equal(wait(passed, run('simulator', 40, 'failure'), run('simulator', 43, 'skipped')), 'simulator failed');
  assert.equal(wait(passed, run('simulator', 40, 'success'), run('simulator', 43, 'skipped')), null);
  assert.equal(wait(passed, run('simulator', 40, 'failure'), run('simulator', 50, 'success')), null, 'the newest real run counts');
  assert.equal(wait(passed, run('simulator', 40, 'success'), run('simulator', 50, null, 'queued')), 'Waiting for simulator');
  assert.equal(wait(passed, run('simulator', 40, 'success'), { ...run('simulator', 50, null, 'queued'), started_at: null }), 'Waiting for simulator');
  assert.equal(wait(passed, run('simulator', 40, 'cancelled'), run('simulator', 41, 'success')), null);
  assert.equal(wait(passed, run('simulator', 40, 'timed_out')), 'simulator failed');
  // A docs-only PR's simulator only ever skips, and that is a pass.
  assert.equal(wait(passed, run('simulator', 40, 'skipped')), null);
  // Nothing has reported yet: GitHub itself waits for the check to exist.
  assert.equal(wait(), null);
  // What isn't required isn't waited for, and neither is `reviewed` itself.
  assert.equal(wait(passed, run('smoke', 1, 'failure'), run('reviewed', 1, 'failure')), null);
});

test('reviewed status: an ok verdict is not posted while a required check has not really passed', async () => {
  const pr = (extra: Untyped = {}) => ({ ...pull(1, ['swarm/pr']), base: { ref: 'main' }, ...extra });
  const going = { sha1: [{ id: 1, name: 'simulator', status: 'in_progress', conclusion: null, started_at: ago(1) }, { id: 2, name: 'simulator', status: 'completed', conclusion: 'skipped', started_at: ago(0.5) }] };
  const of = async (p, opts?): Promise<Untyped> => { const gh = fake({ required: ['simulator', 'reviewed'], checks: going, ...opts }); return [(await status(gh, p)).state, gh.log]; };
  assert.equal((await of(pr(), { reviews: { 1: [verdict('ok')] } }))[0], 'pending');
  assert.equal((await of(pr(), { reviews: { 1: [verdict('ok')] }, checks: {} }))[0], 'success');
  assert.equal((await of(pr(), { reviews: { 1: [verdict('ok')] }, required: [] }))[0], 'success', 'nothing is required, or the rules cannot be read');
  // Without an ok there is nothing to hold, and the checks aren't asked for.
  for (const reviews of [{}, { 1: [verdict('changes')] }]) assert.ok(!(await of(pr(), { reviews }))[1].some((l) => l.startsWith('all checks')));
  // A person's PR is theirs: its `reviewed` doesn't wait.
  const [state, log] = await of({ ...pr(), labels: [] }, {});
  assert.deepEqual([state, log.some((l) => l.startsWith('all checks'))], ['success', false]);
});

test("github: every run of a check is read, and a branch's required checks once", async () => {
  const asked = [];
  const gh = client({ token: 't', repo: 'o/r', fetchImpl: async (url) => {
    asked.push(new URL(url).pathname + new URL(url).search);
    return { ok: true, status: 200, json: async () => (url.includes('/rules/') ? [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'check' }] } }] : { check_runs: [{ id: 1 }] }) };
  } });
  assert.deepEqual(await gh.allChecks('abc'), [{ id: 1 }]);
  assert.match(asked[0], /\/commits\/abc\/check-runs\?filter=all&per_page=100&page=1$/);
  assert.deepEqual([await gh.requiredChecks(), await gh.requiredChecks('main'), await gh.requiredChecks('next')], [['check'], ['check'], ['check']]);
  assert.equal(asked.filter((a) => a.includes('/rules/branches/main')).length, 1);
});

test('reviewed status: with REVIEWED_CREATOR, another account\'s status does not count', async () => {
  const pr = pull(41, ['swarm/pr']);
  const reviews = [verdict('ok')];
  const actions = { ...reviewedStatus(pr, reviews), context: 'reviewed', creator: { login: 'github-actions[bot]' } };
  const gh = fake({ pulls: [pr], reviews: { 41: reviews }, statuses: { sha41: [actions] } });
  assert.match(await report(gh, pr, { creator: '' }), /unchanged/);
  assert.match(await report(gh, pr, { creator: 'couchy-swarm[bot]' }), /#41: success \(Reviewed ok\)$/);
  assert.deepEqual(gh.log, ['review 41 ok', 'status sha41 success']);
});

test('jobs/reviewed.ts approves what its verdict passes, which an agent may not, and dismisses the swarm\'s approvals on changes', async () => {
  const pr: Untyped = pull(43, ['swarm/pr']);
  const gh = fake({ pulls: [pr], reviews: { 43: [verdict('ok', 1)] } });
  assert.match((await status(gh, pr)).line, /; approved$/);
  const approval = (await gh.reviews(43)).at(-1);
  assert.equal(approval.state, 'APPROVED');
  assert.match(approval.body, /<!-- swarm: approval -->/);
  assert.doesNotMatch((await status(gh, pr)).line, /approved/, 'approved once');
  // Its approval is no verdict, though its App is named like an agent's.
  assert.equal(reviewedStatus(pr, [approval]).state, 'pending');
  // An agent's own approval since the verdict needs none of its own.
  const agentOk = by({ body: '<!-- agent: grok verdict: ok -->', state: 'APPROVED', user: { login: 'couchy-grok[bot]', type: 'Bot' }, submitted_at: ago(0), id: 7 });
  const own = fake({ pulls: [pr], reviews: { 43: [agentOk] } });
  assert.doesNotMatch((await status(own, pr)).line, /approved/);
  // A `changes` takes the swarm's approvals back; a person's stays.
  const person = by({ body: 'LGTM', state: 'APPROVED', user: { login: 'writer', type: 'User' }, submitted_at: ago(2), id: 8 });
  const back = fake({ pulls: [pr], reviews: { 43: [person, agentOk, approval, verdict('changes')] } });
  const { line, state } = await status(back, pr);
  assert.equal(state, 'failure');
  assert.match(line, /; 2 approval\(s\) dismissed$/);
  assert.deepEqual(back.log.filter((l) => l.startsWith('dismiss')), ['dismiss 43', 'dismiss 43']);
  // A later `ok` takes the swarm's change requests back, which GitHub's review rule counts until dismissed; a person's stays.
  const agentChanges = by({ body: '<!-- agent: review-3 verdict: changes -->', state: 'CHANGES_REQUESTED', user: { login: 'couchybot', type: 'User' }, submitted_at: ago(2), id: 9 });
  const personChanges = by({ body: 'Not yet.', state: 'CHANGES_REQUESTED', user: { login: 'writer', type: 'User' }, submitted_at: ago(2), id: 10 });
  const okAgain = by({ body: '<!-- agent: review-2 verdict: ok -->', state: 'APPROVED', user: { login: 'couchy-reviewbot[bot]', type: 'Bot' }, submitted_at: ago(1), id: 11 });
  const cleared = fake({ pulls: [pr], reviews: { 43: [agentChanges, personChanges, okAgain] } });
  assert.match((await status(cleared, pr)).line, /; 1 change request\(s\) dismissed$/);
  assert.deepEqual((await cleared.reviews(43)).map((r) => r.state), ['DISMISSED', 'CHANGES_REQUESTED', 'APPROVED']);
  assert.doesNotMatch((await status(cleared, pr)).line, /dismissed/, 'dismissed once');
  // Held, or a person's: nothing is approved.
  for (const p of [pull(43, ['swarm/pr', 'swarm/hold']), pull(43, [])] as Untyped[]) {
    const quiet = fake({ pulls: [p], reviews: { 43: [verdict('ok')] } });
    await status(quiet, p);
    assert.ok(!quiet.log.some((l) => l.startsWith('review')), JSON.stringify(p.labels));
  }
});

test('Orca bots: unlabelled non-draft bot PRs are gated, human PRs pass, and trusted bot reviews count with or without markers', async () => {
  const orcaPr = (labels: string[] = [], extra: Untyped = {}): Untyped =>
    pull(90, labels, { user: { login: 'orca-couchy-builder[bot]', type: 'Bot' }, base: { ref: 'main' }, ...extra });
  const botReview = (login: string, state: string, body: string, h: number, id = 1) =>
    ({ id, body, state, user: { login, type: 'Bot' }, submitted_at: ago(h) });

  // Non-draft PRs authored by known bots are reviewable even without swarm/pr or swarm/review-only.
  for (const login of ['orca-couchy-builder[bot]', 'orca-couchy-designer[bot]', 'agent-calcifer-1[bot]', 'couchy-codex[bot]']) {
    const pr = pull(90, [], { user: { login, type: 'Bot' } });
    assert.equal(isBotPull(pr), true, login);
    assert.equal(isSwarmPull(pr), false, `${login}: unlabelled bot PR is not claimed as a legacy swarm PR`);
    assert.equal(isReviewable(pr), true, `${login}: gated by reviewed`);
    assert.equal(reviewedStatus(pr, []).state, 'pending', `${login}: never passes reviewed without a review`);
  }

  // Draft bot PRs without swarm/pr and swarm/hands-off bot PRs are not gated.
  assert.equal(isReviewable(orcaPr([], { draft: true })), false, 'unlabelled draft bot PR is not gated');
  assert.equal(isReviewable(orcaPr(['swarm/hands-off'])), false, 'hands-off wins over bot author');
  assert.equal(reviewedStatus(orcaPr(['swarm/hands-off']), []).state, 'success');

  // Human-authored PRs and unknown bots without swarm labels still pass reviewed: SUCCESS.
  const humanPr = pull(91, [], { user: { login: 'erstaples', type: 'User' } });
  const dependabotPr = pull(92, [], { user: { login: 'dependabot[bot]', type: 'Bot' } });
  assert.deepEqual([isBotPull(humanPr), isReviewable(humanPr), reviewedStatus(humanPr, []).state], [false, false, 'success']);
  assert.deepEqual([isBotPull(dependabotPr), isReviewable(dependabotPr), reviewedStatus(dependabotPr, []).state], [false, false, 'success']);

  // Trusted reviewer bots count on swarm/pr AND unlabelled bot PRs with Swarm markers OR native GitHub states.
  const swarmPr = pull(93, ['swarm/pr'], { user: { login: 'couchy-codex[bot]', type: 'Bot' } });
  const orcaNativeChanges = botReview('orca-couchy-reviewer[bot]', 'CHANGES_REQUESTED', 'Please fix the null check.', 3, 101);
  const orcaNativeOk = botReview('orca-couchy-reviewer[bot]', 'APPROVED', 'Looks good now!', 1, 102);
  const orcaMarkedOk = botReview('orca-couchy-reviewer[bot]', 'COMMENTED', 'Ship it.\n<!-- agent: orca-couchy-reviewer verdict: ok -->', 1, 103);
  const orcaCommentOnly = botReview('orca-couchy-reviewer[bot]', 'COMMENTED', 'Left a question.', 0.5, 104);
  const reviewbotNativeOk = botReview('couchy-reviewbot[bot]', 'APPROVED', 'LGTM', 1, 105);
  const cubicOk = botReview('cubic-dev-ai[bot]', 'APPROVED', 'LGTM <!-- agent: cubic verdict: ok -->', 0.5, 106);
  const selfUnmarked = botReview('orca-couchy-builder[bot]', 'COMMENTED', 'Addressed comments.', 2, 107);

  assert.equal(reviewedStatus(swarmPr, [orcaMarkedOk]).state, 'success', 'orca reviewer marker counts on swarm/pr');
  assert.equal(reviewedStatus(swarmPr, [orcaNativeOk]).state, 'success', 'orca reviewer native APPROVED counts on swarm/pr');
  assert.equal(reviewedStatus(swarmPr, [orcaNativeChanges]).state, 'failure', 'orca reviewer native CHANGES_REQUESTED counts on swarm/pr');
  assert.equal(reviewedStatus(orcaPr(), [orcaNativeChanges]).state, 'failure', 'unlabelled orca builder PR fails on CHANGES_REQUESTED');
  assert.equal(reviewedStatus(orcaPr(), [orcaNativeChanges, orcaNativeOk]).state, 'success', 'later native APPROVED passes');
  assert.equal(reviewedStatus(orcaPr(), [orcaNativeOk, orcaCommentOnly]).state, 'success', 'later plain comment does not clear APPROVED');
  assert.equal(reviewedStatus(orcaPr(), [orcaCommentOnly]).state, 'pending', 'plain comment alone is not a verdict');
  assert.equal(reviewedStatus(orcaPr(), [reviewbotNativeOk]).state, 'success', 'couchy-reviewbot native APPROVED counts');
  assert.equal(reviewedStatus(orcaPr(), [cubicOk]).state, 'pending', 'untrusted bot review is still ignored');
  assert.equal(independentReviews(orcaPr(), [selfUnmarked]).length, 0, 'author bot unmarked comment is not independent');

  // Latest commit / push ordering works consistently with native bot reviews.
  assert.deepEqual(fixReasons(orcaPr(), { reviews: [orcaNativeChanges], pushedAt: ago(4) }), ['changes requested']);
  assert.equal(needsReview(orcaPr(), [orcaNativeChanges], ago(4)), false, 'author has not pushed since changes requested');
  assert.deepEqual(fixReasons(orcaPr(), { reviews: [orcaNativeChanges], pushedAt: ago(2) }), [], 'push after changes requested clears fix reason');
  assert.equal(needsReview(orcaPr(), [orcaNativeChanges], ago(2)), true, 'push after changes requested needs re-review');
  assert.equal(reviewedStatus(orcaPr(), [orcaNativeChanges]).state, 'failure', 'gate stays failure until re-reviewed');
  assert.equal(needsReview(orcaPr(), [orcaNativeChanges, orcaNativeOk], ago(2)), false, 're-review APPROVED after push clears needsReview');

  // jobs/reviewed.ts end-to-end: gates unlabelled bot PRs, waits for required checks, and dismisses stale bot reviews without markers.
  const waitingChecks = { sha90: [{ id: 1, name: 'check', status: 'in_progress', conclusion: null, started_at: ago(0.5) }] };
  const ghWait = fake({ pulls: [orcaPr()], reviews: { 90: [orcaNativeOk] }, required: ['check', 'reviewed'], checks: waitingChecks });
  assert.equal((await status(ghWait, orcaPr())).state, 'pending', 'unlabelled bot PR waits for required checks too');

  // Later native APPROVED from couchy-reviewbot dismisses orca-couchy-reviewer's stale native CHANGES_REQUESTED (leaving a human's alone).
  const humanChanges = by({ id: 108, body: 'Hold on', state: 'CHANGES_REQUESTED', user: { login: 'writer', type: 'User' }, submitted_at: ago(3) });
  const ghOk = fake({ pulls: [orcaPr()], reviews: { 90: [orcaNativeChanges, humanChanges, reviewbotNativeOk] } });
  const resOk = await status(ghOk, orcaPr());
  assert.equal(resOk.state, 'success');
  assert.match(resOk.line, /; 1 change request\(s\) dismissed$/);
  assert.deepEqual((await ghOk.reviews(90)).map((r) => [r.id, r.state]), [[101, 'DISMISSED'], [108, 'CHANGES_REQUESTED'], [105, 'APPROVED']]);

  // Later native CHANGES_REQUESTED dismisses an earlier native bot APPROVED (leaving a human's alone).
  const humanOk = by({ id: 109, body: 'LGTM', state: 'APPROVED', user: { login: 'writer', type: 'User' }, submitted_at: ago(4) });
  const laterChanges = botReview('orca-couchy-reviewer[bot]', 'CHANGES_REQUESTED', 'Found a regression.', 0.2, 110);
  const ghChanges = fake({ pulls: [orcaPr()], reviews: { 90: [humanOk, reviewbotNativeOk, laterChanges] } });
  const resChanges = await status(ghChanges, orcaPr());
  assert.equal(resChanges.state, 'failure');
  assert.match(resChanges.line, /; 1 approval\(s\) dismissed$/);
  assert.deepEqual((await ghChanges.reviews(90)).map((r) => [r.id, r.state]), [[109, 'APPROVED'], [105, 'DISMISSED'], [110, 'CHANGES_REQUESTED']]);
});

test('perf veto gate: perf CHANGES_REQUESTED blocks reviewed across later code-review approvals, never gets dismissed by them, and clears only on perf ok', async () => {
  const pr: Untyped = pull(91, ['swarm/pr'], { user: { login: 'couchy-builder[bot]', type: 'Bot' }, head: { sha: 'sha91', ref: 'b91' }, base: { ref: 'main' } });
  const botReview = (login: string, state: string, body: string, h: number, id: number, extra: Untyped = {}) =>
    ({ id, body, state, user: { login, type: 'Bot' }, submitted_at: ago(h), commit_id: 'sha91', ...extra });

  const perfMarkedChanges = botReview('couchy-performance-eng[bot]', 'CHANGES_REQUESTED', 'N+1 regression.\n\n<!-- agent: perf-bot perf: changes -->', 4, 201);
  const perfBareChanges = botReview('couchy-performance-eng[bot]', 'CHANGES_REQUESTED', 'N+1 regression without marker.', 4, 202);
  const perfAccidentalVerdict = botReview('couchy-performance-eng[bot]', 'CHANGES_REQUESTED', 'Regression.\n\n<!-- agent: perf-bot verdict: changes -->', 4, 203);
  const otherReviewerPerfChanges = by({ id: 210, body: 'Bench regression.\n\n<!-- agent: perf-bot perf: changes -->', state: 'CHANGES_REQUESTED', user: { login: 'writer', type: 'User' }, submitted_at: ago(4), commit_id: 'sha91' });
  const reviewerOk = botReview('couchy-reviewer[bot]', 'APPROVED', 'Code looks great.', 2, 204);
  const perfMarkedOk = botReview('couchy-performance-eng[bot]', 'APPROVED', 'Regression fixed.\n\n<!-- agent: perf-bot perf: ok -->', 1, 205);
  const perfBareOk = botReview('couchy-performance-eng[bot]', 'APPROVED', 'Performance looks good now.', 1, 206);
  const reviewerChanges = botReview('couchy-reviewer[bot]', 'CHANGES_REQUESTED', 'Please simplify helper.', 2, 207);

  // 1. A PR with no perf review behaves identically to before.
  assert.deepEqual(reviewedStatus(pr, []), { state: 'pending', description: 'Waiting for a review verdict' });
  assert.deepEqual(reviewedStatus(pr, [reviewerOk]), { state: 'success', description: 'Reviewed ok' });
  assert.deepEqual(reviewedStatus(pr, [reviewerChanges]), { state: 'failure', description: 'The latest review asks for changes' });

  // 2. Perf CHANGES_REQUESTED (marked, bare couchy-performance-eng[bot], accidental verdict: marker, or another trusted reviewer with perf: marker) blocks reviewed even after a later couchy-reviewer APPROVED.
  for (const perfChange of [perfMarkedChanges, perfBareChanges, perfAccidentalVerdict, otherReviewerPerfChanges]) {
    assert.deepEqual(
      reviewedStatus(pr, [perfChange, reviewerOk]),
      { state: 'failure', description: 'The latest perf verdict asks for changes' },
      perfChange.body,
    );
    // jobs/reviewed.ts end-to-end: posts failure and does NOT dismiss perf's CHANGES_REQUESTED or add a swarm approval.
    const gh = fake({ pulls: [pr], reviews: { 91: [perfChange, reviewerOk] } });
    const res = await status(gh, pr);
    assert.equal(res.state, 'failure', perfChange.body);
    assert.match(res.line, /^#91: failure \(The latest perf verdict asks for changes\)$/, perfChange.body);
    assert.deepEqual(gh.log.filter((l) => l.startsWith('dismiss') || l.startsWith('review')), [], perfChange.body);
    assert.deepEqual((await gh.reviews(91)).map((r) => [r.id, r.state]), [[perfChange.id, 'CHANGES_REQUESTED'], [204, 'APPROVED']]);
  }

  // 3. A PR with ONLY a perf APPROVED (marked or bare couchy-performance-eng[bot]) and no code review does NOT pass reviewed or clear needsReview.
  for (const perfOk of [perfMarkedOk, perfBareOk]) {
    assert.deepEqual(reviewedStatus(pr, [perfOk]), { state: 'pending', description: 'Waiting for a review verdict' }, perfOk.body);
    assert.equal(needsReview(pr, [perfOk]), true, perfOk.body);
    assert.equal(whyNotMerge(pr, { reviews: [perfOk] })?.why, 'not reviewed yet', perfOk.body);
    const gh = fake({ pulls: [pr], reviews: { 91: [perfOk] } });
    const res = await status(gh, pr);
    assert.equal(res.state, 'pending', perfOk.body);
    assert.deepEqual(gh.log.filter((l) => l.startsWith('review')), [], perfOk.body);
  }

  // 4. A later perf APPROVED (marked or bare) clears the veto and dismisses the older perf CHANGES_REQUESTED while keeping review gate intact.
  for (const [perfChange, perfOk] of [[perfMarkedChanges, perfMarkedOk], [perfBareChanges, perfBareOk]] as const) {
    const gh = fake({ pulls: [pr], reviews: { 91: [{ ...perfChange }, { ...reviewerOk }, { ...perfOk }] } });
    const res = await status(gh, pr);
    assert.equal(res.state, 'success');
    assert.match(res.line, /^#91: success \(Reviewed ok\); 1 change request\(s\) dismissed$/);
    assert.deepEqual((await gh.reviews(91)).map((r) => [r.id, r.state]), [[perfChange.id, 'DISMISSED'], [204, 'APPROVED'], [perfOk.id, 'APPROVED']]);
  }

  // 5. A later perf APPROVED dismisses older perf CHANGES_REQUESTED ONLY — it does NOT dismiss a code-review CHANGES_REQUESTED, and code-review CHANGES_REQUESTED does NOT dismiss perf APPROVED.
  const ghMixed = fake({ pulls: [pr], reviews: { 91: [{ ...perfMarkedChanges }, { ...reviewerChanges }, { ...perfMarkedOk }] } });
  const resMixed = await status(ghMixed, pr);
  assert.equal(resMixed.state, 'failure');
  assert.match(resMixed.line, /^#91: failure \(The latest review asks for changes\); 1 change request\(s\) dismissed$/);
  assert.deepEqual((await ghMixed.reviews(91)).map((r) => [r.id, r.state]), [[201, 'DISMISSED'], [207, 'CHANGES_REQUESTED'], [205, 'APPROVED']]);

  // 6. A perf CHANGES_REQUESTED arriving after a swarm approval echo dismisses the swarm approval echo, while leaving a code reviewer's APPROVED intact.
  const swarmApproval = { id: 208, body: 'The latest review verdict is `ok`.\n\n<!-- swarm: approval -->', state: 'APPROVED', user: { login: 'couchy-swarm[bot]', type: 'Bot' }, submitted_at: ago(3) };
  const latePerfChanges = botReview('couchy-performance-eng[bot]', 'CHANGES_REQUESTED', 'Late perf regression.\n\n<!-- agent: perf-bot perf: changes -->', 0.5, 209);
  const ghLate = fake({ pulls: [pr], reviews: { 91: [{ ...reviewerOk }, { ...swarmApproval }, { ...latePerfChanges }] } });
  const resLate = await status(ghLate, pr);
  assert.equal(resLate.state, 'failure');
  assert.match(resLate.line, /; 1 approval\(s\) dismissed$/);
  assert.deepEqual((await ghLate.reviews(91)).map((r) => [r.id, r.state]), [[204, 'APPROVED'], [208, 'DISMISSED'], [209, 'CHANGES_REQUESTED']]);

  // 7. Push/fixReasons/outdated integration: perf changes triggers fixReasons before push, clears fixReasons after push while staying red on reviewed, and an outdated perf ok does not block reviewed or whyNotMerge.
  assert.deepEqual(fixReasons(pr, { reviews: [perfBareChanges], pushedAt: ago(5) }), ['changes requested (perf)']);
  assert.deepEqual(fixReasons(pr, { reviews: [perfBareChanges], pushedAt: ago(3) }), []);
  assert.equal(reviewedStatus(pr, [perfBareChanges, reviewerOk]).state, 'failure');
  assert.equal(whyNotMerge(pr, { reviews: [perfBareChanges, reviewerOk] })?.why, 'its latest perf verdict asks for changes');
  const stalePerfOk = { ...perfMarkedOk, outdated: true };
  assert.deepEqual(reviewedStatus(pr, [stalePerfOk, reviewerOk]), { state: 'success', description: 'Reviewed ok' });
  assert.equal(whyNotMerge(pr, { reviews: [stalePerfOk, reviewerOk] }), null);
});

test('an ok counts while the PR changes what it did when it was given: a merge of its base keeps it, anything else asks for another review', async () => {
  // What a commit changes against the branch it merges into, as the host's comparison has it.
  const file = (filename: string, lines: string, at = 10, extra: Untyped = {}) => ({ filename, status: 'modified', sha: `blob-${filename}-${lines}`, patch: `@@ -${at},3 +${at},4 @@ function at${at}()\n context\n${lines}`, ...extra });
  const diff = (files: Untyped[], from = 'fork') => ({ files, merge_base_commit: { sha: from } });
  const reviewed = diff([file('a.ts', '+one'), file('b.ts', '+two')]);
  const approval = (extra: Untyped = {}) => ({ id: 201, body: 'Approved at this commit only.', state: 'APPROVED', user: { login: 'couchy-reviewbot[bot]', type: 'Bot' }, submitted_at: ago(2), commit_id: 'reviewed', ...extra });
  const pr = (extra: Untyped = {}): Untyped => pull(50, ['swarm/pr'], { head: { sha: 'head' }, base: { ref: 'main' }, ...extra });
  const run = async (head: Untyped, { review = approval(), was = reviewed as Untyped, p = pr(), pushed = {} as Untyped } = {}) => {
    const gh = fake({ pulls: [p], reviews: { 50: [review] }, diffs: { ...(was ? { reviewed: was } : {}), ...(head ? { head } : {}) }, pushed });
    const { line, state } = await status(gh, p);
    return { gh, line, state, compares: gh.log.filter((l) => l.startsWith('compare')), approved: gh.log.includes('review 50 ok') };
  };

  // What was seen: an approval, then one more line and a merge of the base. Nobody read the line, so it waits, and nothing approves it.
  const pushedTo = await run(diff([file('a.ts', '+one\n+and a line nobody read', 14), file('b.ts', '+two', 31)], 'main-now'));
  assert.equal(pushedTo.line, '#50: pending (Changed since its review: waiting for another)');
  assert.deepEqual([pushedTo.approved, pushedTo.compares], [false, ['compare main...reviewed', 'compare main...head']]);
  // It is a reviewer's job again, and off auto-merge where nothing else waits for the review.
  const marked = await pushedTo.gh.reviews(50).then((r) => markOutdated(pushedTo.gh, pr(), r));
  assert.deepEqual([needsReview(pr(), marked, ago(1)), pullState(pr(), { reviews: marked, pushedAt: ago(1) })], [true, 'needs_review']);
  assert.deepEqual(whyNotMerge(pr({ auto_merge: {} }), { reviews: marked }), { why: 'changed since its review', held: true });
  assert.equal(whyNotMerge(pr({ auto_merge: {} }), { reviews: marked, gated: true }), null, 'where reviewed is required, the status holds it');
  const job = await next(pushedTo.gh, { me: 'grok' });
  assert.deepEqual([job.job, job.pull], ['review', 50]);
  // The review of the head passes it.
  const again = fake({ pulls: [pr()], reviews: { 50: [approval(), approval({ id: 202, commit_id: 'head', submitted_at: ago(0) })] } });
  assert.match((await status(again, pr())).line, /^#50: success \(Reviewed ok\)/);
  assert.ok(!again.log.some((l) => l.startsWith('compare')), 'an ok on the head costs no comparison');

  // Only the base merged in: the same changes, on lines the merge moved. The ok stands.
  const merged = await run(diff([file('a.ts', '+one', 14), file('b.ts', '+two', 31)], 'main-now'));
  assert.deepEqual([merged.line, merged.compares.length], ['#50: success (Reviewed ok)', 2]);
  // So it does rebased onto the base (a force push), and after a commit that was reverted.
  assert.equal((await run(diff([file('b.ts', '+two', 40), file('a.ts', '+one', 12)], 'rebased-onto'))).state, 'success');

  // A merge that resolves a conflict by editing, or brings a file of its own, is a change.
  assert.equal((await run(diff([file('a.ts', '+one, resolved'), file('b.ts', '+two')], 'main-now'))).state, 'pending');
  assert.equal((await run(diff([file('a.ts', '+one'), file('b.ts', '+two'), file('c.ts', '+slipped in')], 'main-now'))).state, 'pending');
  assert.equal((await run(diff([file('a.ts', '+one')], 'main-now'))).state, 'pending', 'a change taken out');
  assert.equal((await run(diff([file('a.ts', '+one'), file('b.ts', '+two', 10, { status: 'renamed', previous_filename: 'old.ts' })]))).state, 'pending');

  // Where it can't be told, the ok doesn't count: a commit the host no longer has, a list that may be cut short.
  assert.equal((await run(diff([file('a.ts', '+one'), file('b.ts', '+two')]), { was: null })).state, 'pending', 'the reviewed commit is gone');
  const many = diff(Array.from({ length: 300 }, (_, i) => file(`f${i}.ts`, '+x')));
  assert.equal((await run(many, { was: many })).state, 'pending');
  // A file with no diff (a binary) is told by its content, between commits that left the base at the same one.
  const binary = (sha: string, from: string) => diff([{ filename: 'a.png', status: 'modified', sha }], from);
  assert.equal((await run(binary('blob1', 'fork'), { was: binary('blob1', 'fork') })).state, 'success');
  assert.equal((await run(binary('blob2', 'fork'), { was: binary('blob1', 'fork') })).state, 'pending');
  assert.equal((await run(binary('blob1', 'main-now'), { was: binary('blob1', 'fork') })).state, 'pending', 'the base may have changed under it');

  // An agent's marked review is held to the same, and so is a person's approval of a review-only PR.
  const markedOk = approval({ body: 'Fine.\n<!-- agent: codex verdict: ok -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' } });
  assert.equal((await run(diff([file('a.ts', '+other')]), { review: markedOk })).state, 'pending');
  assert.match((await run(reviewed, { review: markedOk })).line, /success \(Reviewed ok\); approved$/, 'and the job approves what still stands');
  const person = approval({ body: 'LGTM', user: { login: 'writer', type: 'User' } });
  const only = pr({ labels: L('swarm/review-only'), user: { login: 'someone' } });
  assert.equal((await run(diff([file('a.ts', '+other')]), { review: person, p: only })).state, 'pending');
  assert.equal((await run(reviewed, { review: person, p: only })).state, 'success');
  // A verdict left in a comment names no commit: it counts until the head commit is newer than it.
  const comment = approval({ body: '<!-- agent: codex verdict: ok -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' }, commit_id: null });
  const before = await run(null, { review: comment, pushed: { head: ago(3) } });
  assert.deepEqual([before.state, before.compares], ['success', []]);
  assert.equal((await run(null, { review: comment, pushed: { head: ago(1) } })).state, 'pending');

  // A `changes` stands whatever was pushed since, as before, and a person's own PR is not looked at.
  const changes = await run(null, { review: approval({ state: 'CHANGES_REQUESTED' }) });
  assert.deepEqual([changes.state, changes.compares], ['failure', []]);
  const theirs = await run(null, { p: pull(50, [], { head: { sha: 'head' } }) });
  assert.deepEqual([theirs.state, theirs.compares], ['success', []]);
});

test('with reviewed required, auto-merge goes on when the PR opens and stays on', async () => {
  const mine = pull(41, ['swarm/pr'], { body: 'Closes #1' });
  const issues = [issue(1, ['couchy-ux/approved', 'swarm/focus', 'swarm/agent/codex'])];
  let job = await next(fake({ issues, pulls: [mine], required: ['check', 'reviewed'] }), { me: 'codex', wrote: new Set([41]) });
  assert.deepEqual([job.job, job.pull], ['merge', 41], 'even the PR this session just wrote');
  job = await next(fake({ issues, pulls: [mine] }), { me: 'codex', wrote: new Set([41]) });
  assert.equal(job.job, 'none', 'without the gate it waits for a verdict');
  const held = { ...mine, auto_merge: {}, labels: [...mine.labels, { name: 'swarm/needs-human' }] };
  job = await next(fake({ issues, pulls: [held], required: ['reviewed'], reviews: { 41: [verdict('ok')] } }), { me: 'codex' });
  assert.equal(job.job, 'none', 'the check holds it; auto-merge stays on');
  job = await next(fake({ issues, pulls: [{ ...mine, draft: true }], required: ['reviewed'] }), { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.pull, job.resumed], ['implement', 41, true], 'a draft is not set to merge; it is work to carry on');
});

test('a tick covers both repositories and takes the job that comes first', async () => {
  const app = () => fake({ issues: [issue(3)] });
  const agent = (extra: Untyped = {}) => fake({ repo: 'getcouchy/couchy-agent', issues: [issue(12)], ...extra });
  // A review in the second repository comes before a new issue in the first.
  let b = agent({ pulls: [pull(13, ['swarm/pr'])] });
  let job = await nextAcross([app(), b], { me: 'codex' });
  assert.deepEqual([job.repo, job.job, job.pull], ['getcouchy/couchy-agent', 'review', 13]);
  // A PR this session wrote there is not its own to review; the first repository's issue is next.
  const a = app();
  job = await nextAcross([a, b], { me: 'codex', wrote: new Map([['getcouchy/couchy-agent', new Set([13])]]) });
  assert.deepEqual([job.repo, job.job, job.issue, job.claimed], ['getcouchy/couchy', 'implement', 3, true]);
  assert.deepEqual(a.log, ['add 3 swarm/agent/codex']);
  // Nothing in the first: the second repository's queue, claimed there.
  b = agent();
  job = await nextAcross([fake(), b], { me: 'codex' });
  assert.deepEqual([job.repo, job.issue], ['getcouchy/couchy-agent', 12]);
  assert.deepEqual(b.log, ['add 12 swarm/agent/codex']);
  // A repository the token can't read is named, not fatal.
  const closed = { repo: 'getcouchy/secret', openPulls: async () => { throw Object.assign(new Error('nope'), { status: 404 }); } };
  job = await nextAcross([fake(), closed], { me: 'codex' });
  assert.equal(job.job, 'none');
  assert.match(job.why, /getcouchy\/secret: can't read it/);
});

test('preflight: a clean main fast-forwards; anything else is left and explained', () => {
  const repo = ({ branch = 'main', status = '', behind = 0, ahead = 0, ff = true }) => {
    const calls = [];
    let head = 'aaa';
    const git = (...a) => {
      calls.push(a.join(' '));
      if (a[0] === 'rev-parse' && a[1] === '--abbrev-ref') return branch;
      if (a[0] === 'status') return status.trim(); // as the real wrapper does, losing the first line's leading space
      if (a[0] === 'rev-list') return String(a[2].startsWith('HEAD..') ? behind : ahead);
      if (a[0] === 'rev-parse') return head;
      if (a[0] === 'merge') { if (!ff) throw new Error('not ff'); head = 'bbb'; }
      return '';
    };
    return { git, calls };
  };
  let r = repo({ behind: 3 });
  assert.deepEqual(sync(r.git), { state: 'updated', branch: 'main', from: 'aaa', to: 'bbb' });
  assert.ok(r.calls.includes('merge --ff-only origin/main'));
  assert.equal(sync(repo({}).git).state, 'current');

  for (const opts of [{ branch: 'codex/issue-12', behind: 3 }, { status: ' M api/x.go\n?? notes.txt', behind: 3 }]) {
    r = repo(opts);
    const left: Untyped = sync(r.git);
    assert.equal(left.state, 'left');
    assert.ok(!r.calls.some((c) => c.startsWith('merge')), 'never pulls over work in progress');
  }
  assert.deepEqual((sync(repo({ status: ' M api/x.go\n?? notes.txt' }).git) as Untyped).dirty, ['api/x.go', 'notes.txt']);
  assert.match((sync(repo({ behind: 1, ff: false }).git) as Untyped).why, /git refused/);

  const left = { branch: 'codex/issue-12', dirty: ['api/x.go'] };
  assert.equal(likelyWork(left, { me: 'codex', pulls: [pull(50, ['swarm/pr'], { head: { ref: 'codex/issue-12' } }) as Untyped] }).pull, 50);
  const held = [issue(12, ['couchy-ux/approved', 'swarm/agent/codex']), issue(13, ['couchy-ux/approved', 'swarm/agent/grok'])];
  assert.deepEqual(likelyWork(left, { me: 'codex', issues: held }).issues, [12]);
  assert.match(likelyWork(left, { me: 'codex' }).advice, /Do not discard/);
});

test('preflight: a main ahead of origin is left alone, diverged or not', () => {
  const git = (ahead, behind) => (...a) => {
    if (a[0] === 'rev-parse' && a[1] === '--abbrev-ref') return 'main';
    if (a[0] === 'rev-list') return String(a[2].startsWith('HEAD..') ? behind : ahead);
    if (a[0] === 'merge') throw new Error('not ff');
    return '';
  };
  const ahead: Untyped = sync(git(2, 0));
  assert.deepEqual([ahead.state, ahead.ahead], ['left', 2]);
  assert.match(ahead.why, /2 commits that origin\/main lacks/);
  assert.match((sync(git(1, 4)) as Untyped).why, /can't fast-forward/);
});

test('preflight: a detached checkout of origin/main is a place to tick from', () => {
  const repo = ({ ahead = 0, behind = 0, status = '' }) => {
    const calls = [];
    const git = (...a) => {
      calls.push(a.join(' '));
      if (a[0] === 'rev-parse' && a[1] === '--abbrev-ref') return 'HEAD';
      if (a[0] === 'status') return status;
      if (a[0] === 'rev-list') return String(a[2].startsWith('HEAD..') ? behind : ahead);
      return 'abc';
    };
    return { git, calls };
  };
  assert.equal(sync(repo({}).git).state, 'current');
  const behind = repo({ behind: 2 });
  assert.equal(sync(behind.git).state, 'updated');
  assert.ok(behind.calls.includes('checkout --quiet --detach origin/main'));
  assert.equal(sync(repo({ ahead: 1 }).git).state, 'left');
  assert.equal(sync(repo({ status: 'M  api/x.go' }).git).state, 'left');
  // Untracked files are not asked about, so a lock file can't hold a tick up.
  assert.ok(behind.calls.includes('status --porcelain --untracked-files=no'));
});

test('a checkout that was left alone is the job: nothing is claimed or offered', async () => {
  const left = { state: 'left', branch: 'main', dirty: ['api/x.go'], behind: 2, why: 'uncommitted changes' };
  const gh = fake({ issues: [issue(3), issue(12, ['couchy-ux/approved', 'swarm/agent/codex'])], pulls: [pull(13, ['swarm/pr'])] });
  const job = await firstJob([gh], left, { me: 'codex', doClaim: true });
  assert.equal(job.job, 'checkout');
  assert.deepEqual(job.issues, [12], 'names the held issue this is probably the start of');
  assert.deepEqual(gh.log, [], 'no label added, no review offered');
  // On the branch of a PR: the swarm's is mine to carry on unless another agent is on it now; a person's never.
  const onBranch = { ...left, branch: 'grok/763' };
  for (const [labels, owner, advice] of [
    [['swarm/pr'], undefined, /no other agent is on it\. Lock it \(claim 50\), commit and push/],
    [['swarm/pr', 'swarm/agent/codex'], undefined, /no other agent is on it/],
    [['swarm/pr', 'swarm/agent/grok'], 'grok', /swarm\/agent\/grok is working on now\. Leave it exactly as it is/],
    [[], null, /is a person's .*Leave it exactly/],
  ]) {
    const g = fake({ issues: [issue(3)], pulls: [pull(50, labels, { head: { ref: 'grok/763', sha: 'sha50' } })] });
    const j = await firstJob([g], onBranch, { me: 'codex', doClaim: true });
    assert.deepEqual([j.job, j.pull, j.owner], ['checkout', 50, owner]);
    assert.match(j.advice, advice as RegExp);
    assert.deepEqual(g.log, []);
  }
  // A current checkout goes on to the queue as before.
  const fresh = fake({ issues: [issue(3)] });
  assert.equal((await firstJob([fresh], { state: 'current', branch: 'main' }, { me: 'codex' })).issue, 3);
  assert.deepEqual(fresh.log, ['add 3 swarm/agent/codex']);
});

test('focus: agents start only what is in focus, highest priority first, then what most work waits on', async () => {
  // In focus: the sprint, its children, and what those wait on, down the chain. A description naming an item is not enough.
  const seq = issue(1412, ['swarm/focus'], { body: 'Wave 1: #1300. Deferred: #1189.' });
  const open: Untyped[] = [seq, issue(1300, []), issue(1189, []), issue(30, []), issue(31, []), issue(32, []), issue(5, [], { body: 'Sequence: #1412 wave 2.' })];
  const f = await focusOf(fake({ issues: open, subIssues: { 1412: [30] }, blockers: { 1412: ['#31'], 30: [32] } }), open);
  assert.deepEqual([1412, 30, 31, 32].map((n) => f.of(issue(n))), [1412, 1412, 1412, 1412]);
  assert.deepEqual([1300, 1189, 5].map((n) => f.of(open.find((i) => i.number === n))), [null, null, null], 'named in a description, or naming the sprint item');
  // What a sprint item waits on may have been split: its sub-issues are what can be built.
  const split = await focusOf(fake({ issues: open, subIssues: { 31: [32] }, blockers: { 1412: ['#31'] } }), open);
  assert.equal(split.of(issue(32)), 1412);
  const viaLink = await next(fake({ issues: [issue(3, ['couchy-ux/approved']), issue(1412, ['swarm/focus'], { stage: 'backlog' }), issue(30, ['couchy-ux/approved'])], subIssues: { 1412: [30] } }), { me: 'codex' });
  assert.deepEqual([viaLink.issue, viaLink.focus], [30, 1412]);

  const queue = () => [
    issue(3, ['couchy-ux/approved']), // older, not in focus
    issue(1412, ['swarm/focus'], { id: 'i1412' }),
    issue(1402, ['couchy-ux/approved'], { parent: 'i1412' }),
    issue(1403, ['couchy-ux/approved'], { parent: 'i1412' }),
  ];
  const subIssues = { 1412: [1402, 1403] };
  let job = await next(fake({ issues: queue(), subIssues }), { me: 'codex' });
  assert.deepEqual([job.issue, job.focus], [1402, 1412]);
  // With nothing in focus claimable the tick starts nothing, though #3 is free.
  const gh = fake({ issues: queue(), subIssues, blockers: { 1402: ['#9'], 1403: ['#9'] } });
  job = await next(gh, { me: 'codex' });
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus is claimable']);
  assert.deepEqual(gh.log, []);
  // A review still comes before a focused issue.
  job = await next(fake({ issues: queue(), subIssues, pulls: [pull(60, ['swarm/pr'])] }), { me: 'codex' });
  assert.equal(job.job, 'review');
  // Across repositories, the focused issue wins; the home repository's unfocused one is not taken.
  const a = fake({ issues: [issue(3, ['couchy-ux/approved'])] });
  const b = fake({ repo: 'getcouchy/couchy-agent', issues: [issue(12)] });
  job = await nextAcross([a, b], { me: 'codex' });
  assert.deepEqual([job.repo, job.issue], ['getcouchy/couchy-agent', 12]);
  assert.deepEqual(a.log, []);

  // Priority first: urgent before high before none, whatever the order they come in.
  const ranked = (issues, extra = {}) => next(fake({ issues, ...extra }), { me: 'codex', doClaim: false });
  job = await ranked([issue(10, undefined, { priority: 'none' }), issue(11, undefined, { priority: 'high' }), issue(12, undefined, { priority: 'urgent' })]);
  assert.equal(job.issue, 12);
  // Between equals, the one more work waits on, down the whole chain of "Blocked by" lines.
  const chain = () => [
    issue(20, undefined, { priority: 'high' }),
    issue(21, undefined, { priority: 'high' }),
    issue(22, ['couchy-ux/approved'], { body: 'Blocked by #21.' }), // not in focus itself: still waits on #21
    issue(23, ['couchy-ux/approved'], { body: 'Blocked by COUCHYUX-9 and #22.' }),
    issue(24, undefined, { priority: 'urgent', body: 'Blocked by #20.' }), // urgent, but waits on #20: not a candidate
  ];
  job = await ranked(chain(), { blockers: { 24: ['#20'] } });
  assert.equal(job.issue, 21, '#21 holds up #22 and #23; #20 holds up only #24');
  // Plane's blocking relations count too.
  job = await ranked(chain(), { blockers: { 24: ['#20'] }, blocking: { 20: [30, 31, 32] } });
  assert.equal(job.issue, 20);
  // Equal on both: the order they came in.
  job = await ranked([issue(41), issue(40)]);
  assert.equal(job.issue, 41);

  // A part of an item being built takes its parent's place: what waits on the parent, then the parent's age.
  const parts = (extra: Untyped = {}) => [
    issue(50, undefined, { id: 'i50', stage: 'started', created_at: ago(300) }),
    issue(51, undefined, { created_at: ago(200) }),
    issue(52, undefined, { parent: 'i50', created_at: ago(1) }),
    issue(53, ['couchy-ux/approved'], { body: 'Blocked by #50.', stage: 'backlog' }),
    issue(54, ['couchy-ux/approved'], { body: 'Blocked by #51.', stage: 'backlog' }),
    ...extra.more ?? [],
  ];
  job = await ranked(parts());
  assert.equal(job.issue, 52, 'one item waits on each, and its parent is older than #51');
  job = await ranked(parts({ more: [issue(55, ['couchy-ux/approved'], { body: 'Blocked by #51.', stage: 'backlog' })] }));
  assert.equal(job.issue, 51, 'more waits on #51');

  // A draft for work outside focus is not carried on; one in focus is.
  const draft = (n) => pull(70, ['swarm/pr'], { draft: true, body: `Part of #${n}`, head: { sha: 'sha70', ref: `codex/${n}` } });
  job = await next(fake({ issues: [issue(3, ['couchy-ux/approved'])], pulls: [draft(3)] }), { me: 'codex' });
  assert.equal(job.job, 'none');
  job = await next(fake({ issues: [issue(4)], pulls: [draft(4)] }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull, job.resumed], ['implement', 70, true]);
  // A non-draft PR outside focus is still reviewed and fixed, so written work lands.
  job = await next(fake({ issues: [issue(3, ['couchy-ux/approved'])], pulls: [pull(71, ['swarm/pr'], { body: 'Closes #3' })] }), { me: 'codex' });
  assert.deepEqual([job.job, job.pull], ['review', 71]);
});

test('labels from before the swarm/ namespace are read as today\'s and moved across', async () => {
  for (const [old, now] of [['agent/claude-2', 'swarm/agent/claude-2'], ['needs-human', 'swarm/needs-human'], ['merge/hold', 'swarm/hold'],
    ['focus', 'swarm/focus'], ['agent-desk', 'swarm/desk'], ['needs/ios-sim', 'swarm/needs/ios-sim']]) {
    assert.equal(canonical(old), now);
    assert.equal(oldName(now), old);
    assert.equal(canonical(now), now);
  }
  assert.equal(canonical('couchy-ux/approved'), 'couchy-ux/approved');
  assert.equal(oldName('area/app'), null);

  // An issue held under the old name is held: nobody else claims it, and its holder resumes it.
  const old = () => [issue(1, ['couchy-ux/approved', 'swarm/focus', 'agent/' + 'grok']), issue(2, ['couchy-ux/approved', 'swarm/focus', 'needs/' + 'ios-sim'])];
  assert.equal(await claim(fake({ issues: old() }), 1, 'codex'), false);
  assert.deepEqual([(await next(fake({ issues: old() }), { me: 'grok' })).issue, (await next(fake({ issues: old() }), { me: 'grok' })).resumed], [1, true]);
  assert.equal((await next(fake({ issues: old() }), { me: 'codex' })).job, 'none', 'the old needs/ label still gates');
  assert.equal(reviewedStatus(pull(9, ['swarm/pr', 'merge/' + 'hold']), []).description, 'Held: swarm/hold');

  // The sweep renames a label that only exists under its old name, and moves stragglers when both exist.
  const log = [];
  const gh = {
    labels: async () => ['agent/' + 'codex', 'needs-human', 'swarm/needs-human', 'area/app', 'swarm/focus'].map((name) => ({ name })),
    renameLabel: async (a, b) => log.push(`rename ${a} -> ${b}`),
    labelled: async (name) => (name === 'needs-human' ? [{ number: 7 }] : []),
    addLabel: async (n, name) => log.push(`add ${n} ${name}`),
    removeLabel: async (n, name) => log.push(`remove ${n} ${name}`),
  };
  const moved = await migrateLabels(gh);
  assert.deepEqual(log, ['rename agent/codex -> swarm/agent/codex', 'add 7 swarm/needs-human', 'remove 7 needs-human']);
  assert.equal(moved.length, 2);
});

test('the client looks for a swarm label under its old name too, and removes both', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(`${init.method} ${decodeURIComponent(url.replace('https://api.github.com/repos/o/r', ''))}`);
    const body = url.includes('labels=focus') ? [{ number: 2, created_at: '2026-01-01' }] : url.includes('labels=swarm') ? [{ number: 5, created_at: '2026-02-01' }] : [];
    return { ok: true, status: init.method === 'DELETE' ? 204 : 200, json: async () => body, text: async () => '' };
  };
  const gh = client({ token: 't', repo: 'o/r', fetchImpl });
  assert.deepEqual((await gh.openIssues(['swarm/focus'])).map((i) => i.number), [2, 5], 'both names, oldest first');
  await gh.removeLabel(9, 'swarm/agent/codex');
  assert.deepEqual(calls.filter((c) => c.startsWith('DELETE')), ['DELETE /issues/9/labels/swarm/agent/codex', 'DELETE /issues/9/labels/agent/codex']);
});

test('a claim under both the old name and today\'s is one holder; stale tools are detected', () => {
  const both = issue(763, ['couchy-ux/approved', 'agent/' + 'grok', 'swarm/agent/grok']);
  assert.deepEqual(providers(both), ['grok']);
  assert.equal(whyNotClaimable(both, {}), 'held by grok');

  const git = (differs) => (...a) => { if (a[0] === 'diff' && differs) throw new Error('exit 1'); return ''; };
  assert.equal(toolsStale(git(true)), true);
  assert.equal(toolsStale(git(false)), false);
});

test('a builder tick builds what is in focus first, and the rest when none of it is left; other ticks review focus first', async () => {
  const seq = issue(1412, ['swarm/focus'], { stage: 'backlog' });
  const issues = () => [issue(3, ['couchy-ux/approved']), seq, issue(1223, ['couchy-ux/approved']), issue(1224, ['couchy-ux/approved', 'swarm/agent/grok'])];
  const subIssues = { 1412: [1223, 1224] };
  const theirs = pull(60, ['swarm/pr'], { body: 'Closes #9', created_at: ago(5) });
  const theirsFocus = pull(61, ['swarm/pr'], { body: 'Closes #1224', created_at: ago(1) });

  // A builder skips the review and the older unfocused issue, and takes the focused one.
  let gh = fake({ issues: issues(), subIssues, pulls: [theirs, theirsFocus] });
  let job = await next(gh, { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.issue, job.focus], ['implement', 1223, 1412]);
  assert.deepEqual(gh.log, ['add 1223 swarm/agent/codex-focus-1']);
  // With nothing in focus left to take, it takes #3, which is free and outside focus.
  gh = fake({ issues: [issue(3, ['couchy-ux/approved']), seq], pulls: [theirs] });
  job = await next(gh, { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.issue, job.focus], ['implement', 3, null]);
  assert.deepEqual(gh.log, ['add 3 swarm/agent/codex-focus-1']);
  // A PR in focus that needs work comes first, whoever opened it.
  const mine = pull(62, ['swarm/pr'], { body: 'Closes #1223' });
  const red = (n) => ({ [`sha${n}`]: [{ name: 'check', conclusion: 'failure' }] });
  job = await next(fake({ issues: issues(), subIssues, pulls: [mine], checks: red(62) }), { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.pull], ['fix', 62]);
  // Work in focus comes before any outside it, whatever the step: a new item in focus before a failing PR that isn't.
  job = await next(fake({ issues: issues(), subIssues, pulls: [theirs], checks: red(60) }), { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.job, job.issue], ['implement', 1223]);
  // With none in focus left, that failing PR is its to fix, before it starts anything new outside focus.
  job = await next(fake({ issues: [issue(3, ['couchy-ux/approved']), seq], subIssues, pulls: [theirs], checks: red(60) }), { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.pull], ['fix', 60]);
  // A draft outside focus is carried on then too, when its work item is open to agents; then new work.
  const draft = (n, closes) => pull(n, ['swarm/pr'], { body: `Closes #${closes}`, draft: true });
  const outside = (extra = []) => [issue(3, ['couchy-ux/approved']), issue(4, ['couchy-ux/approved', ...extra])];
  job = await next(fake({ issues: outside(), pulls: [draft(63, 4)] }), { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.job, job.pull, job.issue, job.resumed], ['implement', 63, 4, true]);
  job = await next(fake({ issues: outside(['swarm/hands-off']), pulls: [draft(63, 4)] }), { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.job, job.issue, job.resumed], ['implement', 3, undefined], 'the owner keeps a draft paused with swarm/hands-off on its work item');
  // An ordinary tick still leaves both where they are: a draft and a new item outside focus wait.
  job = await next(fake({ issues: outside(), pulls: [draft(63, 4)] }), { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus is claimable']);
  // A draft outside focus is carried on only when its work item is ready to build and nothing hands either to a person.
  const builds = { me: 'codex-focus-1', role: 'builder', doClaim: false };
  const waits = async (why, item, labels = ['swarm/pr'], opts = {}) => {
    const d = pull(63, labels, { body: 'Closes #4', draft: true });
    job = await next(fake({ issues: [issue(3, ['couchy-ux/approved']), item], pulls: [d] }), { ...builds, ...opts });
    return [job.job, job.issue, job.resumed, why];
  };
  const four = (labels = [], extra = {}) => issue(4, ['couchy-ux/approved', ...labels], extra);
  for (const [why, item, labels] of [
    ['in Needs Human', four([], { stage: 'needs-human' })],
    ['in Backlog', four([], { stage: 'backlog' })],
    ['waiting for a design', four(['swarm/design'])],
    ['waiting for a task breakdown', four(['swarm/task-breakdown'])],
    ['handed to a person', four(['swarm/needs-human'])],
    ['needing what this sandbox lacks', four(['swarm/needs/ios-sim'])],
    ['its PR handed to a person', four(), ['swarm/pr', 'swarm/needs-human']],
  ] as Untyped[]) assert.deepEqual(await waits(why, item, labels), ['implement', 3, undefined, why]);
  assert.deepEqual(await waits('with what it needs', four(['swarm/needs/ios-sim']), ['swarm/pr'], { can: new Set(['ios-sim']) }), ['implement', 4, true, 'with what it needs']);
  // The same for an item a dead tick left its lock on: outside focus it is picked back up only when it is ready to build.
  const left = (extra = {}) => fake({ issues: [issue(4, ['couchy-ux/approved', 'swarm/agent/codex-focus-1'], extra)] });
  job = await next(left(), builds);
  assert.deepEqual([job.job, job.issue, job.resumed, job.claimed], ['implement', 4, true, true]);
  job = await next(left({ stage: 'needs-human' }), builds);
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus or outside it is claimable'], 'an unanswered handoff stays paused');
  // A draft whose work item another agent holds is that agent's: it holds the item's lock while it opens the draft.
  job = await next(fake({ issues: [issue(3, ['couchy-ux/approved']), four(['swarm/agent/grok'])], pulls: [draft(63, 4)] }), builds);
  assert.deepEqual([job.job, job.issue, job.resumed], ['implement', 3, undefined]);
  job = await next(fake({ issues: [issue(4, ['couchy-ux/approved', 'swarm/focus', 'swarm/agent/grok'])], pulls: [draft(63, 4)] }), { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus is claimable'], 'in focus too, for any tick');
  // When the other agent takes the item between the look and the claim, the claim is lost: the draft's lock comes back off, and it looks again.
  const raced = [four(), issue(3, ['couchy-ux/approved'])];
  gh = fake({ issues: raced, pulls: [draft(63, 4)], onAdd: (i) => i.number === 63 && raced[0].labels.push({ name: 'swarm/agent/grok' }) });
  job = await next(gh, { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.issue, job.resumed], ['implement', 3, undefined]);
  assert.deepEqual(gh.log, ['add 63 swarm/agent/codex-focus-1', 'remove 63 swarm/agent/codex-focus-1', 'add 3 swarm/agent/codex-focus-1']);
  // The owner's hands-off on a work item holds its PR too outside focus: a builder doesn't fix it there.
  const paused = () => fake({ issues: [issue(9, ['couchy-ux/approved', 'swarm/hands-off'])], pulls: [pull(60, ['swarm/pr'], { body: 'Closes #9' })], checks: red(60) });
  job = await next(paused(), builds);
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus or outside it is claimable']);
  job = await next(paused(), { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.pull], ['fix', 60], 'a general tick fixes PRs in or out of focus, as before');
  // Nothing in focus and nothing outside it: it stops, and says it looked at both.
  job = await next(fake({ issues: [seq] }), { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.why], ['none', 'nothing in focus or outside it is claimable']);
  // What it couldn't take is named once, not once for each look.
  job = await next(fake({ issues: [issue(5, ['couchy-ux/approved'], { body: 'Blocked by #6.' }), issue(6, ['couchy-ux/approved', 'swarm/agent/grok'])], blockers: { 5: [6] } }), { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual(job.skipped.map((s) => s.issue), [5]);

  // A role scoped to `focus` goes no further: with nothing in focus it stops, though #3 is free and PR 60 is failing.
  config.roles.strict = { functions: ['fix', 'resume', 'start'], scope: 'focus', heartbeat: true, aliases: [] };
  try {
    job = await next(fake({ issues: [issue(3, ['couchy-ux/approved']), seq], pulls: [theirs], checks: red(60) }), { me: 'codex-focus-1', role: 'strict' });
    assert.deepEqual([job.job, job.why], ['none', 'nothing in focus is claimable']);
  } finally {
    delete config.roles.strict;
  }
  // Across repositories: work in focus in the second comes before work outside focus in the first.
  const first = () => fake({ issues: [issue(3, ['couchy-ux/approved'])] });
  job = await nextAcross([first(), fake({ repo: 'getcouchy/couchy-agent', issues: [issue(12)] })], { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.repo, job.issue], ['getcouchy/couchy-agent', 12]);
  job = await nextAcross([first(), fake({ repo: 'getcouchy/couchy-agent' })], { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.repo, job.issue, job.focus], ['getcouchy/couchy', 3, null]);
  job = await nextAcross([fake(), fake({ repo: 'getcouchy/couchy-agent' })], { me: 'codex-focus-1', role: 'builder', doClaim: false });
  assert.deepEqual([job.job, job.why], ['none', 'getcouchy/couchy: nothing in focus or outside it is claimable; getcouchy/couchy-agent: nothing in focus or outside it is claimable']);
  // It turns auto-merge on for a PR in focus where reviewed is required, and leaves the others.
  job = await next(fake({ issues: issues(), subIssues, pulls: [theirs, mine], required: ['reviewed'] }), { me: 'codex-focus-1', role: 'builder' });
  assert.deepEqual([job.job, job.pull], ['merge', 62]);

  // An ordinary tick reviews the PR in focus before an older one that isn't.
  job = await next(fake({ issues: issues(), subIssues, pulls: [theirs, theirsFocus] }), { me: 'codex' });
  // focus names the item in focus that put the review first (spec, decision 6).
  assert.deepEqual([job.job, job.pull, job.focus], ['review', 61, 1412]);
});

test('swarm/hands-off takes an issue or a PR out of the agents\' hands', async () => {
  const red = { sha70: [{ name: 'check', conclusion: 'failure' }] };
  const mine = pull(70, ['swarm/pr', 'swarm/hands-off'], { body: 'Closes #1' });
  // Not fixed, reviewed or set to merge, and the issue it closes is not offered as new work.
  let gh = fake({ issues: [issue(1), issue(2, ['couchy-ux/approved', 'swarm/hands-off']), issue(3)], pulls: [mine], checks: red, required: ['reviewed'] });
  const job = await next(gh, { me: 'codex' });
  assert.deepEqual([job.job, job.issue], ['implement', 3]);
  assert.equal(isSwarmPull(mine), false);
  assert.equal(reviewedStatus(mine, []).state, 'success', 'the gate does not wait for an agent on it');
  // A person's PR with no swarm label keeps its issue out of the queue too.
  gh = fake({ issues: [issue(1), issue(3)], pulls: [pull(71, [], { body: 'Closes #1' })] });
  assert.equal((await next(gh, { me: 'codex' })).issue, 3);
});

test('every label the sweep creates has a description GitHub will accept', () => {
  for (const [name, color, description] of LABELS) {
    assert.ok(description.length <= 100, `${name}: ${description.length} characters`);
    assert.match(color, /^[0-9a-f]{6}$/);
    assert.ok(name.startsWith('swarm/'));
  }
});

const NO_QUEUE = { queue: { size: 0, items: [] }, rank: null };
// What a general tick's functions could take besides the job offered: nothing.
const READY0 = { fix: 0, resolve: 0, 'auto-merge': 0, review: 0, resume: 0, start: 0 };
/** Run an agent.ts command on fake clients and read back the one line it wrote to TICK_EVENTS_FILE, less its time. */
async function tickEvent(clients, cmd, args = [], role = 'general', more = {}) {
  const file = join(mkdtempSync(join(tmpdir(), 'tick-events-')), 'events.jsonl');
  const { out, event } = await run(cmd, args, { clients, me: 'codex', can: new Set(), role, ceiling: 45, minutes: 20, entry: 'agent.ts', ...more });
  await writeEvent(file, event);
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  const { at, ...line } = lines[0];
  assert.ok(at.endsWith('Z') && Math.abs(Date.parse(at) - Date.now()) < 60_000, at);
  return { out, line };
}

test('TICK_EVENTS_FILE: next writes the job it offered, with its title, and what it claimed', async () => {
  const home = 'getcouchy/couchy';
  const agent = 'getcouchy/couchy-agent';
  // The fewest requests left on any client, whichever has answered.
  const limited = (gh, left) => Object.assign(gh, { rateLimitRemaining: () => left });
  let { line } = await tickEvent([limited(fake({ issues: [issue(3)] }), 4900), limited(fake({ repo: agent }), 4870), limited(fake({ repo: 'o/r' }), null)], 'next');
  const three = { repo: home, number: 3, type: 'issue', title: 'Issue 3' };
  assert.deepEqual(line, { v: 1, cmd: 'next', role: 'general', job: 'implement', function: 'start', ...three, claimed: [three], queue: { size: 1, items: [{ key: 3, repo: home, priority: 'none', unblocks: 0 }] }, rank: 1, ready: READY0, rateLimitRemaining: 4870 });

  // A PR's job is on the PR; a fix takes its lock, a review takes none, and --look takes nothing.
  const red = { sha20: [{ name: 'check', conclusion: 'failure' }] };
  ({ line } = await tickEvent([fake({ pulls: [pull(20, ['swarm/pr'])], checks: red })], 'next'));
  const twenty = { repo: home, number: 20, type: 'pull', title: 'PR 20' };
  assert.deepEqual(line, { v: 1, cmd: 'next', role: 'general', job: 'fix', function: 'fix', ...twenty, claimed: [twenty], ...NO_QUEUE, ready: READY0, rateLimitRemaining: null });
  ({ line } = await tickEvent([fake({ issues: [issue(3)] }), fake({ repo: agent, pulls: [pull(13, ['swarm/pr'])] })], 'next'));
  assert.deepEqual(line, { v: 1, cmd: 'next', role: 'general', job: 'review', function: 'review', repo: agent, number: 13, type: 'pull', title: 'PR 13', claimed: [], queue: { size: 1, items: [{ key: 3, repo: home, priority: 'none', unblocks: 0 }] }, rank: null, ready: { ...READY0, start: 1 }, rateLimitRemaining: null });
  const looked = fake({ issues: [issue(3)] });
  ({ line } = await tickEvent([looked], 'next', ['--look']));
  assert.deepEqual([line.job, line.number, line.claimed, looked.log], ['implement', 3, [], []]);
  // A draft carried on is the PR's; my own lock on an issue with no PR is the issue's, held from now though taken before.
  ({ line } = await tickEvent([fake({ issues: [issue(1)], pulls: [pull(20, ['swarm/pr'], { draft: true, body: 'Closes #1' })] })], 'next'));
  assert.deepEqual([line.job, line.number, line.type, line.title, line.claimed], ['implement', 20, 'pull', 'PR 20', [twenty]]);
  const held = fake({ issues: [issue(4, ['couchy-ux/approved', 'swarm/focus', 'swarm/agent/codex'])] });
  ({ line } = await tickEvent([held], 'next'));
  const four = { repo: home, number: 4, type: 'issue', title: 'Issue 4' };
  assert.deepEqual([line.job, line.number, line.type, line.title, line.claimed, held.log], ['implement', 4, 'issue', 'Issue 4', [four], []]);

  // Nothing to do: why, and what was passed by in each repository.
  let out;
  ({ out, line } = await tickEvent([fake({ issues: [issue(4, ['couchy-ux/approved', 'swarm/focus', 'swarm/needs/design'])] }), fake({ repo: agent })], 'next'));
  assert.deepEqual(line, { v: 1, cmd: 'next', role: 'general', job: 'none', claimed: [], why: out.why, skipped: [{ repo: home, issue: 4, why: out.repos[0].skipped[0].why }], ...NO_QUEUE, ready: READY0, rateLimitRemaining: null });
  assert.match(line.skipped[0].why, /needs design/);
});

test('TICK_EVENTS_FILE: ready counts what the choice read last, under the scope it was made in', async () => {
  // A builder's one item in focus goes to alice the moment it claims it; it looks again, and takes work outside focus.
  const outside = (n) => issue(n, ['couchy-ux/approved']);
  const gh = fake({
    issues: [issue(1), outside(40), outside(41), outside(42)],
    onAdd: (i) => i.number === 1 && !i.labels.some((l) => l.name === 'swarm/agent/alice') && i.labels.push({ name: 'swarm/agent/alice' }),
  });
  // Each read is a copy, as a tracker's is: the first look's snapshot still has item 1 free.
  const read = gh.openIssues;
  gh.openIssues = async (labels) => structuredClone(await read(labels));
  const { out, line } = await tickEvent([gh], 'next', [], 'builder');
  assert.deepEqual([out.job, out.issue, out.focus], ['implement', 40, null]);
  assert.deepEqual(gh.log, ['add 1 swarm/agent/codex', 'remove 1 swarm/agent/codex', 'add 40 swarm/agent/codex']);
  assert.equal(line.ready.start, 2, 'the two others outside focus: not item 1, which the first look saw free');
  // The queue stays what is in focus, read through the same last look: nothing is left there.
  assert.deepEqual([line.queue.size, line.rank], [0, null]);
});

test('more --skip passes over a job, whatever its kind, and offers the next', async () => {
  const started = `--started=${new Date().toISOString()}`;
  const red = (...n) => Object.fromEntries(n.map((i) => [`sha${i}`, [{ name: 'check', conclusion: 'failure' }]]));
  const offer = async (clients, skip?) => {
    const { out, line } = await tickEvent(clients, 'more', [started, ...(skip ? [`--skip=${skip}`] : [])]);
    return { out, line, is: [out.job, out.pull ?? out.issue] };
  };

  // A fix; the next one, then a review, then a draft, then new work.
  const all = () => [fake({
    issues: [issue('COU-1'), issue('COU-2'), issue('COU-9')], checks: red(20, 21),
    pulls: [pull(20, ['swarm/pr']), pull(21, ['swarm/pr']), pull(30, ['swarm/pr']), pull(40, ['swarm/pr'], { draft: true, body: 'Closes COU-9' })],
  })];
  assert.deepEqual((await offer(all())).is, ['fix', 20]);
  assert.deepEqual((await offer(all(), '20')).is, ['fix', 21]);
  assert.deepEqual((await offer(all(), '20,21')).is, ['review', 30]);
  assert.deepEqual((await offer(all(), '20,21,30')).is, ['implement', 40]);
  assert.deepEqual((await offer(all(), '20,21,30,40')).is, ['implement', 'COU-1']);
  assert.deepEqual((await offer(all(), '20,21,30,COU-9')).is, ['implement', 'COU-1'], "a draft goes by its work item's key too");
  assert.deepEqual((await offer(all(), '20,21,30,40,COU-1')).is, ['implement', 'COU-2']);
  const { out } = await offer(all(), '20,21,30,40,COU-1,COU-2');
  assert.deepEqual([out.job, out.why], ['none', 'getcouchy/couchy: nothing in focus is claimable but what you passed over']);
  assert.deepEqual(out.repos[0].skipped.map((i) => [i.issue, i.why]), [['COU-1', 'you passed over it'], ['COU-2', 'you passed over it'], ['COU-9', 'PR #40 is already open for it']]);

  // A lock of mine that couldn't come off doesn't bring back what I passed over.
  const stuck = fake({ issues: [issue('COU-1', ['swarm/focus', 'swarm/agent/codex']), issue('COU-2')] });
  assert.equal((await nextAcross([stuck], { me: 'codex', doClaim: false, skip: new Set(['COU-1']) })).issue, 'COU-2');

  // An older key still names it, in a draft's body too, and a number is a pull request in its own repository.
  assert.deepEqual((await offer([fake({ issues: [issue('COU-1', undefined, { aliases: ['COUCHYUX-7'] }), issue('COU-2')] })], 'COUCHYUX-7')).is, ['implement', 'COU-2']);
  assert.equal((await offer([fake({ issues: [issue('COU-9', undefined, { aliases: ['COUCHYUX-9'] })], pulls: [pull(40, ['swarm/pr'], { draft: true, body: 'Closes COUCHYUX-9' })] })], 'COU-9')).out.job, 'none');
  const two = () => [fake({ pulls: [pull(13, ['swarm/pr'])] }), fake({ repo: 'getcouchy/couchy-agent', pulls: [pull(13, ['swarm/pr'])] })];
  assert.equal((await offer(two(), '13')).out.repo, 'getcouchy/couchy-agent');
  assert.equal((await offer(two(), 'getcouchy/couchy-agent#13')).out.repo, 'getcouchy/couchy');

  // Auto-merge is put right whatever was passed over: it takes a moment, and leaving it on can merge held work.
  const held = fake({ pulls: [pull(50, ['swarm/pr', 'swarm/hold'], { auto_merge: {} })] });
  assert.deepEqual((await offer([held], '50')).is, ['hold', 50]);
  await assert.rejects(offer(all(), 'nonsense'), UsageError);
});

test('a job says how to pass over it, and the line says what was', async () => {
  const gh = () => Object.assign(fake({ issues: [issue('COU-1'), issue('COU-2')] }), { setStage: async () => {} });
  const { out: first } = await tickEvent([gh()], 'next');
  assert.match(first.pass, /^node agent\.ts more --started=\S+Z --skip=COU-1$/);
  assert.equal(first.then, first.pass.replace(' --skip=COU-1', ''));

  const started = new Date().toISOString();
  const { out, line } = await tickEvent([gh()], 'more', [`--started=${started}`, '--wrote=57', '--skip=COU-1,20']);
  assert.equal(out.then, `node agent.ts more --started=${started} --wrote=57 --skip=COU-1,20`);
  assert.equal(out.pass, `${out.then},COU-2`);
  assert.deepEqual([line.passed, line.number, line.rank, line.queue.size], [['COU-1', 'getcouchy/couchy#20'], 2, 2, 2], 'the queue still has what was passed over');
  assert.ok(!('passed' in (await tickEvent([gh()], 'more', [`--started=${started}`])).line));
  assert.match((await tickEvent([fake(), fake({ repo: 'o/r', issues: [issue('COU-1')] })], 'more', [`--started=${started}`])).out.fit, /run claim COU-1 first/);
  assert.match((await tickEvent([fake(), fake({ repo: 'o/r', pulls: [pull(13, ['swarm/pr'])] })], 'more', [`--started=${started}`])).out.pass, /--skip=o\/r#13$/);

  // What takes a moment isn't passed over.
  const held = fake({ pulls: [pull(50, ['swarm/pr', 'swarm/hold'], { auto_merge: {} })] });
  assert.ok(!('pass' in (await tickEvent([held], 'next')).out));
});

test('more --skip passes over task-breakdown work too', async () => {
  const wanted = (key) => issue(key, ['swarm/task-breakdown']);
  const opts = { me: 'claude-task-breakdown-1', role: 'pm', doClaim: false };
  assert.equal((await nextAcross([fake({ issues: [wanted('COU-1'), wanted('COU-2')] })], { ...opts, skip: new Set(['COU-1']) })).issue, 'COU-2');
  const held = issue('COU-1', ['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1']);
  assert.equal((await nextAcross([fake({ issues: [held, wanted('COU-2')] })], { ...opts, skip: new Set(['COU-1']) })).issue, 'COU-2');
});

test('TICK_EVENTS_FILE: more and finish write what they released, with titles', async () => {
  const home = 'getcouchy/couchy';
  const mine = () => fake({ issues: [issue(1, ['couchy-ux/approved', 'swarm/agent/codex'])], pulls: [pull(50, ['swarm/pr', 'swarm/agent/codex'])] });
  const released = [{ repo: home, number: 1, type: 'issue', title: 'Issue 1' }, { repo: home, number: 50, type: 'pull', title: 'PR 50' }];
  let { out, line } = await tickEvent([mine()], 'more', [`--started=${new Date().toISOString()}`]);
  assert.deepEqual(line, { v: 1, cmd: 'more', role: 'general', job: 'review', function: 'review', repo: home, number: 50, type: 'pull', title: 'PR 50', released, ...NO_QUEUE, ready: READY0, rateLimitRemaining: null });
  assert.deepEqual(out.released, ['getcouchy/couchy#1', 'getcouchy/couchy#50'], 'what it prints is unchanged');
  ({ line } = await tickEvent([fake({ issues: [issue(3)] })], 'more', [`--started=${new Date(Date.now() - 3_600_000).toISOString()}`]));
  assert.deepEqual(line, { v: 1, cmd: 'more', role: 'general', job: 'none', released: [], why: '60 minutes into this tick (limit 20)', skipped: [], rateLimitRemaining: null });

  const agent = fake({ repo: 'getcouchy/couchy-agent', issues: [issue(12, ['couchy-ux/approved', 'swarm/agent/codex'])] });
  ({ out, line } = await tickEvent([mine(), agent], 'finish'));
  assert.deepEqual(line, { v: 1, cmd: 'finish', role: 'general', released: [...released, { repo: 'getcouchy/couchy-agent', number: 12, type: 'issue', title: 'Issue 12' }], rateLimitRemaining: null });
  assert.deepEqual(out, { finished: true, released: ['getcouchy/couchy#1', 'getcouchy/couchy#50', 'getcouchy/couchy-agent#12'] });
});

test('TICK_EVENTS_FILE: claim and release write the item, typed and titled, and the outcome', async () => {
  const agent = 'getcouchy/couchy-agent';
  const clients = () => [fake({ issues: [issue(3)] }), fake({ repo: agent, pulls: [pull(13, ['swarm/pr', 'swarm/agent/grok'], { pull_request: {} }), pull(14, ['swarm/pr', 'swarm/agent/codex'], { pull_request: {} })] })];
  let { out, line } = await tickEvent(clients(), 'claim', ['3']);
  const three = { repo: 'getcouchy/couchy', number: 3, type: 'issue', title: 'Issue 3' };
  assert.deepEqual(line, { v: 1, cmd: 'claim', role: 'general', ...three, claimed: [three], rateLimitRemaining: null });
  ({ out, line } = await tickEvent(clients(), 'claim', [`${agent}#13`]));
  assert.equal(out.claimed, false);
  assert.deepEqual(line, { v: 1, cmd: 'claim', role: 'general', repo: agent, number: 13, type: 'pull', title: 'PR 13', claimed: [], lost: true, rateLimitRemaining: null });

  const both = clients();
  ({ out, line } = await tickEvent(both, 'release', [`${agent}#14`, 'blocked on #9']));
  const fourteen = { repo: agent, number: 14, type: 'pull', title: 'PR 14' };
  assert.deepEqual(line, { v: 1, cmd: 'release', role: 'general', ...fourteen, released: [fourteen], rateLimitRemaining: null });
  assert.deepEqual(both[1].log, ['remove 14 swarm/agent/codex', 'comment 14']);

  // A title GitHub didn't give costs the field, not the line.
  ({ line } = await tickEvent([fake({ issues: [issue(3, undefined, { title: undefined })] })], 'claim', ['3']));
  const bare = { repo: 'getcouchy/couchy', number: 3, type: 'issue' };
  assert.deepEqual(line, { v: 1, cmd: 'claim', role: 'general', ...bare, claimed: [bare], rateLimitRemaining: null });
});

test('TICK_EVENTS_FILE: a pull request names its work item, and a work item its open pull requests', async () => {
  const home = 'getcouchy/couchy';
  const gh = () => fake({
    issues: [issue('COUCHYUX-7', ['couchy-ux/approved', 'swarm/focus', 'swarm/agent/codex'])],
    pulls: [
      pull(50, ['swarm/pr', 'swarm/agent/codex'], { body: 'Part of COUCHYUX-7 (1 of 2)' }),
      pull(51, ['swarm/pr'], { body: 'Closes COUCHYUX-7.', pull_request: {} }),
      pull(52, ['swarm/pr'], { body: 'Closes #3', pull_request: {} }),
    ],
  });
  const seven = { repo: home, number: 7, type: 'issue', key: 'COUCHYUX-7', title: 'Issue COUCHYUX-7', pulls: [50, 51] };
  const fifty = { repo: home, number: 50, type: 'pull', title: 'PR 50', workItem: 'COUCHYUX-7' };
  let { line } = await tickEvent([gh()], 'finish');
  assert.deepEqual(line, { v: 1, cmd: 'finish', role: 'general', released: [seven, fifty], rateLimitRemaining: null });

  // The command's own item carries it too; a PR that names no work item by key carries nothing.
  const one = { repo: home, number: 51, type: 'pull', title: 'PR 51', workItem: 'COUCHYUX-7' };
  ({ line } = await tickEvent([gh()], 'claim', ['51']));
  assert.deepEqual(line, { v: 1, cmd: 'claim', role: 'general', ...one, claimed: [one], rateLimitRemaining: null });
  ({ line } = await tickEvent([gh()], 'claim', ['52']));
  assert.deepEqual([line.workItem, line.pulls, line.claimed], [undefined, undefined, [{ repo: home, number: 52, type: 'pull', title: 'PR 52' }]]);

  // Open pull requests that can't be read cost the links, not the line.
  const closed = Object.assign(gh(), { openPulls: async () => { throw new Error('403'); } });
  ({ line } = await tickEvent([closed], 'release', ['COUCHYUX-7']));
  const bare = { repo: home, number: 7, type: 'issue', key: 'COUCHYUX-7' };
  assert.deepEqual(line, { v: 1, cmd: 'release', role: 'general', ...bare, released: [bare], rateLimitRemaining: null });
});

test('TICK_EVENTS_FILE unset: nothing is written or asked of GitHub; a failed write is not the command\'s', async () => {
  const gh = fake({ issues: [issue(3)] });
  let asked = 0;
  gh.issue = async () => { asked++; return issue(3); };
  const { out, event } = await run('release', ['3'], { clients: [gh], me: 'codex' });
  assert.deepEqual(out, { repo: 'getcouchy/couchy', issue: 3, released: true });
  await writeEvent(undefined, event);
  await writeEvent('', event);
  assert.equal(asked, 0);

  const errors = [];
  const error = console.error;
  console.error = (m) => errors.push(m);
  try {
    await writeEvent(join(mkdtempSync(join(tmpdir(), 'tick-events-')), 'missing', 'events.jsonl'), event);
  } finally {
    console.error = error;
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^events: ENOENT/);
});

test('needs-human and hold: the comment, then the label, then the line the runner counts', async () => {
  const agent = 'getcouchy/couchy-agent';
  const comments = {};
  const home = fake({ issues: [issue(3)], comments });
  const other = fake({ repo: agent, pulls: [pull(13, ['swarm/pr'], { pull_request: {} })] });
  let { out, line } = await tickEvent([home, other], 'needs-human', ['3', 'Keep the old rows or drop them? I would keep them.']);
  assert.deepEqual(home.log, ['comment 3', 'add 3 swarm/needs-human'], 'the comment first: the item must say why before it waits on a person');
  assert.equal(comments[3][0].body, 'Keep the old rows or drop them? I would keep them.\n\n<!-- agent: codex -->');
  assert.deepEqual(out, { repo: 'getcouchy/couchy', issue: 3, label: 'swarm/needs-human', commented: true, labelled: true });
  assert.deepEqual(line, { v: 1, cmd: 'needs-human', role: 'general', repo: 'getcouchy/couchy', number: 3, type: 'issue', title: 'Issue 3', why: 'Keep the old rows or drop them? I would keep them.', rateLimitRemaining: null });

  ({ out, line } = await tickEvent([home, other], 'hold', [`${agent}#13`, 'Waits for #12 to merge.']));
  assert.deepEqual(other.log, ['comment 13', 'add 13 swarm/hold']);
  assert.deepEqual(line, { v: 1, cmd: 'hold', role: 'general', repo: agent, number: 13, type: 'pull', title: 'PR 13', why: 'Waits for #12 to merge.', rateLimitRemaining: null });

  // A step that fails stops it there, says how far it got, and writes nothing.
  const broken = (step) => Object.assign(fake({ issues: [issue(3)] }), { [step]: async () => { throw new Error(`${step}: 502`); } });
  let gh = broken('comment');
  let r = await run('needs-human', ['3', 'Which one?'], { clients: [gh], me: 'codex' });
  assert.deepEqual([r.out.commented, r.out.labelled, r.out.error, r.event, gh.log], [false, false, 'comment: 502', null, []], 'no label without its comment');
  gh = broken('addLabel');
  r = await run('hold', ['3', 'Waits for #12.'], { clients: [gh], me: 'codex' });
  assert.deepEqual([r.out.commented, r.out.labelled, r.out.error, r.event], [true, false, 'addLabel: 502', null]);

  await assert.rejects(run('hold', ['3'], { clients: [fake()], me: 'codex' }), UsageError, 'what it waits for is required');
  await assert.rejects(run('needs-human', ['nope', 'Which?'], { clients: [fake()], me: 'codex' }), UsageError);
  await assert.rejects(run('shaped', [], { clients: [fake()], me: 'codex' }), /submit needs a work item's key/, 'the old name of submit still runs it');
});

test('task breakdown: a task-breakdown tick takes what the owner labelled, in focus first, then by priority; builders leave it alone', async () => {
  const ask = (n, extra = {}) => issue(n, ['swarm/task-breakdown'], { stage: 'backlog', ...extra });
  assert.equal(requestKind(issue(1, ['swarm/task-breakdown', 'swarm/design'])), 'design', 'design breaks it down too');
  assert.equal(requestKind(issue(1)), null);
  assert.equal(whyNotBreakdown(ask(1)), null);
  assert.equal(whyNotBreakdown(ask(1, { stage: 'unstarted' })), null, 'Todo work can be broken down');
  assert.match(whyNotBreakdown(ask(1, { stage: 'started' })), /Backlog and Todo/);
  assert.match(whyNotBreakdown(issue(1, ['swarm/task-breakdown', 'swarm/agent/claude-1'], { stage: 'backlog' })), /held by claude-1/);
  assert.match(whyNotBreakdown(issue(1, ['swarm/design', 'swarm/needs-human'], { stage: 'backlog' })), /needs-human/);
  assert.match(whyNotClaimable(issue(1, ['swarm/focus', 'swarm/task-breakdown']), {}), /waiting for swarm\/task-breakdown/);

  const breakdown = { me: 'claude-task-breakdown-1', role: 'pm' };
  const queue = () => [
    ask(10, { priority: 'urgent' }),
    issue(11, ['swarm/design'], { stage: 'backlog', priority: 'low' }),
    issue(12, ['swarm/task-breakdown', 'swarm/focus'], { stage: 'backlog', priority: 'none' }),
    issue(13), // ready to build, but a task-breakdown tick builds nothing
  ];
  let job = await next(fake({ issues: queue() }), { ...breakdown, doClaim: false });
  assert.deepEqual([job.job, job.kind, job.issue, job.focus], ['task-breakdown', 'task-breakdown', 12, 12], 'in focus first, whatever its priority');
  const gh = fake({ issues: queue().filter((i) => i.number !== 12) });
  job = await nextAcross([gh], breakdown);
  assert.deepEqual([job.job, job.issue, job.claimed], ['task-breakdown', 10, true], 'then priority');
  assert.deepEqual(gh.log, ['add 10 swarm/agent/claude-task-breakdown-1']);
  job = await next(gh, breakdown);
  assert.deepEqual([job.issue, job.resumed], [10, true], 'its own comes back first');
  job = await next(fake({ issues: [issue(13), issue(14, ['swarm/task-breakdown'], { stage: 'started' })] }), breakdown);
  assert.deepEqual([job.job, job.why, job.skipped], ['none', 'nothing is waiting for task breakdown', [{ issue: 14, why: 'in started: task breakdown is for Backlog and Todo' }]]);
  // A builder skips a Todo item that is waiting for task breakdown.
  job = await next(fake({ issues: [issue(20, ['swarm/focus', 'swarm/design']), issue(21)] }), { me: 'claude-1', doClaim: false });
  assert.equal(job.issue, 21);
});

test('architect: an architect tick takes only swarm/tech-design work; a task-breakdown tick and a builder leave it alone', async () => {
  const td = (n, extra = {}) => issue(n, ['swarm/tech-design'], { stage: 'backlog', ...extra });
  assert.equal(requestKind(td(1)), 'tech-design');
  assert.equal(requestKind(issue(1, ['swarm/tech-design', 'swarm/task-breakdown'])), 'tech-design', 'the technical design comes before the breakdown');
  assert.equal(whyNotBreakdown(td(1)), null);
  assert.match(whyNotClaimable(issue(1, ['swarm/tech-design']), {}), /waiting for swarm\/tech-design/);

  const architect = { me: 'claude-architect-1', role: 'architect' };
  const queue = () => [td(30, { priority: 'low' }), issue(31, ['swarm/task-breakdown'], { stage: 'backlog', priority: 'urgent' }), issue(32)];
  let job = await next(fake({ issues: queue() }), { ...architect, doClaim: false });
  assert.deepEqual([job.job, job.kind, job.issue], ['task-breakdown', 'tech-design', 30], 'its own kind, whatever else is more urgent');
  const gh = fake({ issues: queue() });
  job = await next(gh, architect);
  assert.deepEqual([job.issue, job.claimed], [30, true]);
  assert.deepEqual(gh.log, ['add 30 swarm/agent/claude-architect-1']);
  job = await next(fake({ issues: queue() }), { me: 'claude-task-breakdown-1', role: 'pm', doClaim: false });
  assert.deepEqual([job.kind, job.issue], ['task-breakdown', 31], 'a task-breakdown tick never takes a technical design');
  job = await next(fake({ issues: [issue(31, ['swarm/task-breakdown'], { stage: 'backlog' })] }), architect);
  assert.deepEqual([job.job, job.why], ['none', 'nothing is waiting for a technical design'], 'and an architect takes nothing else');
  // A finished one keeps its label, in Review until its design PR merges: nobody takes it.
  const finished = () => [td(33, { stage: 'qa' })];
  for (const who of [architect, { me: 'claude-task-breakdown-1', role: 'pm' }, { me: 'claude-1' }]) {
    assert.equal((await next(fake({ issues: finished() }), { ...who, doClaim: false })).job, 'none');
  }
  // A builder skips a Todo item that waits for its technical design.
  job = await next(fake({ issues: [issue(40, ['swarm/focus', 'swarm/tech-design']), issue(41)] }), { me: 'claude-1', doClaim: false });
  assert.equal(job.issue, 41);
});

test('sweep: a task-breakdown lock on Backlog work is fine; the desk lists work waiting for task breakdown', async () => {
  const issues = [
    issue(1, ['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1'], { stage: 'backlog', updated_at: ago(1) }),
    issue(2, ['swarm/design'], { stage: 'backlog', updated_at: ago(6) }),
    issue(3, ['swarm/task-breakdown'], { stage: 'backlog', updated_at: ago(1) }), // not waiting long yet
    issue(6, ['couchy-ux/approved', 'swarm/agent/claude-2'], { stage: 'backlog', updated_at: ago(1) }),
  ];
  const lockedAt = (name) => [{ event: 'labeled', label: { name }, created_at: ago(0.5) }];
  const { overdue } = await sweep(fake({ issues, events: { 1: lockedAt('swarm/agent/claude-task-breakdown-1'), 6: lockedAt('swarm/agent/claude-2') } }), { now: NOW, limits: LIMITS });
  const keys = overdue.map((o) => o.key);
  assert.ok(!keys.includes('unapproved:1'));
  assert.ok(keys.includes('unapproved:6'), 'a builder holding Backlog work still is');
  assert.deepEqual(overdue.filter((o) => o.section === 'Waiting for task breakdown').map((o) => o.line), ['#2 Issue 2 (design)']);
});

test('the queue ranks ready items across repositories, mine included', async () => {
  const couchy = fake({
    issues: [issue(1, undefined, { priority: 'low' }), issue(2, undefined, { priority: 'none' }), issue(4, undefined, { priority: 'urgent' }),
      issue(5, ['swarm/focus', 'swarm/agent/grok'], { priority: 'urgent' }), issue(6, ['swarm/focus', 'swarm/agent/codex'], { priority: 'high' }),
      issue(7, undefined, { priority: 'none' })],
    blockers: { 4: ['#99'] }, blocking: { 7: [2] },
  });
  const agent = fake({ repo: 'getcouchy/couchy-agent', issues: [issue(3, undefined, { priority: 'urgent' })] });
  const q = await queueOf([couchy, agent], { me: 'codex' });
  assert.deepEqual(q.map((i) => i.key), [3, 6, 1, 7, 2], 'blocked and held by others are out; unblocks breaks the tie');
  assert.deepEqual(q[3], { key: 7, repo: 'getcouchy/couchy', priority: 'none', unblocks: 1 });
  assert.deepEqual(couchy.log, [], 'reading the queue changes nothing');
});

test('a repository that cannot be read costs its items, not the queue', async () => {
  const gone = Object.assign(fake(), { openIssues: async () => { throw Object.assign(new Error('no'), { status: 404 }); } });
  assert.deepEqual((await queueOf([fake({ issues: [issue(1)] }), gone], { me: 'codex' })).map((i) => i.key), [1]);
});

test('TICK_EVENTS_FILE: next says where its offer ranked, and caps the queue at 20', async () => {
  const issues = Array.from({ length: 25 }, (_, i) => issue(i + 1));
  const { line } = await tickEvent([fake({ issues })], 'next');
  assert.deepEqual([line.number, line.rank, line.queue.size, line.queue.items.length], [1, 1, 25, 20]);
});

test('TICK_EVENTS_FILE: a queue that cannot be read costs its fields, not the line', async () => {
  // The queue reads through the same snapshot as the choice, so only what the
  // queue alone reads can fail it: what waits on an item the agent passed over.
  const gh = fake({ issues: [issue(3), issue(4)] });
  const blocking = gh.blocking;
  gh.blocking = async (i) => { if (i.number === 3) throw new Error('GitHub is down'); return blocking(i); };
  const { line } = await tickEvent([gh], 'more', [`--started=${new Date().toISOString()}`, '--skip=3']);
  assert.deepEqual([line.job, line.number, 'queue' in line, 'rank' in line], ['implement', 4, false, false]);
});

test('a snapshot reads each thing once per command, and a fresh one reads again', async () => {
  const calls = [];
  const gh = fake({ issues: [issue(3), issue(4)], pulls: [pull(20, ['swarm/pr'], { body: 'Closes #9' })] });
  for (const name of ['openPulls', 'openIssues', 'checks', 'reviews', 'commit', 'requiredChecks', 'blockers']) {
    const read = gh[name];
    gh[name] = async (...args) => { calls.push(name); return read(...args); };
  }
  const view = snapshot(gh);
  assert.equal(snapshot(view), view, 'a snapshot of a snapshot is the same one');
  await next(view, { me: 'codex', doClaim: false });
  await queueOf([view], { me: 'codex' });
  const count = (name) => calls.filter((c) => c === name).length;
  assert.deepEqual(['openPulls', 'checks', 'reviews', 'commit', 'requiredChecks'].map(count), [1, 1, 1, 1, 1]);
  assert.equal(count('openIssues'), 2, 'all of them, and those labelled swarm/focus');
  assert.equal(count('blockers'), 2, 'one per candidate');
  await view.fresh().openPulls();
  assert.equal(count('openPulls'), 2);
  // Writes and the read a claim is decided on go to the client.
  await view.addLabel(3, 'swarm/agent/codex');
  assert.deepEqual(gh.log, ['add 3 swarm/agent/codex']);
  assert.equal(providers(await view.issue(3))[0], 'codex');
});

test("TICK_EVENTS_FILE: a line carries the tools' commit when it is known", async () => {
  const { event } = await run('finish', [], { clients: [fake()], me: 'codex', can: new Set(), role: 'general', ceiling: 45, minutes: 20, entry: 'agent.ts', swarm: '0123456789ab' });
  assert.equal((await event()).swarm, '0123456789ab');
});

test('toolsCommit reads a copy of origin/main by its directory name', () => {
  assert.equal(toolsCommit('/tmp/swarm-tools-0123456789ab/lib'), '0123456789ab');
  assert.match(toolsCommit(), /^[0-9a-f]{12}$/, 'this checkout');
  assert.equal(toolsCommit(tmpdir()), null);
});

test("TICK_EVENTS_FILE: a line says what is left of the tracker's complexity budget, once it is known", async () => {
  const left = (n) => Object.assign(fake(), { workItemsComplexityRemaining: () => n });
  assert.equal((await tickEvent([left(9000), left(120000), left(null)], 'finish')).line.trackerComplexityRemaining, 9000);
  assert.equal('trackerComplexityRemaining' in (await tickEvent([left(null)], 'finish')).line, false);
});

test('sweep: each function in use says what of its work is overdue, in the order the roles name them', async () => {
  const labeled = (name, h) => ({ event: 'labeled', label: { name }, created_at: ago(h) });
  const gh = () => fake({
    issues: [
      issue(4, undefined, { updated_at: ago(6) }), // ready for long
      issue(7, ['swarm/needs-human'], { stage: 'needs-human', updated_at: ago(2) }), // needs a person
      issue(8, ['swarm/design', 'swarm/agent/claude-pm-1'], { stage: 'needs-human', updated_at: ago(2) }), // a pm lock left in Needs Human
      issue(9, ['swarm/task-breakdown'], { stage: 'backlog', updated_at: ago(6) }),
    ],
    pulls: [pull(30, ['swarm/pr'], { created_at: ago(9) }), pull(31, ['swarm/pr'], { created_at: ago(9) })],
    checks: { sha31: [{ name: 'check', conclusion: 'failure', completed_at: ago(3) }] },
    pushed: { sha31: ago(4) },
    events: { 8: [labeled('swarm/agent/claude-pm-1', 0.5)] },
  });
  const { overdue } = await sweep(gh(), { now: NOW, limits: LIMITS });
  assert.deepEqual([...new Set(overdue.map((o) => o.section))], [
    'Claims', 'Pull requests that need work', 'Pull requests waiting for review', 'Waiting for an agent', 'Waiting for task breakdown', 'Needs you',
  ]);
  // A lock is expected only where a function takes the item: a pm tick's in Backlog or Todo, not in Needs Human.
  assert.match(overdue.find((o) => o.key === 'unapproved:8').line, /held by claude-pm-1 but is not ready \(it is in needs-human\)/);

  // A function no role runs flags nothing; one that is new flags its own, with nothing asked of the sweep.
  const nudge: Untyped = { name: 'nudge', overdue: async (view) => (await view.openPulls()).map((p) => ({ section: 'Pull requests to nudge', key: `nudge:${p.number}`, line: `${refText(p.number)} wants a nudge.`, number: p.number })) };
  const only = await sweep(gh(), { now: NOW, limits: LIMITS, functions: [FUNCTIONS.review, nudge] });
  assert.deepEqual(only.overdue.map((o) => o.key), ['unapproved:8', 'review:30', 'nudge:30', 'nudge:31', 'human:7']);
});

test('github: auto-merge goes on and off by GraphQL, by number, and a refusal is thrown with its status', async () => {
  const sent = [];
  let answer: Untyped = { data: { enablePullRequestAutoMerge: { clientMutationId: null } } };
  const fetchImpl = async (url, opts) => {
    sent.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    // The pulls GitHub lists carry the id its mutations take.
    const pulls = [{ number: 1, node_id: 'PR_1' }];
    const json = url.includes('/pulls/2') ? { number: 2, node_id: 'PR_2' } : url.includes('/pulls?') ? pulls : answer;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => json };
  };
  const gh = client({ token: 't', repo: 'o/r', fetchImpl });
  await gh.openPulls();
  await gh.enableAutoMerge(1, 'squash');
  assert.equal(sent.length, 2, 'the id of a pull it listed is remembered: no read for it');
  assert.equal(sent[1].url, 'https://api.github.com/graphql');
  assert.match(sent[1].body.query, /enablePullRequestAutoMerge/);
  assert.deepEqual(sent[1].body.variables, { id: 'PR_1', method: 'SQUASH' });
  await gh.disableAutoMerge(1);
  assert.match(sent[2].body.query, /disablePullRequestAutoMerge/);
  // A number it has never returned is read once for its id.
  await gh.disableAutoMerge(2);
  assert.deepEqual([sent[3].url, sent[4].body.variables], ['https://api.github.com/repos/o/r/pulls/2', { id: 'PR_2' }]);
  answer = { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] };
  await assert.rejects(gh.enableAutoMerge(1), (e: Untyped) => e.status === 403 && /not accessible/.test(e.message));
});

test('auto-merge moves to the sweep and jobs/reviewed.ts once the tools keep it, and stays the ticks\' until then', async () => {
  const ok = (h) => [{ body: '<!-- agent: grok verdict: ok -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(h) }];
  const board = (over: Untyped = {}) => {
    const gh = fake({
      pulls: [
        pull(40, ['swarm/pr'], { node_id: 'PR_40', created_at: ago(9) }), // reviewed ok, auto-merge off
        pull(41, ['swarm/pr', 'swarm/hold'], { node_id: 'PR_41', auto_merge: {} }), // held, yet set to merge
        pull(42, [], { node_id: 'PR_42' }), // a person's
      ],
      reviews: { 40: ok(6), 41: ok(6), 42: ok(6) },
    });
    // By number, as the adapter takes it; the log names the id it would find, as GitHub's does.
    const id = (n) => gh.pulls.find((p) => p.number === n).node_id;
    gh.enableAutoMerge = async (n) => { gh.log.push(`auto-merge on ${id(n)}`); if (over.refuse) throw Object.assign(new Error('graphql: Resource not accessible by integration'), { status: 403 }); };
    gh.disableAutoMerge = async (n) => { gh.log.push(`auto-merge off ${id(n)}`); };
    return gh;
  };
  const noTick = Object.values(FUNCTIONS).filter((f) => f.name !== 'auto-merge');

  // While a role runs it, the sweep only lists, as before.
  let gh = board();
  let result = await sweep(gh, { now: NOW, limits: LIMITS });
  assert.ok(!gh.log.some((l) => l.startsWith('auto-merge')));
  assert.ok(result.overdue.some((o) => o.key === 'merge:40') && result.overdue.some((o) => o.key === 'held:41'));

  // Once the tools keep it (merge.keptBy), the sweep turns it on and off, says so in the log, and lists nothing it changed.
  gh = board();
  result = await sweep(gh, { now: NOW, limits: LIMITS, functions: noTick, keepMerge: true });
  assert.deepEqual(gh.log.filter((l) => l.startsWith('auto-merge')), ['auto-merge on PR_40', 'auto-merge off PR_41']);
  assert.deepEqual(result.merges, ['#40: auto-merge on: merges by squash once its checks pass.', '#41: auto-merge off: `swarm/hold`: its author is holding it.']);
  assert.deepEqual([result.fixedCounts.auto_merge_on, result.fixedCounts.auto_merge_off], [1, 1]);
  assert.ok(!result.overdue.some((o) => ['merge', 'held'].includes(o.kind)));
  assert.equal(result.pulls.find((p) => p.number === 40).state, 'merging', 'its state follows');

  // What GitHub refuses (an App that may not merge) is listed, with why.
  result = await sweep(board({ refuse: true }), { now: NOW, limits: LIMITS, functions: noTick, keepMerge: true });
  assert.match(result.overdue.find((o) => o.key === 'merge:40').line, /couldn't turn auto-merge on: graphql: Resource not accessible by integration/);

  // jobs/reviewed.ts does the same as it posts the status, within its two minutes.
  gh = board();
  const pr = (await gh.openPulls())[0];
  const { line } = await status(gh, pr, { keepMerge: true });
  assert.match(line, /^#40: success \(Reviewed ok\); approved; auto-merge on$/);
  assert.deepEqual((await status(board(), pr, {})).line, '#40: success (Reviewed ok); approved', 'not while the ticks keep it');
  // A ready PR's checks are read, to see none failed; one not ready isn't, and an error is said on the line, not thrown.
  const asked = [];
  gh = board();
  gh.checks = async (sha) => { asked.push(sha); throw new Error('GitHub is down'); };
  const [ready, held] = await gh.openPulls();
  assert.match((await status(gh, ready, { keepMerge: true })).line, /^#40: success \(Reviewed ok\); approved; auto-merge not looked at: GitHub is down$/);
  await status(gh, { ...held, auto_merge: null, labels: L('swarm/pr', 'swarm/hold') }, { keepMerge: true });
  assert.deepEqual(asked, ['sha40'], 'a held PR would not be set to merge whatever its checks say');
});

test('jobs/reviewed.ts merges a PR GitHub won\'t set to merge because nothing is left to wait for, and only that one', async () => {
  const CLEAN = 'graphql: Pull request Pull request is in clean status';
  const ok = (extra = {}) => [{ body: '<!-- agent: grok verdict: ok -->', state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(6), ...extra }];
  const passed = [{ name: 'check', status: 'completed', conclusion: 'success', started_at: ago(7) }];
  // One PR, reviewed `ok` with its check passed before auto-merge was ever tried: GitHub refuses to turn it on.
  const board = ({ labels = ['swarm/pr'], extra = {}, reviews = ok(), checks = passed, required = ['reviewed', 'check'], refusal = CLEAN, diffs = {} }: Untyped = {}) => {
    const gh = fake({ pulls: [pull(40, labels, { state: 'open', ...extra })], reviews: { 40: reviews }, checks: { sha40: checks }, required, diffs });
    gh.enableAutoMerge = async (n) => { gh.log.push(`auto-merge on ${n}`); throw Object.assign(new Error(refusal), { status: 422 }); };
    gh.disableAutoMerge = async (n) => { gh.log.push(`auto-merge off ${n}`); };
    gh.mergePull = async (n, sha, method) => { gh.log.push(`merge ${n} ${sha} ${method}`); };
    // Read alone, a PR says whether GitHub can merge it now; a list doesn't.
    const listed = gh.pulls[0];
    gh.pull = async () => ({ ...listed, mergeable_state: 'clean' });
    return gh;
  };
  const tried = (gh) => gh.log.filter((l) => /^(auto-merge|merge) /.test(l));
  const run = async (gh, over = {}) => (await status(gh, { ...(await gh.openPulls())[0], ...over }, { keepMerge: true })).line;

  // Where `reviewed` is required: merged by the repository's method, at the head that was judged, after its approval.
  let gh = board();
  assert.equal(await run(gh), '#40: success (Reviewed ok); approved; merged by squash: nothing left for auto-merge to wait for');
  assert.deepEqual(gh.log.filter((l) => /^(review|auto-merge|merge) /.test(l)), ['review 40 ok', 'auto-merge on 40', 'merge 40 sha40 squash']);
  // And where it isn't, once the verdict comes after the checks.
  gh = board({ required: [] });
  assert.match(await run(gh), /; merged by squash/);
  assert.deepEqual(tried(gh), ['auto-merge on 40', 'merge 40 sha40 squash']);
  // Not while the ticks keep auto-merge.
  gh = board();
  await status(gh, (await gh.openPulls())[0], {});
  assert.deepEqual(tried(gh), []);

  // Any other refusal is said as before and merges nothing: a check that failed or still runs, an App that may not merge.
  for (const refusal of ['graphql: Pull request Pull request is in unstable status', 'graphql: Resource not accessible by integration']) {
    gh = board({ refusal });
    assert.equal(await run(gh), `#40: success (Reviewed ok); approved; auto-merge not turned on: ${refusal}`);
    assert.deepEqual(tried(gh), ['auto-merge on 40']);
  }

  // Only with its status green on this run. A required check whose real run hasn't passed:
  gh = board({ checks: [{ name: 'check', status: 'completed', conclusion: 'failure', started_at: ago(7) }] });
  assert.match(await run(gh), /^#40: pending \(Reviewed ok\. check failed\).*auto-merge not turned on/);
  assert.deepEqual(tried(gh), ['auto-merge on 40']);
  // an `ok` given for what the PR was before it changed (lib/outdated.ts):
  gh = board({ reviews: ok({ commit_id: 'old' }), diffs: { old: { files: [{ filename: 'a', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }] }, sha40: { files: [{ filename: 'a', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+c' }] } } });
  assert.match(await run(gh), /^#40: pending \(Changed since its review/);
  assert.deepEqual(tried(gh), ['auto-merge on 40']);
  // a hold, a wait on a person, a `changes`, no verdict at all:
  for (const over of [{ labels: ['swarm/pr', 'swarm/hold'] }, { labels: ['swarm/pr', 'swarm/needs-human'] }, { reviews: [{ ...ok()[0], body: '<!-- agent: grok verdict: changes -->' }] }, { reviews: [] }]) {
    gh = board(over);
    assert.doesNotMatch(await run(gh), /^#40: success|merged/);
    assert.ok(!tried(gh).some((l) => l.startsWith('merge ')), JSON.stringify(over));
  }
  // The same where `reviewed` isn't required, and there a failed check keeps auto-merge from being tried at all.
  for (const over of [{ labels: ['swarm/pr', 'swarm/hold'] }, { reviews: [] }, { checks: [{ name: 'lint', status: 'completed', conclusion: 'failure', started_at: ago(7) }] }]) {
    gh = board({ required: [], ...over });
    await run(gh);
    assert.deepEqual(tried(gh), [], JSON.stringify(over));
  }

  // Only a PR auto-merge would have gone on for: never a draft, a person's, a review-only or a hands-off one, nor a bot's without `swarm/pr`.
  for (const over of [{ extra: { draft: true } }, { labels: [] }, { labels: ['swarm/pr', 'swarm/review-only'] }, { labels: ['swarm/pr', 'swarm/hands-off'] }, { labels: [], extra: { user: { login: 'orca-couchy-builder[bot]', type: 'Bot' } } }]) {
    gh = board(over);
    assert.doesNotMatch(await run(gh), /merge/);
    assert.deepEqual(tried(gh), [], JSON.stringify(over));
  }

  // It is read again just before: a push, another base, a hold put on, a draft or a close since the run began merges nothing.
  // Nor does anything but GitHub's own word that it can merge now: its rules may not stop an App that can bypass them.
  for (const [now, said] of [
    [{ head: { sha: 'newer' } }, '; not merged: pushed to since it was judged'],
    [{ labels: L('swarm/pr', 'swarm/hold') }, '; not merged: changed since it was judged'],
    [{ labels: L('swarm/pr', 'swarm/hands-off') }, '; not merged: changed since it was judged'],
    [{ draft: true }, '; not merged: changed since it was judged'],
    [{ auto_merge: { merge_method: 'squash' } }, '; not merged: changed since it was judged'],
    [{ base: { ref: 'project/other' } }, '; not merged: changed since it was judged'],
    [{ mergeable_state: 'blocked' }, '; not merged: GitHub says it is blocked, not clean'],
    [{ mergeable_state: 'unstable' }, '; not merged: GitHub says it is unstable, not clean'],
    [{ mergeable_state: 'unknown' }, '; not merged: GitHub says it is unknown, not clean'],
    [{ mergeable_state: undefined }, '; not merged: GitHub says it is unknown, not clean'],
    [{ state: 'closed' }, ''],
  ] as [Untyped, string][]) {
    gh = board({ extra: { base: { ref: 'main' } } });
    const listed = (await gh.openPulls())[0];
    gh.pull = async () => ({ ...listed, mergeable_state: 'clean', ...now });
    assert.equal(await run(gh), `#40: success (Reviewed ok); approved${said}`);
    assert.deepEqual(tried(gh), ['auto-merge on 40'], JSON.stringify(now));
  }

  // What GitHub's own rules refuse (or a head that moved under the merge) is said on the line, not thrown: the status is posted all the same.
  gh = board();
  gh.mergePull = async () => { throw Object.assign(new Error('PUT /pulls/40/merge: 405 {"message":"Required status check \\"smoke\\" is expected."}'), { status: 405 }); };
  assert.match(await run(gh), /^#40: success \(Reviewed ok\); approved; not merged: PUT \/pulls\/40\/merge: 405 /);
  assert.ok(gh.log.includes('status sha40 success'));
});

test("verdicts name their function: the review's says `verdict`, another its own name", () => {
  assert.deepEqual(markerIn('LGTM <!-- agent: codex verdict: ok -->'), { agent: 'codex', fn: 'review', verdict: 'ok' });
  assert.deepEqual(markerIn('<!-- agent: grok ui-review: changes -->'), { agent: 'grok', fn: 'ui-review', verdict: 'changes' });
  assert.deepEqual(markerIn('<!-- agent: grok -->'), { agent: 'grok', fn: null, verdict: null });
  assert.equal(verdictMarker('codex', 'review', 'ok'), '<!-- agent: codex verdict: ok -->');
  assert.equal(verdictMarker('codex', 'ui-review', 'changes'), '<!-- agent: codex ui-review: changes -->');
  const pr = pull(20, ['swarm/pr']);
  const said = (body, h) => by({ body, state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(h) });
  const reviews = [said('<!-- agent: grok verdict: ok -->', 3), said('<!-- agent: grok ui-review: changes -->', 2)];
  assert.equal(lastVerdict(pr, reviews).verdict, 'ok', 'a ui-review verdict is not the review\'s');
  assert.equal(lastVerdict(pr, reviews, 'ui-review').verdict, 'changes');
  assert.equal(needsReview(pr, [reviews[0]], ago(4), 'ui-review'), true, 'the review\'s verdict is no ui-review');
  assert.equal(needsReview(pr, [reviews[1]], ago(4)), true, 'nor the other way round');
  // Any function's `changes` since the push is the author's turn, and holds an ungated merge.
  assert.deepEqual(fixReasons(pr, { reviews, pushedAt: ago(5) }), ['changes requested (ui-review)']);
  assert.match(whyNotMerge(pr, { reviews }).why, /its latest ui-review verdict asks for changes/);
});

test('reviewed: every gate that applies has its part; red over waiting over green, and no gate waits', () => {
  const pr = pull(20, ['swarm/pr']);
  const said = (body) => by({ body, state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(1) });
  const both = [verdictGate(), verdictGate('ui-review')];
  const ok = said('<!-- agent: grok verdict: ok -->');
  assert.deepEqual(reviewedStatus(pr, [ok]), { state: 'success', description: 'Reviewed ok' }, 'the review\'s alone, as before');
  assert.deepEqual(reviewedStatus(pr, [ok], both), { state: 'pending', description: 'Waiting for a ui-review verdict' });
  assert.deepEqual(reviewedStatus(pr, [ok, said('<!-- agent: codex ui-review: ok -->')], both), { state: 'success', description: 'Reviewed ok; ui-review: ok' });
  assert.deepEqual(reviewedStatus(pr, [said('<!-- agent: codex ui-review: changes -->')], both), { state: 'failure', description: 'The latest ui-review verdict asks for changes' });
  const onlyUi = (p) => (labelNames(p).includes('platform/web') ? verdictGate('ui-review')(p, []) : null);
  assert.deepEqual(reviewedStatus(pr, [ok], [onlyUi]), { state: 'pending', description: 'No role runs a function that reviews it' }, 'never let through for want of a gate');
  assert.equal(reviewedStatus(pull(21, []), [], []).state, 'success', 'a person\'s PR is no gate\'s');
});

test('done: a review is given by the tools, with its marker; a job with nothing to write takes the lock off', async () => {
  const posted = [];
  const gh = fake({ issues: [issue('COU-4', ['swarm/focus', 'swarm/agent/codex'])], pulls: [pull(21, ['swarm/pr'], { body: 'Closes COU-4' })] });
  gh.createReview = async (n, body, verdict) => { posted.push([n, body, verdict]); };
  const go = (args) => run('done', args, { clients: [gh], me: 'codex', can: new Set(), role: 'general', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  let { out, event } = await go(['21', '--verdict=ok', 'Meets', 'all', 'four', 'checks.']);
  assert.deepEqual(posted, [[21, 'Meets all four checks.\n\n<!-- agent: codex verdict: ok -->', 'ok']], 'a PR is the review\'s, unless --as says');
  assert.deepEqual(out, { function: 'review', pull: 21, reviewed: true, verdict: 'ok' });
  const line = await event();
  assert.deepEqual([line.cmd, line.function, line.verdict, line.number, line.type], ['done', 'review', 'ok', 21, 'pull']);
  // GitHub won't let an agent approve a PR its own bot opened: the verdict goes as a comment, its marker and all.
  posted.length = 0;
  gh.createReview = async (n, body, verdict) => { if (verdict) throw Object.assign(new Error('422 Can not approve your own pull request'), { status: 422 }); posted.push([n, body, verdict]); };
  await go(['21', '--verdict=changes', 'Breaks sign-in.']);
  assert.deepEqual(posted, [[21, 'Breaks sign-in.\n\n<!-- agent: codex verdict: changes -->', undefined]]);
  gh.createReview = async (n, body, verdict) => { posted.push([n, body, verdict]); };
  await assert.rejects(go(['21', '--verdict=maybe', 'Hmm.']), (e) => e instanceof UsageError && /--verdict=ok or --verdict=changes/.test(e.message));
  await assert.rejects(go(['21', '--as=review', '--verdict=ok']), (e) => e instanceof UsageError && /needs the review itself/.test(e.message));
  await assert.rejects(go(['21', '--as=reveiw']), (e) => e instanceof UsageError && /no such function/.test(e.message));
  // A work item is the general role's resume's (or start's): neither writes anything, so done is the lock off.
  ({ out } = await go(['COU-4']));
  assert.deepEqual(out, { function: 'resume', done: true, released: ['COU-4'] });
  assert.ok(gh.log.includes('remove COU-4 swarm/agent/codex'));
  // What none of the role's functions works on needs --as.
  await assert.rejects(run('done', ['21', '--verdict=ok', 'Fine.'], { clients: [gh], me: 'codex', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' }),
    (e) => e instanceof UsageError && /none of the pm role's functions works on 21; say which with --as/.test(e.message));
});

test('a review job carries the done that gives its verdict', async () => {
  const { out } = await tickEvent([fake({ pulls: [pull(21, ['swarm/pr'])] })], 'next');
  assert.equal(out.job, 'review');
  assert.equal(out.done, 'node agent.ts done 21 --as=review --verdict=<ok|changes> --body=<review.md>');
  const fix = await tickEvent([fake({ pulls: [pull(22, ['swarm/pr'])], checks: { sha22: [{ name: 'check', conclusion: 'failure' }] } })], 'next');
  assert.equal('done' in fix.out, false, 'a fix has nothing for done to write: then takes its lock off');
});

test("done on a pm's work item is its submit, found from the item's label", async () => {
  const gh = fake({ issues: [issue('COU-7', ['swarm/task-breakdown', 'swarm/agent/codex'], { stage: 'backlog' })] });
  const { out, event } = await run('done', ['COU-7', 'Rewrote it; three slices.'], { clients: [gh], me: 'codex', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.deepEqual(out, { function: 'breakdown', key: 'COU-7', submitted: true, released: ['COU-7'] });
  assert.deepEqual(gh.log, ['comment COU-7', 'remove COU-7 swarm/task-breakdown', 'remove COU-7 swarm/agent/codex']);
  const line = await event();
  assert.deepEqual([line.function, line.key, line.released.map((r) => r.key)], ['breakdown', 'COU-7', ['COU-7']]);
});

// Merged work, as the tracker has it in Review: closed, with the labels it shipped under.
const inReview = (key, labels = ['area/app'], extra = {}) => issue(key, labels, { stage: 'qa', state: 'closed', ...extra });
const shippedIn = (key, number, sha) => ({
  links: { [key]: [{ url: `https://github.com/getcouchy/couchy/pull/${number}` }] },
  merged: { [number]: { number, body: `Closes ${key}`, merged_at: ago(31), merge_commit_sha: sha, html_url: `https://github.com/getcouchy/couchy/pull/${number}` } },
});
const UI_TICK = { me: 'claude-ui-1', can: new Set(), role: 'ui', ceiling: 90, minutes: 60, entry: 'agent.ts' };
/** Run `fn` with a ui role in the settings: the test settings have none, as the deployment's own do. */
async function withUiRole(fn) {
  config.roles.ui = { functions: ['ui-review'], scope: 'all', heartbeat: true, aliases: [], tick: { minutes: 60, ceiling: 90 } };
  try {
    return await fn();
  } finally {
    delete config.roles.ui;
  }
}

test('ui-review: merged work in Review waits for a walk until a verdict stands on it', async () => {
  const ui = FUNCTIONS['ui-review'];
  const board = () => fake({
    qa: [
      inReview('COU-7', ['area/app', 'swarm/agent/claude-ui-1']),
      inReview('COU-1'),
      inReview('COU-2', ['area/app', 'qa-verdict/pass']),
      inReview('COU-3', ['area/app', 'qa-verdict/fail']),
      inReview('COU-4', ['swarm/tech-design'], { state: 'open' }),
      inReview('COU-5', ['area/app', 'swarm/hands-off']),
      inReview('COU-6', ['area/app', 'swarm/agent/claude-ui-2']),
      inReview('COU-8', ['qa-verdict/not-judged']),
    ],
    ...shippedIn('COU-1', 40, 'abc1234def'),
  });
  const ctx = (over = {}) => ({ me: 'claude-ui-1', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all', ...over });
  // Mine first (a lock a dead tick left), then what waits, as the tracker orders it. A `fail` still on an item in
  // Review is from before its fix merged, so it waits again. A design, the owner's own, another agent's and what
  // has a verdict are not its work.
  let found = await ui.candidates(snapshot(board()), ctx());
  assert.deepEqual(found.map((c) => [c.ref, c.why, c.mine ?? false]), [['COU-7', null, true], ['COU-1', null, false], ['COU-3', null, false]]);
  found = await ui.candidates(snapshot(board()), ctx({ skip: new Set(['COU-1']) }));
  assert.deepEqual(found.map((c) => [c.ref, c.why]), [['COU-7', null], ['COU-3', null], ['COU-1', 'you passed over it']]);
  // Never two roles on the same work: a session that wrote the PR doesn't walk it.
  found = await ui.candidates(snapshot(board()), ctx({ wrote: new Set([40]) }));
  assert.deepEqual(found.filter((c) => c.why).map((c) => [c.ref, c.why]), [['COU-1', 'this session wrote a pull request that closes it']]);
  // The order is the sweep's record of each merge, oldest first: that item holds the verified commit. The tracker's
  // own order (longest unchanged) is only for what the sweep has no record of yet.
  const records = { 'COU-3': { pull: 41, sha: 'm41', at: ago(90) }, 'COU-1': { pull: 40, sha: 'm40', at: ago(31) }, 'COU-2': { pull: 42, sha: 'm42', at: ago(200) } };
  const withDesk = fake({
    issues: [issue('COU-90', ['swarm/desk'], { stage: 'backlog', title: 'Agent desk' })],
    qa: [inReview('COU-9'), inReview('COU-1'), inReview('COU-2', ['qa-verdict/pass']), inReview('COU-3')],
    comments: { 'COU-90': [{ id: 1, body: `<!-- swarm-waiting: ${JSON.stringify(records)} -->`, created_at: ago(1), updated_at: ago(1) }] },
  });
  found = await ui.candidates(snapshot(withDesk), ctx());
  assert.deepEqual(found.map((c) => c.ref), ['COU-3', 'COU-1', 'COU-9'], 'COU-2 has a verdict, whatever its record says');
  // The ui role's next locks the item where it is, and its job carries what the walk needs.
  await withUiRole(async () => {
    const gh = fake({ qa: [inReview('COU-1')], ...shippedIn('COU-1', 40, 'abc1234def') });
    const { out, event } = await run('next', [], { clients: [gh], ...UI_TICK });
    assert.deepEqual([out.job, out.function, out.issue, out.claimed, out.contains], ['ui-review', 'ui-review', 'COU-1', true, 'abc1234def']);
    assert.deepEqual(out.shipped.map((p) => p.pull), [40]);
    assert.match(out.how, /on main at or after abc1234 \(#40, its last merge\).*at 1440×900 and at 390×844/);
    assert.equal(out.done, 'node agent.ts done COU-1 --as=ui-review --verdict=<pass|partial|fail|not-judged> --at=<the commit you walked> --body=<what you checked.md>');
    assert.equal(out.minutesToCeiling, 90);
    assert.ok(gh.log.includes('add COU-1 swarm/agent/claude-ui-1'));
    const line = await event();
    assert.deepEqual([line.role, line.job, line.key, line.claimed.map((c) => c.key)], ['ui', 'ui-review', 'COU-1', ['COU-1']]);
    // finish takes the lock off, though the item is closed.
    assert.deepEqual(await releaseAll(gh, 'claude-ui-1'), [{ number: 'COU-1', type: 'issue', title: 'Issue COU-1' }]);
    const none = await run('next', ['--look'], { clients: [fake({ qa: [inReview('COU-2', ['qa-verdict/partial'])] })], ...UI_TICK });
    assert.deepEqual([none.out.job, none.out.why], ['none', 'getcouchy/couchy: no merged work waits for a ui-review']);
  });
});

test('done --as=ui-review: the verdict goes on the work item, a fail goes back to Todo, and a stale checkout is refused', async () => {
  const board = (over: Untyped = {}) => fake({
    issues: [issue('COU-9')],
    qa: [inReview('COU-1', ['area/app', 'swarm/agent/claude-ui-1']), inReview('COU-2', ['area/app', 'qa-verdict/partial', 'swarm/agent/claude-ui-1']), inReview('COU-6', ['swarm/agent/claude-ui-2'])],
    ...shippedIn('COU-1', 40, 'abc1234def'),
    ...over,
  });
  await withUiRole(async () => {
    const go = (gh, args) => run('done', args, { clients: [gh], ...UI_TICK });
    // A pass: the comment with its marker, the label, the lock off; the item stays in Review.
    let gh = board();
    let { out, event } = await go(gh, ['COU-1', '--verdict=pass', '--at=1a2b3c4', 'Every check holds at both sizes.']);
    assert.deepEqual(out, { function: 'ui-review', issue: 'COU-1', verdict: 'pass', at: '1a2b3c4', stage: 'qa', released: ['COU-1'] });
    assert.deepEqual(gh.log, ['contains 1a2b3c4 abc1234def', 'comment COU-1', 'add COU-1 qa-verdict/pass', 'remove COU-1 swarm/agent/claude-ui-1']);
    assert.equal((await gh.comments('COU-1'))[0].body, 'Every check holds at both sizes.\n\n<!-- agent: claude-ui-1 ui-review: pass at 1a2b3c4 -->');
    const line = await event();
    assert.deepEqual([line.function, line.key, line.verdict, line.released.map((r) => r.key)], ['ui-review', 'COU-1', 'pass', ['COU-1']]);
    const ui = FUNCTIONS['ui-review'];
    const left = await ui.candidates(snapshot(gh), { me: 'claude-ui-1', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all' });
    assert.deepEqual(left.map((c) => c.ref), [], 'a verdict stands on COU-1 now, as one does on COU-2: neither waits');
    // A fail takes the earlier verdict's label off first (the group takes one), and sends the item to Todo.
    ({ out } = await go(gh, ['COU-2', '--as=ui-review', '--verdict=fail', '--at=1a2b3c4', 'Save stays off with one choice.']));
    assert.deepEqual([out.verdict, out.stage], ['fail', 'unstarted']);
    assert.deepEqual(gh.log.slice(4), ['comment COU-2', 'remove COU-2 qa-verdict/partial', 'add COU-2 qa-verdict/fail', 'stage COU-2 unstarted', 'remove COU-2 swarm/agent/claude-ui-1']);
    // What it refuses, writing nothing.
    gh = board({ contains: () => false });
    const refused = async (args, why) => assert.rejects(go(gh, args), (e) => e instanceof UsageError && why.test(e.message), String(why));
    await refused(['COU-1', '--verdict=ok', '--at=1a2b3c4', 'Fine.'], /takes --verdict=pass, partial, fail or not-judged/);
    await refused(['40', '--as=ui-review', '--verdict=pass', '--at=1a2b3c4', 'Fine.'], /is for a merged work item \(ABC-12\), not pull request 40/);
    await refused(['COU-1', '--verdict=pass', 'Fine.'], /needs --at=<commit>/);
    await refused(['COU-1', '--verdict=pass', '--at=1a2b3c4'], /needs what you checked/);
    await refused(['COU-9', '--as=ui-review', '--verdict=pass', '--at=1a2b3c4', 'Fine.'], /COU-9 is not merged work in Review \(it is in unstarted\)/);
    await refused(['COU-6', '--as=ui-review', '--verdict=pass', '--at=1a2b3c4', 'Fine.'], /COU-6 is held by claude-ui-2/);
    await refused(['COU-1', '--verdict=pass', '--at=1a2b3c4', 'Fine.'], /--at=1a2b3c4 doesn't contain abc1234 \(#40, its last merge\), so it lacks work of COU-1/);
    assert.deepEqual(gh.log, ['contains 1a2b3c4 abc1234def']);
    gh = board({ contains: () => { throw Object.assign(new Error('Not Found'), { status: 404 }); } });
    await assert.rejects(go(gh, ['COU-1', '--verdict=pass', '--at=1a2b3c4', 'Fine.']), /getcouchy\/couchy has no such commit/);
  });
});

test('ui-review: work that shipped in its project\'s squashed PR is walked, and its verdict taken, at that PR\'s merge or after it', async () => {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const pr = (number, h, sha, head, base, body = '') => ({ number, title: `PR ${number}`, labels: [], body, merged_at: ago(h), merge_commit_sha: sha, html_url: `https://github.com/getcouchy/couchy/pull/${number}`, head: { ref: head }, base: { ref: base } });
  const into = pr(40, 30, '40cafe0', 'b40', branch, 'Closes COU-1');
  const ship = pr(80, 20, '80cafe0', branch, 'main');
  const empty = pr(81, 5, '81cafe0', branch, 'main'); // the same branch again, with nothing new in it
  const before = pr(79, 40, '79cafe0', branch, 'main'); // and an earlier ship, from before the item's work
  // Which merges each commit has in it. The squash leaves #40's own in the branch alone.
  const has = { aaaaaa1: ['79cafe0'], bbbbbb2: ['40cafe0'], ccccccc3: ['79cafe0', '80cafe0'] };
  // The project's ships are found by its branch: they are neither linked to the item nor among the last closed PRs.
  const board = (from, extra = {}) => fake({
    qa: [inReview('COU-1', ['area/app'], { project: { id: 'p1', name: 'Graph functions' }, ...extra })],
    links: { 'COU-1': [{ url: into.html_url }] }, merged: { 40: into }, from,
    contains: (at, sha) => has[at].includes(sha),
  });
  const ctx = { me: 'claude-ui-1', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all' };
  await withUiRole(async () => {
    const go = (gh, at) => run('done', ['COU-1', '--as=ui-review', '--verdict=pass', `--at=${at}`, 'Every check holds.'], { clients: [gh], ...UI_TICK });
    const shipped = [empty, ship, into, before];
    const { out } = await run('next', [], { clients: [board(shipped)], ...UI_TICK });
    assert.equal(out.contains, '80cafe0');
    assert.match(out.how, /on main at or after 80cafe0 \(#80, its project's, which shipped its last merge, #40\)/);
    // Main with the ship in it, though not the item PR's own merge commit nor the empty ship.
    let gh = board(shipped);
    assert.deepEqual((await go(gh, 'ccccccc3')).out.verdict, 'pass');
    assert.ok(gh.log.includes('add COU-1 qa-verdict/pass'));
    // Main from before the ship, and the project's branch: neither is main with the work in it.
    for (const at of ['aaaaaa1', 'bbbbbb2']) {
      gh = board(shipped);
      await assert.rejects(go(gh, at), (e) => e instanceof UsageError && /doesn't contain 80cafe0 \(#80, its project's, which shipped its last merge, #40\), so it lacks work of COU-1/.test(e.message), at);
      assert.deepEqual(gh.log, [`contains ${at} 80cafe0`], 'nothing written');
    }
    // Not shipped since it merged into the branch: nothing to walk on main, so it is not offered, and no commit will do.
    gh = board([into, before]);
    const [none] = await FUNCTIONS['ui-review'].candidates(snapshot(gh), ctx);
    assert.match(none.why, /^#40 merged into its project's branch, and no merged pull request from that branch into main is found since/);
    await assert.rejects(go(gh, 'bbbbbb2'), /COU-1 can't be given a verdict yet: #40 merged into its project's branch/);
    assert.deepEqual(gh.log, []);
  });
});

test('a ui-review\'s fail is the feedback the builder who takes the item back is given', async () => {
  const at = (h, body) => ({ id: h, body, created_at: ago(h), updated_at: ago(h) });
  const gh = fake({
    issues: [issue('COU-1', ['swarm/focus', 'qa-verdict/fail'])],
    ...shippedIn('COU-1', 40, 'abc1234def'),
    comments: { 'COU-1': [
      at(40, 'Looks good.'),
      at(3, 'Save stays off with one choice.\n\n<!-- agent: claude-ui-1 ui-review: fail at 1a2b3c4 -->'),
      at(2, 'Released by codex: out of time\n\n<!-- agent: codex -->'),
      at(1, 'QA by Claude: pass.\n\n<!-- agent: claude-ui-2 ui-review: pass at 1a2b3c4 -->'),
    ] },
  });
  const { returned } = await returnedFrom(gh, (await gh.openIssues())[0]);
  assert.deepEqual(returned.feedback.map((f) => f.text.split('\n')[0]), ['Save stays off with one choice.'], 'not what was said before the merge, nor an agent\'s other comments');
  assert.match(returned.how, /This came back from QA: #40 shipped it, and the feedback says what failed/);
  const job = await next(gh, { me: 'codex', doClaim: false });
  assert.deepEqual([job.job, job.issue, job.returned.feedback.length], ['implement', 'COU-1', 1]);
  assert.equal('ui' in job, false, 'no build job asks for a label on its PR any more');
});

test('work that came back from QA is started before new work, in focus or not, by a builder too', async () => {
  const waiting = { 'COU-3': { pull: 40, sha: 'm40', at: ago(30), failed: true }, 'COU-8': { pull: 41, sha: 'm41', at: ago(20) } };
  const board = (repo?) => fake({
    repo,
    issues: [
      issue('COU-1', ['swarm/focus'], { priority: 'urgent' }),
      issue('COU-2', ['area/app', 'qa-verdict/fail'], { created_at: ago(50) }), // a ui-review failed it
      issue('COU-3', ['area/app'], { stage: 'started', created_at: ago(90) }), // the owner sent it back: the sweep's record says so
      issue('COU-4', ['area/app']), // new, and out of focus: nobody starts it
      issue('COU-5', ['area/app', 'qa-verdict/fail', 'swarm/agent/grok']), // somebody is fixing it
      issue('COU-90', ['swarm/desk'], { stage: 'backlog', title: 'Agent desk' }),
    ],
    comments: { 'COU-90': [{ id: 1, body: `The Agent sweep reads this back on its next run.\n\n<!-- swarm-waiting: ${JSON.stringify(waiting)} -->`, created_at: ago(1), updated_at: ago(1) }] },
  });
  const ctx = { me: 'codex', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all' };
  const found = await FUNCTIONS.start.candidates(snapshot(board()), ctx);
  // What came back first, the older of them first, then what is in focus. One somebody holds is theirs.
  assert.deepEqual(found.map((c) => [c.ref, c.why, c.weight]), [['COU-3', null, 2], ['COU-2', null, 2], ['COU-1', null, 1]]);
  for (const role of ['general', 'builder']) {
    const job = await next(board(), { me: 'codex', role, doClaim: false });
    assert.deepEqual([job.job, job.issue, job.focus], ['implement', 'COU-3', null], role);
  }
  assert.deepEqual((await queueOf([board()], { me: 'codex' })).map((i) => i.key), ['COU-3', 'COU-2', 'COU-1'], 'the queue a run is refilled from counts them');
  // Across repositories too: one that came back anywhere comes before new work in the home repository.
  const home = fake({ issues: [issue('COU-11', ['swarm/focus'], { priority: 'urgent' })] });
  const job = await nextAcross([home, board('getcouchy/couchy-agent')], { me: 'codex', doClaim: false });
  assert.deepEqual([job.repo, job.issue], ['getcouchy/couchy-agent', 'COU-3']);
  // Nobody taking it is overdue like any work in focus; new work out of focus still isn't.
  const late = (await sweep(board(), { now: NOW, limits: LIMITS })).overdue.filter((o) => o.kind === 'ready').map((o) => o.number);
  assert.deepEqual(late, ['COU-1', 'COU-2', 'COU-3']);
  // A desk that can't be read leaves the label to say, and costs nothing else.
  const blind = board();
  blind.comments = async () => { throw new Error('502'); };
  const fromLabels = await FUNCTIONS.start.candidates(snapshot(blind), ctx);
  assert.deepEqual(fromLabels.map((c) => c.ref), ['COU-2', 'COU-1']);
});

test('sweep: a ui tick\'s lock in Review lapses like any other, and the owner\'s list is what has a verdict', async () => {
  const functions = Object.values(FUNCTIONS).filter((f) => f.name !== 'auto-merge');
  const labeled = (name, h) => [{ event: 'labeled', label: { name }, created_at: ago(h) }];
  const gh = fake({
    qa: [
      inReview('COU-1', ['area/app'], { updated_at: ago(30) }),
      inReview('COU-2', ['area/app', 'qa-verdict/pass'], { updated_at: ago(5) }),
      inReview('COU-3', ['area/app', 'swarm/agent/claude-ui-1'], { updated_at: ago(3) }),
      inReview('COU-4', ['swarm/tech-design'], { state: 'open', updated_at: ago(4) }),
      inReview('COU-5', ['area/app', 'swarm/agent/claude-ui-2'], { updated_at: ago(1) }),
      inReview('COU-8', ['area/app', 'qa-verdict/not-judged', 'swarm/agent/codex'], { updated_at: ago(1) }),
    ],
    events: { 'COU-3': labeled('swarm/agent/claude-ui-1', 3), 'COU-5': labeled('swarm/agent/claude-ui-2', 1), 'COU-8': labeled('swarm/agent/codex', 1) },
  });
  const result = await sweep(gh, { now: NOW, limits: LIMITS, functions });
  assert.deepEqual(result.fixed, ["COU-3: claude-ui-1's lock had been on for over 90 minutes; removed."]);
  const lines = (section) => result.overdue.filter((o) => o.section === section).map((o) => o.line);
  // A fresh lock on work that waits for its walk is expected; one on work with a verdict is on nothing a tick does.
  assert.deepEqual(lines('Claims'), ['COU-8 is held by codex but is not ready (it is in qa).']);
  assert.deepEqual(result.locks.map((l) => [l.number, l.agent]), [['COU-5', 'claude-ui-2'], ['COU-8', 'codex']]);
  assert.deepEqual(lines('Merged work waiting for a UI review'), ['COU-1 Issue COU-1 has waited 30 hours in Review for a ui-review in a browser.']);
  assert.deepEqual(result.overdue.find((o) => o.key === 'ui-review:COU-1').kind, 'ui-review');
  assert.deepEqual(lines('Waiting for your review'), ['COU-2 Issue COU-2 (ui-review: pass)', 'COU-4 Issue COU-4', 'COU-8 Issue COU-8 (ui-review: not-judged)']);
  // Where no role runs ui-review, everything in Review is the owner's, as before.
  const without = await sweep(gh, { now: NOW, limits: LIMITS, functions: functions.filter((f) => f.name !== 'ui-review') });
  assert.deepEqual(without.overdue.filter((o) => o.section === 'Waiting for your review').map((o) => o.number), ['COU-1', 'COU-2', 'COU-3', 'COU-4', 'COU-5', 'COU-8']);
  assert.equal(without.overdue.some((o) => o.kind === 'ui-review'), false);
});

// One line of every shape a run's events file gets, as test/fixtures/events.jsonl holds them
// (docs/specs/2026-11-30-typescript.md, "Event lines"). agent-runner decodes a copy of that file
// in a Go test that refuses a field it doesn't know, so a line that changes shape here shows up
// there. UPDATE_GOLDEN=1 writes the file afresh; commit it with the change that made it differ.
// run() is the loop's commands in one process (roles/tick.ts): its lines are the lines the CLI's
// commands write, so the golden file above checks both.
test('a whole tick in one process writes the lines its commands write, in the same order', async () => {
  // A red PR to fix, and an item in focus to start. The agent fixes the PR, builds the item once, and
  // judges that nothing it has worked already fits again.
  const board = () => {
    const checks = { sha20: [{ name: 'check', conclusion: 'failure' }] };
    return { checks, gh: fake({ pulls: [pull(20, ['swarm/pr'])], checks, issues: [issue(3, ['swarm/focus'])] }) };
  };
  const strip = ({ at, ...line }) => line;
  const one = board();
  const worked = [];
  const lines = await tick(runnerOf({ clients: [one.gh], me: 'codex' }), {
    fits: async (job: Untyped) => !worked.includes(`${job.job} ${job.pull ?? job.issue}`),
    work: async (job: Untyped) => {
      worked.push(`${job.job} ${job.pull ?? job.issue}`);
      if (job.job === 'fix') one.checks.sha20[0].conclusion = 'success';
      return { done: [], wrote: job.pull ? [job.pull] : [] };
    },
  });
  assert.deepEqual(worked, ['fix 20', 'implement 3']);
  assert.deepEqual(lines.map((l) => l.cmd), ['next', 'more', 'claim', 'more', 'more', 'finish'], 'claimed before the work; passed over without a line');
  // The same tick, one command at a time, as an agent runs it.
  const cli = board();
  const ctx = { clients: [cli.gh], me: 'codex' };
  const step = async (cmd, args = []) => {
    const { out, event } = await run(cmd, args, ctx);
    return { out, line: strip(await event()) };
  };
  const first = await step('next');
  assert.deepEqual([first.out.job, first.out.pull, first.out.claimed], ['fix', 20, true]);
  cli.checks.sha20[0].conclusion = 'success';
  const started = /--started=(\S+)/.exec(first.out.then)[1];
  const second = await step('more', [`--started=${started}`, '--wrote=20']);
  assert.deepEqual([second.out.job, second.out.issue], ['implement', 3]);
  const claimed = await step('claim', ['3']);
  const third = await step('more', [`--started=${started}`, '--wrote=20']);
  const fourth = await step('more', [`--started=${started}`, '--wrote=20', '--skip=3']);
  const finished = await step('finish');
  assert.deepEqual(lines.map(strip), [first, second, claimed, third, fourth, finished].map((s) => s.line));
  assert.deepEqual(one.gh.log, cli.gh.log, 'the same writes, in the same order');
});

test('a whole tick in one process: a claim lost to another agent is neither worked nor passed', async () => {
  const checks = { sha20: [{ name: 'check', conclusion: 'failure' }] };
  // alice labels item 3 the moment codex does; the alphabetically first keeps it.
  const gh = fake({
    pulls: [pull(20, ['swarm/pr'])], checks, issues: [issue(3, ['swarm/focus'])],
    onAdd: (i) => i.number === 3 && !i.labels.some((l) => l.name === 'swarm/agent/alice') && i.labels.push({ name: 'swarm/agent/alice' }),
  });
  const worked = [];
  const asked = [];
  const lines = await tick(runnerOf({ clients: [gh], me: 'codex' }), {
    fits: async (job: Untyped) => { asked.push(job.issue ?? job.pull); return true; },
    work: async (job: Untyped) => {
      worked.push(job.pull ?? job.issue);
      if (job.job === 'fix') checks.sha20[0].conclusion = 'success';
      return { done: [], wrote: job.pull ? [job.pull] : [] };
    },
  });
  assert.deepEqual(worked, [20], 'item 3 is alice\'s: not worked');
  assert.deepEqual(asked, [3], 'asked once: once lost, it is not offered again');
  assert.deepEqual(lines.map((l) => [l.cmd, l.lost ?? false]), [['next', false], ['more', false], ['claim', true], ['more', false], ['finish', false]]);
});

test('more: an item whose lock it has just taken off is offered as anyone\'s, never as mine', async () => {
  // The views come after the releases: made before them, resume would see the lock and hand item 3 back as mine.
  const gh = fake({ issues: [issue(3, ['swarm/focus', 'swarm/agent/codex'])] });
  const { out } = await run('more', [`--started=${new Date().toISOString()}`], { clients: [gh], me: 'codex' });
  assert.deepEqual([out.job, out.issue, out.resumed, out.claimed], ['implement', 3, undefined, undefined]);
  assert.deepEqual(out.released, ['getcouchy/couchy#3']);
  assert.match(out.fit, /run claim 3 first/);
});

test('more: without --started it still takes the locks off, then says why it stops', async () => {
  const gh = fake({ issues: [issue(3, ['swarm/focus', 'swarm/agent/codex'])] });
  const { out } = await run('more', [], { clients: [gh], me: 'codex' });
  assert.deepEqual([out.job, out.released], ['none', ['getcouchy/couchy#3']]);
  assert.match(out.why, /no start time/);
  assert.deepEqual(gh.log, ['remove 3 swarm/agent/codex']);
});

test('the loop is one module: commands.ts runs its steps and keeps none of their pieces', () => {
  const src = readFileSync(new URL('../lib/commands.ts', import.meta.url), 'utf8');
  const imports = src.split('\n').filter((l) => l.startsWith('import ')).join('\n');
  for (const piece of ['heartbeat', 'mayContinue', 'firstJob', 'releaseAll', 'queueOf', 'chosenFrom']) assert.doesNotMatch(imports, new RegExp(`\\b${piece}\\b`), piece);
});

test('done reaches the PR in the repository it names: acme/api#57 is not acme/app#57', async () => {
  const app = fake({ repo: 'acme/app', pulls: [pull(57, ['swarm/pr', 'swarm/agent/codex'])] });
  const api = fake({ repo: 'acme/api', pulls: [pull(57, ['swarm/pr', 'swarm/agent/codex'])] });
  const ctx = { clients: [app, api], me: 'codex' };
  await run('done', ['acme/api#57', '--as=fix'], ctx);
  assert.deepEqual([app.log, api.log], [[], ['remove 57 swarm/agent/codex']]);
  await run('done', ['57', '--as=fix'], ctx);
  assert.deepEqual(app.log, ['remove 57 swarm/agent/codex'], 'a bare number is the home repository\'s');
});

test('event lines: one of every shape, as test/fixtures/events.jsonl holds them', async () => {
  const AT = '2026-11-30T03:00:00.000Z';
  const STARTED = new Date().toISOString();
  const lines: EventLine[] = [];
  const keep = async (clients, cmd, args = []) => lines.push({ at: AT, ...(await tickEvent(clients, cmd, args)).line });
  // next: a job, a work item to start (with the queue it came from), and nothing to do.
  await keep([fake({ pulls: [pull(20, ['swarm/pr'])], checks: { sha20: [{ name: 'check', conclusion: 'failure' }] } })], 'next');
  await keep([fake({ issues: [issue(3, ['swarm/focus'])] })], 'next');
  await keep([fake()], 'next');
  // more: what this session wrote and passed over, and the locks it took off.
  await keep([fake({ issues: [issue(4, ['swarm/focus', 'swarm/agent/codex'])], pulls: [pull(30, ['swarm/pr'])] })], 'more', [`--started=${STARTED}`, '--wrote=57', '--skip=COU-1']);
  await keep([fake({ issues: [issue(3)] })], 'claim', ['3']);
  await keep([fake({ issues: [issue(3, ['swarm/agent/codex'])] })], 'release', ['3', 'blocked on #9']);
  await keep([fake({ issues: [issue(3)] })], 'needs-human', ['3', 'Keep the old rows?']);
  await keep([fake({ pulls: [pull(13, ['swarm/pr'], { pull_request: {} })] })], 'hold', ['13', 'Waits for #12.']);
  const found = join(mkdtempSync(join(tmpdir(), 'tick-found-')), 'found.md');
  writeFileSync(found, '# Fix the queue staying stuck\n\nBody.');
  const builder = fake({ issues: [issue('COU-3', ['swarm/agent/codex'], { stage: 'started' })] });
  builder.createIssue = async (title) => ({ ...issue('COU-50', [], { title }), key: 'COU-50' });
  builder.setStage = async (_, stage) => stage;
  await keep([builder], 'create', ['COU-3', found, '--ready']);
  const reviewer = fake({ pulls: [pull(21, ['swarm/pr'], { body: 'Closes COU-4' })] });
  reviewer.createReview = async () => {};
  await keep([reviewer], 'done', ['21', '--verdict=ok', 'Meets all four checks.']);
  await keep([fake({ issues: [issue(3, ['swarm/agent/codex'])] })], 'finish');
  // A command's start and end (timing.ts): the same id, the end with its exit code and seconds.
  const timed = join(mkdtempSync(join(tmpdir(), 'tick-events-')), 'events.jsonl');
  const exits = [];
  timeCommand(timed, 'next', { env: {}, proc: { pid: 4242, on: (_, f) => exits.push(f) } as Untyped });
  exits[0](0);
  for (const l of readFileSync(timed, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))) {
    lines.push({ ...l, at: AT, id: '4242-1764471600000', ...('seconds' in l ? { seconds: 0.25 } : {}) });
  }
  // Values that depend on when the test ran: the start time more was handed.
  const text = lines.map((l) => JSON.stringify(l).replaceAll(STARTED, AT)).join('\n') + '\n';
  const file = new URL('fixtures/events.jsonl', import.meta.url);
  if (process.env.UPDATE_GOLDEN) writeFileSync(file, text);
  assert.equal(text, readFileSync(file, 'utf8'), 'the event lines changed shape: if that is meant, UPDATE_GOLDEN=1 npm test, and change agent-runner\'s copy in the same pair of PRs');
});
