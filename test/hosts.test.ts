// node --test
// The code host contract (lib/hosts/index.ts): what every adapter must do,
// held against GitHub's, which is the one adapter. It runs against a fake
// api.github.com that answers with GitHub's documented responses, trimmed to
// the fields the tools read: CI has no token.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOSTS, HOST_METHODS, assertHost, hostFromEnv } from '../lib/hosts/index.ts';
import { client } from '../lib/hosts/github/client.ts';
import type { CodeHost } from '../lib/hosts/types.ts';
import type { Untyped } from './untyped.ts';

const REPO = 'o/r';
const user = (login, type = 'User') => ({ login, type });
const label = (name) => ({ name });
const pr = (number, extra = {}) => ({
  number, node_id: `PR_${number}`, title: `PR ${number}`, body: `Closes #${number - 10}`, draft: false, state: 'open',
  labels: [label('swarm/pr')], user: user('owner'), head: { ref: `codex/${number}`, sha: `sha${number}` }, base: { ref: 'main' },
  auto_merge: null, created_at: '2026-11-29T10:00:00Z', merged_at: null, merge_commit_sha: null, html_url: `https://github.com/${REPO}/pull/${number}`, ...extra,
});

/** GitHub's answers, by method and path (the query's page and per_page aside): what each list holds on its first page. */
const ANSWERS: Record<string, Untyped> = {
  'GET /repos/o/r/pulls?state=open&sort=created&direction=asc': [pr(40), pr(41, { draft: true })],
  'GET /repos/o/r/pulls?state=closed&base=main&head=o%3Aproject%2FP-1%2Fa&sort=created&direction=desc': [pr(38, { state: 'closed', merged_at: '2026-11-01T12:00:00Z', merge_commit_sha: 'm38' })],
  'GET /repos/o/r/pulls?state=closed&sort=updated&direction=desc': [pr(39, { state: 'closed', merged_at: '2026-11-29T12:00:00Z', merge_commit_sha: 'm39' })],
  'GET /repos/o/r/pulls/40': pr(40),
  'GET /repos/o/r/pulls/40/reviews': [{ id: 1, user: user('grok-bot[bot]', 'Bot'), body: 'Looks right.', state: 'COMMENTED', submitted_at: '2026-11-29T11:00:00Z', commit_id: 'sha40' }],
  'GET /repos/o/r/issues/40/comments': [{ id: 7, user: user('owner'), body: 'Thanks.', created_at: '2026-11-29T11:30:00Z' }],
  'GET /repos/o/r/commits/sha40/check-runs': { total_count: 1, check_runs: [{ id: 3, name: 'test', status: 'completed', conclusion: 'success', completed_at: '2026-11-29T10:30:00Z' }] },
  'GET /repos/o/r/commits/sha40/check-runs?filter=all': { total_count: 1, check_runs: [{ id: 3, name: 'test', status: 'completed', conclusion: 'success', completed_at: '2026-11-29T10:30:00Z' }] },
  'GET /repos/o/r/commits/sha40': { sha: 'sha40', parents: [{ sha: 'sha39' }], commit: { committer: { date: '2026-11-29T10:05:00Z' } } },
  'GET /repos/o/r/commits/sha40/statuses': [{ state: 'pending', context: 'reviewed', description: 'Waiting for a review', creator: user('couchy-tools[bot]', 'Bot') }],
  'GET /repos/o/r/compare/sha39...sha40': { status: 'ahead', ahead_by: 1, behind_by: 0 },
  'GET /repos/o/r/rules/branches/main': [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: 'reviewed' }] } }],
  'GET /repos/o/r/issues?state=open&sort=created&direction=asc': [
    { number: 5, title: 'An issue', body: 'Blocked by #6', labels: [label('bug')], state: 'open', created_at: '2026-11-01T00:00:00Z', html_url: 'https://github.com/o/r/issues/5' },
    { number: 40, title: 'PR 40', body: '', labels: [label('swarm/pr')], state: 'open', pull_request: { url: 'https://api.github.com/repos/o/r/pulls/40' }, created_at: '2026-11-29T10:00:00Z', html_url: 'https://github.com/o/r/pull/40' },
  ],
  'GET /repos/o/r/issues?state=open&labels=swarm%2Fpr': [
    { number: 40, title: 'PR 40', body: '', labels: [label('swarm/pr')], state: 'open', pull_request: { url: 'https://api.github.com/repos/o/r/pulls/40' }, created_at: '2026-11-29T10:00:00Z', html_url: 'https://github.com/o/r/pull/40' },
  ],
  'GET /repos/o/r/issues/5': { number: 5, title: 'An issue', body: 'Blocked by #6', labels: [label('bug')], state: 'open', created_at: '2026-11-01T00:00:00Z', html_url: 'https://github.com/o/r/issues/5' },
  'GET /repos/o/r/issues/6': { number: 6, state: 'open' },
  'GET /repos/o/r/issues/5/dependencies/blocked_by': [],
  'GET /repos/o/r/issues/5/sub_issues': [{ number: 8, repository_url: 'https://api.github.com/repos/o/r', sub_issues_summary: { total: 0 } }],
  'GET /repos/o/r/issues/40/events': [{ event: 'labeled', label: label('swarm/pr'), created_at: '2026-11-29T10:01:00Z', actor: user('codex-bot[bot]', 'Bot') }],
  'GET /repos/o/r/labels': [label('swarm/pr'), label('bug')],
  'GET /repos/o/r/collaborators/owner/permission': { permission: 'admin' },
  'GET /repos/o/r/git/matching-refs/heads/project/P-1/': [{ ref: 'refs/heads/project/P-1/old-abc', object: { sha: 'sha40', type: 'commit' } }],
  'GET /repos/o/r/git/ref/heads/main': { ref: 'refs/heads/main', object: { sha: 'sha40', type: 'commit' } },
  'GET /repos/o/r/contents/app/lint.json?ref=sha40': { type: 'file', encoding: 'base64', content: Buffer.from('{"a.ts":{}}').toString('base64') },
  'GET /search/issues?q=repo%3Ao%2Fr+is%3Apr+is%3Amerged+label%3A%22keep%22+merged%3A%3E%3D2026-11-01': { total_count: 2, items: [] },
};

