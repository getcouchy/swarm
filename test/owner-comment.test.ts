import assert from 'node:assert/strict';
import { test } from 'node:test';

import { asks, eventOf, isAgent, lockOf, loginsOf, messageFor, prFrom, pullWhyNot, scan, start, waitingSince } from '../ci/owner-comment.ts';
import { busy, jobFrom, startFirstIdle } from '../ci/ticks.ts';
import type { Deps } from '../ci/owner-comment.ts';

// The tests read either answer of eventOf without narrowing it.
const ev = (...a: Parameters<typeof eventOf>): any => eventOf(...a);
const OWNER = loginsOf('erstaples');
const AGENTS = loginsOf('couchybot,getcouchy-swarm[bot]');
const comment = (over = {}) => ({ action: 'created', sender: { login: 'erstaples' }, issue: { number: 57, pull_request: {} }, comment: { html_url: 'https://x/57#c1' }, ...over });
const review = (state, body = '', over = {}) => ({ action: 'submitted', sender: { login: 'erstaples' }, pull_request: { number: 57 }, review: { state, body, html_url: 'https://x/57#r1' }, ...over });
const pr = (labels = ['swarm/pr'], over = {}) => ({ number: 57, state: 'open', draft: false, labels: labels.map((name) => ({ name })), ...over });

test('/swarm is the word that asks', () => {
  for (const s of ['/swarm', 'Please fix the typo. /swarm', '/SWARM please', 'Two things:\n/swarm']) assert.ok(asks(s), s);
  for (const s of ['', null, 'swarm', 'see getcouchy/swarm/PROTOCOL.md', '/swarmy', 'a/swarm']) assert.ok(!asks(s), String(s));
});

test("the owner's comment, line comment or review with /swarm counts", () => {
  assert.deepEqual(ev('issue_comment', comment({ comment: { html_url: 'https://x/57#c1', body: 'Why? /swarm' } }), OWNER), { number: 57, what: 'commented on', url: 'https://x/57#c1', sender: 'erstaples', text: 'Why? /swarm' });
  const line = { action: 'created', sender: { login: 'erstaples' }, pull_request: { number: 57 }, comment: { html_url: 'https://x/57#l1', body: '/swarm rename this' } };
  assert.equal(ev('pull_request_review_comment', line, OWNER).what, 'commented on a line of');
  assert.equal(ev('pull_request_review', review('changes_requested', 'See my notes. /swarm'), OWNER).what, 'requested changes on');
  assert.equal(ev('pull_request_review', review('approved', '/swarm one nit first'), OWNER).what, 'approved');
});

test("a comment without /swarm, an agent's comment, an edit or an issue doesn't", () => {
  assert.match(ev('issue_comment', comment({ comment: { body: 'Why this way?' } }), OWNER), /no \/swarm/);
  assert.match(ev('pull_request_review', review('changes_requested', ''), OWNER), /no \/swarm/);
  assert.match(ev('issue_comment', comment({ sender: { login: 'couchybot' }, comment: { body: '/swarm' } }), OWNER), /not the owner/);
  assert.match(ev('issue_comment', comment({ action: 'edited', comment: { body: '/swarm' } }), OWNER), /edited/);
  assert.match(ev('issue_comment', comment({ issue: { number: 3 }, comment: { body: '/swarm' } }), OWNER), /not a pull request/);
  assert.equal(typeof ev('issue_comment', comment({ sender: { login: 'Someone' }, comment: { body: '/swarm' } }), loginsOf('erstaples, someone')), 'object');
  assert.match(ev('issue_comment', comment({ comment: { body: '/swarm' } }), loginsOf('')) , /names nobody/);
});