/** A fake api.github.com: the answers above, one page each, every request recorded. */
function github() {
  const sent: { method: string; path: string; body: Untyped }[] = [];
  const fetchImpl = (async (url: string, init: Untyped) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('page') ?? 1);
    u.searchParams.delete('page');
    u.searchParams.delete('per_page');
    const path = `${u.pathname}${u.search}`;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : null;
    sent.push({ method, path, body });
    const key = `${method} ${path}`;
    let json: Untyped;
    if (method === 'GET') {
      if (!(key in ANSWERS)) return { ok: false, status: 404, headers: { get: () => null }, text: async () => `no answer for ${key}` };
      const answer = ANSWERS[key];
      json = page > 1 ? (Array.isArray(answer) ? [] : { ...answer, check_runs: [] }) : answer;
    } else if (path === '/graphql') {
      json = { data: { ok: true } };
    } else if (path === '/repos/o/r/merges' && body.head === 'clash') {
      return { ok: false, status: 409, headers: { get: () => null }, text: async () => 'Merge conflict' };
    } else if (path === '/repos/o/r/merges' && body.head === 'same') {
      return { ok: true, status: 204, headers: { get: () => null }, json: async () => null, text: async () => '' };
    } else {
      json = { id: 99, ...body };
    }
    return { ok: true, status: method === 'DELETE' ? 204 : 200, headers: { get: (h: string) => (h === 'x-ratelimit-remaining' ? '4990' : null) }, json: async () => json };
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

/**
 * What every code host must do, whatever its API: the reads in the swarm's types, the
 * writes it is asked for, and none at all on a dry run. `make` builds the host under test
 * for repository o/r over a fetch it is handed.
 */
async function hostContract(make: (opts: { fetchImpl: typeof fetch; dryRun?: boolean }) => CodeHost) {
  const api = github();
  const host = assertHost(make({ fetchImpl: api.fetchImpl }));
  assert.equal(host.repo, REPO);
  assert.equal(host.rateLimitRemaining(), null, 'null before the first response');

  // Pull requests, and what a PR's state rests on.
  const open = await host.openPulls();
  assert.deepEqual(open.map((p) => [p.number, p.head.sha, p.base.ref, p.draft, p.labels.map((l) => l.name)]), [[40, 'sha40', 'main', false, ['swarm/pr']], [41, 'sha41', 'main', true, ['swarm/pr']]]);
  assert.equal(host.rateLimitRemaining(), 4990, 'what the last response said');
  assert.deepEqual((await host.closedPulls()).map((p) => [p.number, p.merged_at, p.merge_commit_sha]), [[39, '2026-11-29T12:00:00Z', 'm39']]);
  assert.deepEqual((await host.pullsFrom('project/P-1/a')).map((p) => [p.number, p.merge_commit_sha]), [[38, 'm38']], 'asked by its branch, so however old');
  assert.equal((await host.pull(40)).title, 'PR 40');
  const reviews = await host.reviews(40);
  assert.deepEqual(reviews.map((r) => [r.state, r.user?.login, r.submitted_at]), [['COMMENTED', 'grok-bot[bot]', '2026-11-29T11:00:00Z']]);
  assert.deepEqual((await host.checks('sha40')).map((c) => [c.name, c.status, c.conclusion]), [['test', 'completed', 'success']]);
  assert.equal((await host.allChecks('sha40')).length, 1);
  const commit = await host.commit('sha40');
  assert.deepEqual([commit.sha, commit.parents[0]?.sha, commit.commit.committer.date], ['sha40', 'sha39', '2026-11-29T10:05:00Z']);
  assert.deepEqual((await host.compare('sha39', 'sha40')).ahead_by, 1);
  assert.equal(await host.contains('sha40', 'sha39'), true);
  assert.deepEqual((await host.statuses('sha40')).map((s) => [s.context, s.state, s.creator?.login]), [['reviewed', 'pending', 'couchy-tools[bot]']]);
  assert.deepEqual(await host.requiredChecks('main'), ['test', 'reviewed']);
  // A branch's head, a file's text there (null where it has none), and labelled merges counted.
  assert.equal(await host.branchHead('main'), 'sha40');
  assert.equal(await host.fileText('app/lint.json', 'sha40'), '{"a.ts":{}}');
  assert.equal(await host.fileText('app/none.json', 'sha40'), null);
  assert.equal(await host.countMerged({ label: 'keep', since: '2026-11-01T12:00:00.000Z' }), 2);

  // Issues: the host's own, which the swarm's items are not, and a PR as an issue.
  assert.deepEqual((await host.openIssues()).map((i) => i.number), [5], 'pull requests are not issues');
  assert.deepEqual((await host.labelled('swarm/pr')).map((i) => [i.number, Boolean(i.pull_request)]), [[40, true]]);
  assert.equal((await host.issue(5)).title, 'An issue');
  assert.deepEqual(await host.blockers(await host.issue(5)), ['#6']);
  assert.deepEqual(await host.subIssues(5), [8]);
  assert.deepEqual((await host.comments(40)).map((c) => c.body), ['Thanks.']);
  assert.deepEqual((await host.events(40)).map((e) => [e.event, e.label?.name]), [['labeled', 'swarm/pr']]);
  assert.deepEqual((await host.labels()).map((l) => l.name), ['swarm/pr', 'bug']);

  // Writes: each sends what the API needs. Auto-merge is by number: the host finds its own id.
  const before = api.sent.length;
  await host.addLabel(40, 'swarm/hold');
  await host.comment(40, 'Holding.');
  await host.setStatus('sha40', { state: 'success', context: 'reviewed', description: 'Reviewed ok' });
  await host.createReview(40, 'Meets its checks.', 'ok');
  await host.dismissReview(40, 7, 'Changes asked.');
  await host.enableAutoMerge(40, 'squash');
  await host.mergePull(40, 'sha40', 'squash');
  const writes = api.sent.slice(before);
  assert.deepEqual(writes.map((w) => `${w.method} ${w.path}`), [
    'POST /repos/o/r/issues/40/labels', 'POST /repos/o/r/issues/40/comments', 'POST /repos/o/r/statuses/sha40', 'POST /repos/o/r/pulls/40/reviews', 'PUT /repos/o/r/pulls/40/reviews/7/dismissals', 'POST /graphql', 'PUT /repos/o/r/pulls/40/merge',
  ], 'no read for the id of a PR it listed');
  assert.deepEqual(writes.map((w) => w.body?.labels ?? w.body?.event ?? w.body?.message ?? w.body?.body ?? w.body?.state ?? w.body?.variables ?? w.body), [['swarm/hold'], 'Holding.', 'success', 'APPROVE', 'Changes asked.', { id: 'PR_40', method: 'SQUASH' }, { sha: 'sha40', merge_method: 'squash' }]);

  assert.deepEqual(await host.branches('project/P-1/'), ['project/P-1/old-abc'], 'names, not refs');

  // A project's branch: made from a commit, the base branch merged into it (or a conflict said), and its PR opened.
  const branched = api.sent.length;
  await host.createBranch('project/abc', 'sha40');
  assert.equal(await host.mergeBranch('project/abc', 'main', 'Merge main into project/abc'), 'merged');
  assert.equal(await host.mergeBranch('project/abc', 'same', 'x'), 'up to date');
  assert.equal(await host.mergeBranch('project/abc', 'clash', 'x'), 'conflict');
  await host.createPull({ title: 'Ship it', head: 'project/abc', base: 'main', body: 'Merges it.', draft: true });
  await host.markReady(40);
  assert.deepEqual(api.sent.slice(branched).map((w) => [`${w.method} ${w.path}`, w.body?.ref ?? w.body?.head ?? w.body?.tree ?? w.body?.variables?.id ?? null]), [
    ['POST /repos/o/r/git/refs', 'refs/heads/project/abc'], ['POST /repos/o/r/merges', 'main'], ['POST /repos/o/r/merges', 'same'],
    ['POST /repos/o/r/merges', 'clash'], ['POST /repos/o/r/pulls', 'project/abc'],
    ['POST /graphql', 'PR_40'],
  ]);
  assert.equal(api.sent.find((w) => w.path === '/repos/o/r/pulls')?.body.draft, true);

  // A dry run reads as usual and writes nothing.
  const dry = github();
  const lines: string[] = [];
  const quiet = make({ fetchImpl: dry.fetchImpl, dryRun: true, log: (l: string) => lines.push(l) } as Untyped);
  assert.equal(quiet.dryRun, true);
  await quiet.openPulls();
  await quiet.addLabel(40, 'swarm/hold');
  await quiet.disableAutoMerge(40);
  assert.deepEqual(dry.sent.map((s) => s.method), ['GET'], 'only the read went out');
  assert.equal(lines.length, 2, 'each write it would have made is logged');
}

test('the code host interface: every method and field, and a host that lacks one is refused', () => {
  const host = client({ token: 't', repo: REPO, fetchImpl: github().fetchImpl });
  assert.equal(assertHost(host), host);
  assert.deepEqual(HOST_METHODS.filter((m) => !(m in host)), []);
  assert.throws(() => assertHost({ repo: REPO, openPulls() {} }), /code host is missing dryRun, rateLimitRemaining, closedPulls/);
  assert.deepEqual(Object.keys(HOSTS), ['github']);
});

test('GitHub keeps the code host contract', async () => {
  await hostContract((opts) => client({ token: 't', repo: REPO, ...opts }));
});

test('GitHub\'s 5xx on a read is asked again; a write is not, and a read gives up after three', async () => {
  const calls: string[] = [];
  let fails = 1;
  const fetchImpl = (async (url: string, init: Untyped) => {
    calls.push(`${init.method} ${url}`);
    if (init.method === 'GET' && fails-- <= 0) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ object: { sha: 'abc' } }) };
    return { ok: false, status: 502, headers: { get: () => null }, text: async () => 'Server Error' };
  }) as unknown as typeof fetch;
  const gh = client({ token: 't', repo: REPO, fetchImpl });
  assert.equal(await gh.branchHead('main'), 'abc');
  assert.equal(calls.length, 2);
  calls.length = 0;
  await assert.rejects(gh.addLabel(1, 'x'), { status: 502 });
  assert.equal(calls.length, 1, 'a write that may have happened is not made twice');
  calls.length = 0;
  fails = 9;
  await assert.rejects(gh.branchHead('main'), { status: 502 });
  assert.equal(calls.length, 3);
});

test('a host from an environment is for that environment\'s home repository', async () => {
  // The repository and the token come from the one `env`, whatever this process's own names.
  const mine = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = 'mine/here';
  try {
    assert.equal((await hostFromEnv(undefined, { GITHUB_REPOSITORY: 'theirs/there', GITHUB_TOKEN: 't' })).repo, 'theirs/there');
    assert.equal((await hostFromEnv('named/repo', { GITHUB_REPOSITORY: 'theirs/there', GITHUB_TOKEN: 't' })).repo, 'named/repo', 'told which, it is that one');
  } finally {
    if (mine === undefined) delete process.env.GITHUB_REPOSITORY; else process.env.GITHUB_REPOSITORY = mine;
  }
});

test('a code host there isn\'t stops the tools, naming the ones there are', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const env = { PATH: process.env.PATH, AGENT_NAME: 'codex', AGENT_NO_SYNC: '1', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: REPO, CODE_HOST: 'gitlab' };
  const run = spawnSync(process.execPath, ['agent.ts', 'next', '--look'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /CODE_HOST=gitlab: no such code host \(github\)/);
});

test('the token: GITHUB_TOKEN_COMMAND wins, once per process, and falls back when it fails', async () => {
  const { tokenFromEnv } = await import('../lib/hosts/github/client.ts');
  assert.equal(tokenFromEnv({ GITHUB_TOKEN: 'env-token', GH_TOKEN: 'gh-token' }), 'env-token');
  assert.equal(tokenFromEnv({ GH_TOKEN: 'gh-token' }), 'gh-token');
  assert.equal(tokenFromEnv({}), '');
  let runs = 0;
  const mint = (command: string) => { runs++; assert.equal(command, 'tick github-token'); return 'app-token\n'; };
  assert.equal(tokenFromEnv({ GITHUB_TOKEN_COMMAND: 'tick github-token', GITHUB_TOKEN: 'env-token' }, mint), 'app-token');
  assert.equal(tokenFromEnv({ GITHUB_TOKEN_COMMAND: 'tick github-token' }, mint), 'app-token');
  assert.equal(runs, 1, 'one token per process, for every repository');
  const errors: string[] = [];
  const log = console.error;
  console.error = (m: string) => errors.push(m);
  try {
    assert.equal(tokenFromEnv({ GITHUB_TOKEN_COMMAND: 'false', GITHUB_TOKEN: 'env-token' }, () => { throw new Error('exit 1'); }), 'env-token');
    assert.equal(tokenFromEnv({ GITHUB_TOKEN_COMMAND: 'echo', GITHUB_TOKEN: 'env-token' }, () => '\n'), 'env-token');
  } finally {
    console.error = log;
  }
  assert.match(errors[0]!, /GITHUB_TOKEN_COMMAND \(false\) failed: exit 1; using GITHUB_TOKEN or GH_TOKEN instead/);
  assert.match(errors[1]!, /it printed nothing/);
});