test("only an open agent's PR that nobody set aside is answered", () => {
  assert.equal(pullWhyNot(pr()), null);
  assert.match(pullWhyNot(pr([])), /not an agent's PR/);
  assert.match(pullWhyNot(pr(['swarm/pr'], { draft: true })), /draft/);
  assert.match(pullWhyNot(pr(['swarm/pr'], { state: 'closed' })), /closed/);
  for (const l of ['swarm/review-only', 'swarm/hands-off', 'swarm/needs-human']) assert.match(pullWhyNot(pr(['swarm/pr', l])), new RegExp(l));
});

test('a lock names the agent on it', () => {
  assert.equal(lockOf(pr(['swarm/pr', 'swarm/agent/claude-2'])), 'claude-2');
  assert.equal(lockOf(pr()), null);
});

test("the message carries the owner's request", () => {
  const m = messageFor({ sender: 'erstaples', number: 57, url: 'https://x/57#c1', text: '/swarm fix the merge conflicts and get CI passing' });
  assert.match(m, /erstaples asked with \/swarm on #57 \(https:\/\/x\/57#c1\)/);
  assert.match(m, /fix the merge conflicts and get CI passing/);
  assert.match(m, /Claim #57/);
  assert.doesNotMatch(m, /swarm\/asked|answered 57/);
  assert.ok(messageFor({ sender: 'e', number: 1, url: 'u', text: 'x'.repeat(5000) }).length < 2200, 'a long request is cut');
});

const cronjob = (suspend = false) => ({
  metadata: { name: 'tick-claude-1', uid: 'uid-1' },
  spec: { suspend, jobTemplate: { metadata: { labels: { 'agent-runner.getcouchy.ai/tick': 'claude-1' } }, spec: { backoffLimit: 0, template: { spec: { containers: [
    { name: 'sidecar', env: [{ name: 'TICK_ITEM', value: 'untouched' }] },
    { name: 'tick', env: [{ name: 'TICK_NAME', value: 'claude-1' }, { name: 'TICK_MESSAGE', value: 'stale' }] },
  ] } } } } },
});

test('the Job is the one `ticks start` makes, pointed at the PR with the message', () => {
  const cj = cronjob();
  const job = jobFrom(cj, '#57', 'by', 'answer', 1_700_000_000_000);
  assert.equal(job.metadata.name, 'tick-claude-1-ms44we8');
  assert.equal(job.metadata.annotations['agent-runner.getcouchy.ai/item'], '#57');
  assert.equal((job.metadata.ownerReferences[0] as any).uid, 'uid-1');
  const [sidecar, tick] = job.spec.template.spec.containers;
  assert.deepEqual(sidecar.env, [{ name: 'TICK_ITEM', value: 'untouched' }]);
  assert.deepEqual(tick.env, [
    { name: 'TICK_NAME', value: 'claude-1' },
    { name: 'TICK_BY', value: 'by' }, { name: 'TICK_ITEM', value: '#57' }, { name: 'TICK_MANUAL', value: '1' }, { name: 'TICK_MESSAGE', value: 'answer' },
  ]);
  assert.deepEqual(cj, cronjob(), 'the CronJob is left as it was');
});

test('a suspended tick, or one with a run in flight, is busy', () => {
  const done = { metadata: { name: 'a' }, status: { conditions: [{ type: 'Complete', status: 'True' }] } };
  assert.equal(busy(cronjob(), [done]), null);
  assert.equal(busy(cronjob(true), []), 'suspended');
  assert.equal(busy(cronjob(), [done, { metadata: { name: 'b' } }]), 'running b');
});

test("start reads only a PR number from the check run's file", () => {
  assert.equal(prFrom('57\n'), 57);
  for (const bad of ['', '0', '-1', '57; rm -rf /', '#57', 'abc', '12345678']) assert.equal(prFrom(bad), null, bad);
});

const at = (h: number) => `2026-12-05T${String(h).padStart(2, '0')}:00:00Z`;
const by = (login: string, h: number, extra = {}) => ({ user: { login }, created_at: at(h), submitted_at: at(h), ...extra });
const opened = { created_at: at(1) };

test('the agents are the machine account and their own apps, not CI or other bots', () => {
  for (const l of ['couchybot', 'couchy-codex[bot]', 'couchy-claude-2[bot]', 'getcouchy-swarm[bot]']) assert.ok(isAgent(l, AGENTS), l);
  for (const l of ['github-actions[bot]', 'cubic-dev-ai[bot]', 'linear-code[bot]', 'Copilot', 'erstaples']) assert.ok(!isAgent(l, AGENTS), l);
});

test("the owner's /swarm waits until a commit or an agent answers it", () => {
  const wait = (facts: any) => waitingSince(opened as any, facts, OWNER, AGENTS);
  const said = (login: string, h: number, body: string) => by(login, h, { body });
  // Comments without /swarm wait for nothing: the owner may still be writing.
  assert.equal(wait({ lines: [said('erstaples', 3, 'Rename this'), said('erstaples', 4, 'And this')] }), null);
  // A /swarm the event missed, with only CI and cubic after it.
  assert.deepEqual(wait({ lines: [said('erstaples', 3, 'Rename this')], comments: [said('erstaples', 4, '/swarm why XYZ?'), said('github-actions[bot]', 5, 'smoke'), said('cubic-dev-ai[bot]', 6, 'review')] }), { at: at(4), text: '/swarm why XYZ?', url: '', sender: 'erstaples' });
  assert.equal(wait({ reviews: [by('erstaples', 4, { state: 'CHANGES_REQUESTED', body: 'Notes inline. /swarm' })] }).at, at(4));
  assert.equal(wait({ comments: [said('erstaples', 4, '/swarm'), said('couchy-codex[bot]', 5, 'Done')] }), null);
  assert.equal(wait({ comments: [said('erstaples', 4, '/swarm')], commits: [{ author: { login: 'couchybot' }, commit: { committer: { date: at(5) } } }] }), null);
  assert.equal(wait({ comments: [said('erstaples', 4, '/swarm why X?')], commits: [{ author: { login: 'erstaples' }, commit: { committer: { date: at(5) } } }] }).text, '/swarm why X?', "a person's merge of main answers nothing");
  assert.equal(wait({ comments: [said('couchybot', 3, 'Done'), said('erstaples', 4, 'One more. /swarm')] }).text, 'One more. /swarm', 'a newer /swarm waits again');
  assert.equal(wait({}), null);
});

const quiet = () => {};
const fakeKube = (running: string[] = [], past: any[] = []) => {
  const created = [];
  return {
    created,
    cronjob: async (tick: string) => ({ ...cronjob(), metadata: { name: `tick-${tick}`, uid: tick } }),
    jobs: async (tick: string) => [...(running.includes(tick) ? [{ metadata: { name: `${tick}-run` } }] : []), ...past.filter((j) => j.tick === tick)],
    create: async (job) => { created.push(job); return job; },
  };
};

test('the first idle tick starts, and none when every one is busy', async () => {
  const k = fakeKube(['claude-1']);
  assert.equal(await startFirstIdle(k, ['claude-1', 'claude-2'], { item: '#57', by: 'b', message: 'm' }, { log: quiet, now: () => 0 }), 'claude-2');
  assert.equal(k.created.length, 1);
  assert.equal(await startFirstIdle(fakeKube(['claude-1']), ['claude-1'], { item: '#57', by: 'b', message: 'm' }, { log: quiet }), null);
});

const fakeGitHub = (pulls: any[], facts: Record<string, any[]> = {}) => ({
  get: async (path: string) => pulls.find((p) => path === `pulls/${p.number}`),
  all: async (path: string) => (path.startsWith('pulls?') ? pulls : facts[path.replace(/^(pulls|issues)\/\d+\//, '$1/')] ?? []),
});
const env = { OWNER_LOGINS: 'erstaples', AGENT_LOGINS: 'couchybot', TICKS: 'claude-1,claude-2', GITHUB_REPOSITORY: 'acme/app' };
const recent = new Date().toISOString();

test('the scan starts a tick on a PR whose /swarm waits, and passes over a locked one', async () => {
  const k = fakeKube();
  const lines: string[] = [];
  const pulls = [pr(['swarm/pr', 'swarm/agent/codex'], { number: 58, updated_at: recent, created_at: at(1) }), pr(['swarm/pr'], { updated_at: recent, created_at: at(1) })];
  const gh = fakeGitHub(pulls, { 'issues/comments': [by('erstaples', 4, { body: '/swarm get CI passing', html_url: 'u' })] });
  await scan({ env, gh, kube: k, log: (l) => lines.push(l) } as Deps);
  assert.equal(k.created.length, 1);
  assert.equal(k.created[0].metadata.annotations['agent-runner.getcouchy.ai/item'], '#57');
  assert.match(k.created[0].spec.template.spec.containers[1].env.find((e) => e.name === 'TICK_MESSAGE').value, /get CI passing/);
  assert.ok(lines.some((l) => /codex is on #58/.test(l)), lines.join('\n'));
});

test('start acts only for the owner, and says so when there is no token', async () => {
  const lines: string[] = [];
  const log = (l: string) => lines.push(l);
  await start({ env: { ...env, ACTOR: 'someone' }, gh: fakeGitHub([]), kube: null, log } as Deps, '/nonexistent');
  assert.match(lines.pop(), /someone is not the owner/);
  await start({ env: { ...env, ACTOR: 'erstaples' }, gh: fakeGitHub([]), kube: null, log } as Deps, '/nonexistent');
  assert.match(lines.pop(), /named no PR/);
});

test('a request a tick was started on already is not started again', async () => {
  const pulls = [pr(['swarm/pr'], { updated_at: recent, created_at: at(1) })];
  const gh = fakeGitHub(pulls, { 'issues/comments': [by('erstaples', 4, { body: '/swarm get CI passing', html_url: 'u' })] });
  const done = { status: { conditions: [{ type: 'Complete', status: 'True' }] } };
  const job = (h: number) => ({ tick: 'claude-2', ...done, metadata: { name: 'j', creationTimestamp: at(h), annotations: { 'agent-runner.getcouchy.ai/by': 'owner comment on acme/app#57' } } });
  const again = fakeKube([], [job(5)]);
  await scan({ env, gh, kube: again, log: quiet } as Deps);
  assert.equal(again.created.length, 0, 'started at 05:00, after the 04:00 request');
  const fresh = fakeKube([], [job(3)]);
  await scan({ env, gh, kube: fresh, log: quiet } as Deps);
  assert.equal(fresh.created.length, 1, 'a start before the request was for an older one');
});
