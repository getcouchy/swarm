// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TEAMS, appToken, linearClient, linearFromEnv, linearPlace, protocolName, sharedReads } from '../lib/trackers/linear/client.ts';
import { LabelGroupTaken, PROVIDER_METHODS, assertProvider, currentKey, isKey, parsePairs } from '../lib/trackers/index.ts';
import { joinClient as tracker } from '../lib/client.ts';
import { bodyBlockers, closingIssues, linkedPulls, linkedTo, needsQA, partOfIssues, whyNotClaimable } from '../lib/rules.ts';
import { config } from '../lib/config.ts';
import { claim } from '../lib/locks.ts';
import { focusOf } from '../lib/work.ts';
import { projectBranch } from '../lib/projects.ts';
import { queueOf } from '../lib/roles/lines.ts';
import { next, run } from './runner.ts';
import { deskBody, findDesk, movablePulls, moveHandedOff, followPulls as followPullsOf, moveShipped, otherLinked, readLinked, restoreVerdicts, sweep, sweepAndSave, writeDesk } from '../jobs/sweep.ts';
import { readVerified, readWaiting, trackVerified, verifiedMarkers } from '../lib/verified.ts';
import { FUNCTIONS } from '../lib/functions/index.ts';
import { snapshot } from '../lib/snapshot.ts';
import type { Untyped } from './untyped.ts';
// The tests hand the sweep fakes and partial results, so these are loose here.
const followPulls = followPullsOf as (...args: Untyped[]) => Untyped;

const STATES = [
  { id: 's-backlog', name: 'Backlog', type: 'backlog', position: 0 },
  { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
  // Before In Progress, so moving an item to `started` has to pass it over.
  { id: 's-human', name: 'Needs Human', type: 'started', position: 1.5 },
  { id: 's-doing', name: 'In Progress', type: 'started', position: 2 },
  { id: 's-review', name: 'In Review', type: 'started', position: 3 },
  { id: 's-done', name: 'Done', type: 'completed', position: 4 },
  { id: 's-cancel', name: 'Canceled', type: 'canceled', position: 5 },
];
const QA_STATE = { id: 's-qa', name: 'Review', type: 'started', position: 3.5 };

/**
 * An in-memory Linear behind fetch: one team, its states, the workspace's
 * labels, and issues with their comments, attachments, relations and label
 * history. A comment or a change is by the swarm's own app (`bot`) unless it
 * says otherwise. It answers the queries the Linear adapter sends, matched
 * by what they ask.
 */
function fakeLinear({ issues = [], labels = [], states = STATES, relations = [], history = {}, limit = null, app = true }: Untyped = {}): Untyped {
  const calls = [];
  const comments = {};
  const attachments = {};
  let left = limit;
  let n = 0;
  const byId = (id) => issues.find((i) => i.id === id || (i.key ?? `COU-${i.number}`) === id);
  const state = (id) => states.find((s) => s.id === id);
  const raw = (i) => ({
    id: i.id, identifier: i.key ?? `COU-${i.number}`, title: i.title, description: i.description, priority: i.priority,
    url: `https://linear.app/couchy/issue/COU-${i.number}/x`, createdAt: i.createdAt, updatedAt: i.updatedAt,
    state: (({ id, name, type }) => ({ id, name, type }))(state(i.stateId)),
    labels: { nodes: i.labelIds.map((id) => labels.find((l) => l.id === id)) },
    parent: i.parentId ? { id: i.parentId } : null,
    cycle: i.sprint ? { id: 'cy1', isActive: true } : i.cycleId ? { id: i.cycleId, isActive: false } : null,
    project: i.projectId ? { id: i.projectId, slugId: i.projectSlug ?? null, name: i.projectName ?? null, identifier: i.projectIdentifier ?? null, url: `https://linear.app/couchy/project/graph-functions-${i.projectSlug}` } : null,
  });
  const rel = (i) => ({ identifier: i.key ?? `COU-${i.number}` });
  const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const ok = (data, headers = {}) => ({
    ok: true, status: 200, json: async () => ({ data }), text: async () => '', headers: { get: (h) => headers[h.toLowerCase()] ?? null },
  });
  const fetchImpl = async (url, { body }: Untyped = {}) => {
    const { query, variables: v } = JSON.parse(body);
    const op = /^\s*(query|mutation)/.exec(query)?.[1] ?? 'query';
    const field = /\{\s*(\w+)/.exec(query)[1];
    calls.push(`${op} ${field}`);
    const headers = left == null ? {} : { 'x-ratelimit-requests-remaining': String(left), 'x-ratelimit-requests-reset': '100' };
    if (left != null) left -= 1;
    const reply = (data) => ok(data, headers);
    const touch = (i) => { i.updatedAt = `2026-11-18T00:00:${String(++n).padStart(2, '0')}Z`; return { issue: raw(i) }; };
    switch (field) {
      case 'organization': return reply({ organization: { urlKey: 'couchy' }, teams: { nodes: [{ id: 't1', key: 'COU', activeCycle: { id: 'cy1' }, states: { nodes: states } }] } });
      case 'issueLabels': return reply({ issueLabels: page(labels.filter((l) => !v.name || l.name === v.name).map((l) => ({ team: null, isGroup: false, parent: null, retiredAt: null, ...l }))) });
      // As Linear filters: every condition of an object holds, and one of an `or` does.
      case 'issues': {
        const meets = (i, f) => Object.entries<Untyped>(f).every(([k, want]) => {
          if (k === 'or') return want.some((w) => meets(i, w));
          if (k === 'team') return !i.key; // an item with a key of its own is another team's
          // An item with no parent meets what is asked of one, unless `null` says not.
          if (k === 'parent') return i.parentId ? meets(byId(i.parentId), { ...want, null: undefined }) : want.null !== false;
          if (k === 'null') return true;
          if (k === 'labels') return i.labelIds.some((id) => want.name.in.includes(labels.find((l) => l.id === id).name));
          if (k !== 'state') throw new Error(`fake Linear: no filter on ${k}`);
          const st = state(i.stateId);
          return want.type ? !want.type.nin.includes(st.type) : want.name.in.includes(st.name);
        });
        return reply({ issues: page(issues.filter((i) => meets(i, v.filter)).map(raw)) });
      }
      case 'issueRelations': return reply({ issueRelations: page(relations.map((r) => ({ type: r.type, issue: { identifier: rel(byId(r.from)).identifier }, relatedIssue: { identifier: rel(byId(r.to)).identifier } }))) });
      case 'issue': {
        const i = byId(v.id);
        if (!i) return { ok: true, status: 200, json: async () => ({ errors: [{ message: 'Entity not found: Issue' }] }), headers: { get: () => null } };
        if (/comments\(/.test(query)) return reply({ issue: { comments: page((comments[i.id] ?? []).map((c) => ({ user: { id: 'bot' }, ...c }))) }, viewer: { id: 'bot', app } });
        if (/attachments\(/.test(query)) return reply({ issue: { attachments: page(attachments[i.id] ?? []) } });
        if (/history\(/.test(query)) return reply({ issue: { history: page((history[i.id] ?? []).map((h) => ({ actor: { id: 'bot' }, ...h }))) }, viewer: { id: 'bot', app } });
        return reply({ issue: raw(i) });
      }
      case 'issueLabelCreate': {
        const group = labels.find((l) => l.id === v.input.parentId);
        // A group takes labels of its own team, or of the workspace when it is the workspace's.
        if (group && (group.team?.id ?? null) !== (v.input.teamId ?? null)) {
          return { ok: true, status: 200, json: async () => ({ errors: [{ message: 'parent label team mismatch', extensions: { code: 'INPUT_ERROR', userPresentableMessage: 'Cannot add a label to a group from a different team.' } }] }), headers: { get: () => null } };
        }
        const made = { id: `l-${group ? `${group.name}/` : ''}${v.input.name}`, ...v.input, ...(v.input.teamId ? { team: { id: v.input.teamId } } : {}), ...(group ? { parent: { id: group.id, name: group.name } } : {}) };
        labels.push(made);
        return reply({ issueLabelCreate: { issueLabel: made } });
      }
      case 'issueAddLabel': {
        const i = byId(v.id);
        // A single-select group takes one child per issue, as Linear's does.
        const groupOf = (id) => labels.find((l) => l.id === id)?.parent?.id;
        const group = labels.find((l) => l.id === groupOf(v.label));
        if (group?.groupType === 'singleSelect' && i.labelIds.some((id) => groupOf(id) === group.id)) {
          return { ok: false, status: 400, json: async () => ({ errors: [{ message: 'labelIds not exclusive child labels', extensions: { userPresentableMessage: `Only one label in ${group.name} can be applied to an issue.` } }] }), headers: { get: () => null } };
        }
        i.labelIds.push(v.label);
        return reply({ issueAddLabel: touch(i) });
      }
      case 'issueRemoveLabel': { const i = byId(v.id); i.labelIds = i.labelIds.filter((l) => l !== v.label); return reply({ issueRemoveLabel: touch(i) }); }
      case 'issueUpdate': {
        const i = byId(v.id);
        const { stateId, title, description } = v.input;
        Object.assign(i, stateId ? { stateId } : {}, title ? { title } : {}, description != null ? { description } : {});
        return reply({ issueUpdate: touch(i) });
      }
      case 'issueCreate': {
        const { teamId, labelIds, parentId = null, priority = 0, stateId, title, description, projectId = null, cycleId = null } = v.input;
        assert.equal(teamId, 't1');
        const made = { id: `new${issues.length + 1}`, number: 900 + issues.length, title, description, priority, stateId, labelIds, parentId, projectId, cycleId, createdAt: '2026-11-18T00:00:00Z', updatedAt: '2026-11-18T00:00:00Z' };
        issues.push(made);
        return reply({ issueCreate: { issue: raw(made) } });
      }
      case 'commentCreate': {
        const c = { id: `c${++n}`, body: v.input.body, createdAt: `2026-11-18T00:${String(n).padStart(2, '0')}:00Z`, updatedAt: 'x' };
        (comments[v.input.issueId] ??= []).push(c);
        return reply({ commentCreate: { comment: c } });
      }
      case 'commentUpdate': {
        const c = Object.values<Untyped>(comments).flat().find((x) => x.id === v.id);
        c.body = v.input.body;
        return reply({ commentUpdate: { success: true } });
      }
      case 'issueRelationCreate': relations.push({ from: v.input.issueId, to: v.input.relatedIssueId, type: v.input.type }); return reply({ issueRelationCreate: { success: true } });
      case 'attachmentCreate': {
        const a = { id: `a${++n}`, url: v.input.url, title: v.input.title, metadata: v.input.metadata ?? {} };
        (attachments[v.input.issueId] ??= []).push(a);
        return reply({ attachmentCreate: { success: true, attachment: { id: a.id } } });
      }
      case 'fileUpload': return reply({ fileUpload: { uploadFile: { uploadUrl: 'https://storage.example/put', assetUrl: `https://uploads.linear.app/w/${v.name}`, headers: [{ key: 'x-goog-meta', value: '1' }] } } });
      default: throw new Error(`fake Linear: no ${field}`);
    }
  };
  return { calls, comments, history, attachments, issues, labels, relations, fetchImpl };
}

/** An issue as the fake holds it: COU-<seq>, in Todo, no labels. */
const item = (seq, extra = {}) => ({
  id: `i${seq}`, number: seq, title: `Item ${seq}`, description: '', priority: 0, stateId: 's-todo', labelIds: [], parentId: null,
  createdAt: `2026-11-0${(seq % 9) + 1}T00:00:00Z`, updatedAt: '2026-11-10T00:00:00Z', ...extra,
});
const MAP = { 'COUCHYUX-1': 'COU-1', 'getcouchy/couchy#1680': 'COU-2', 'getcouchy/couchy#1700': 'COU-3', 'getcouchy/couchy-agent#5': 'COU-2' };
const client = (fake, more = {}) => linearClient({
  auth: { get: async () => 'k' }, team: 'COU', repo: 'getcouchy/couchy', map: MAP,
  fetchImpl: fake.fetchImpl, sleep: async () => {}, ...more,
});
// A host that isn't told which pull requests came from a branch finds them among its closed ones.
const t = (gh, provider) => tracker({ pullsFrom: async (branch) => (gh.closedPulls ? await gh.closedPulls() : []).filter((p) => p.head?.ref === branch && p.base?.ref === 'main'), ...gh }, provider, { map: MAP });
const labelNamesOf = (i) => i.labels.map((l) => l.name);

test('the provider has every method of the interface', () => {
  const p = client(fakeLinear());
  assert.equal(assertProvider(p), p);
  assert.deepEqual(PROVIDER_METHODS.filter((m) => typeof p[m] !== 'function'), []);
  assert.throws(() => assertProvider({ name: 'half', repo: 'x', all() {} }), /lacks owns, get/);
});

test('keys, teams and moved keys', () => {
  assert.ok(isKey('COU-12'));
  assert.ok(isKey('COUCHYUX-12'));
  assert.ok(!isKey(12));
  assert.ok(!isKey('#12'));
  assert.equal(parsePairs(DEFAULT_TEAMS).get('getcouchy/agent-runner'), 'COU');
  assert.equal(currentKey('COUCHYUX-1', MAP), 'COU-1');
  assert.equal(currentKey('COU-7', MAP), 'COU-7');
  const p = client(fakeLinear());
  assert.ok(p.owns('COU-3') && !p.owns('COUCHYUX-3'));
  assert.ok(t({ repo: 'getcouchy/couchy' }, p).items.owns('COUCHYUX-1'), 'an old key is still this tracker\'s');
});

test('an issue is shaped like an issue: key, stage, labels, repository, sprint and what it used to be called', async () => {
  const fake = fakeLinear({
    labels: [{ id: 'l1', name: 'swarm/focus' }, { id: 'l2', name: 'repo/couchy-agent' }],
    issues: [item(1, { labelIds: ['l1'], priority: 2 }), item(2), item(3, { labelIds: ['l2'] }), item(4, { stateId: 's-done' })],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const open = await items.openIssues();
  assert.deepEqual(open.map((i) => i.number), ['COU-1', 'COU-2'], 'only this repository\'s open items');
  const [one, two] = open;
  assert.deepEqual([one.stage, one.state, one.labels, one.priority], ['unstarted', 'open', [{ name: 'swarm/focus' }], 'high']);
  assert.deepEqual(one.aliases, ['COUCHYUX-1']);
  assert.deepEqual(two.aliases, ['getcouchy/couchy#1680', 1680, 'getcouchy/couchy-agent#5'], 'a GitHub number counts only in its own repository');
  assert.equal(one.html_url, 'https://linear.app/couchy/issue/COU-1/x');
  const agent = t({ repo: 'getcouchy/couchy-agent' }, client(fake, { repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' }));
  assert.deepEqual((await agent.openIssues()).map((i) => i.number), ['COU-3']);
  assert.equal((await items.findIssue(1680)).number, 'COU-2');
  assert.equal((await items.findIssue('COUCHYUX-1')).number, 'COU-1');
  assert.equal(await items.issue('COU-99'), null);
});

test('the current cycle is in focus, beside the label', async () => {
  const fake = fakeLinear({ labels: [{ id: 'l1', name: 'swarm/focus' }], issues: [item(1, { labelIds: ['l1'] }), item(2, { sprint: true }), item(3)] });
  assert.deepEqual((await t({ repo: 'getcouchy/couchy' }, client(fake)).openIssues(['swarm/focus'])).map((i) => i.number), ['COU-1', 'COU-2']);
});

test('labels: one added or removed at a time, created when new, removed under either name', async () => {
  const fake = fakeLinear({ labels: [{ id: 'l1', name: 'area/app' }, { id: 'l-old', name: 'agent/codex' }], issues: [item(1, { labelIds: ['l1', 'l-old'] })] });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  await items.addLabel('COU-1', 'swarm/agent/codex');
  assert.deepEqual(fake.issues[0].labelIds, ['l1', 'l-old', 'l-swarm/agent/codex']);
  assert.equal(fake.labels.at(-1).color, '#5319e7');
  await items.addLabel('COUCHYUX-1', 'swarm/agent/codex');
  assert.equal(fake.calls.filter((c) => c === 'mutation issueAddLabel').length, 1, 'already on: no write');
  await items.removeLabel('COU-1', 'swarm/agent/codex');
  assert.deepEqual(fake.issues[0].labelIds, ['l1'], 'and its name from before the swarm/ prefix');
});

test('the rate limit is waited out, not failed', async () => {
  const fake = fakeLinear({ issues: [item(1)], limit: 1 });
  const waits = [];
  await t({ repo: 'getcouchy/couchy' }, client(fake, { sleep: async (ms) => { waits.push(ms); }, now: () => 0 })).openIssues();
  assert.ok(waits.length > 0, 'waits once the key has one request left');
});

/** A Linear that refuses `times` requests, each answer with `headers`, then answers. */
function limited(times, headers = {}) {
  const calls = { n: 0 };
  const fetchImpl = async () => (calls.n++ < times
    ? { ok: false, status: 400, headers: { get: (h) => headers[h] ?? null }, json: async () => ({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }) }
    : { ok: true, status: 200, headers: { get: (h) => headers[h] ?? null }, json: async () => ({ data: { commentUpdate: { success: true } } }) });
  const waits = [];
  const said = [];
  const c = linearClient({ auth: { get: async () => 'k' }, team: 'COU', repo: 'o/r', fetchImpl: fetchImpl as Untyped, log: (l) => said.push(l), sleep: async (ms) => { waits.push(ms); }, now: () => 0 });
  return { c, calls, waits, said };
}

test('a refusal for the budget is waited on for about a minute in all, and said; never until a reset an hour away', async () => {
  const spent = { 'x-ratelimit-complexity-remaining': '1216', 'x-ratelimit-requests-remaining': '4998', 'x-ratelimit-requests-reset': '3600000' };
  const soon = limited(2, spent);
  await soon.c.editComment('c1', 'x');
  assert.equal(soon.calls.n, 3, 'the budget refills as it goes, so it asks again');
  assert.ok(soon.waits.every((ms) => ms <= 20_000), `${soon.waits}`);
  assert.equal(soon.said.length, 2);
  assert.match(soon.said[0], /^Linear refused a request: 1216 of its complexity budget and 4998 requests are left\. Asking again in 15 s\.$/);

  const never = limited(99, spent);
  await assert.rejects(never.c.editComment('c1', 'x'), (e: Untyped) => /Linear's budget is spent \(1216 of its complexity budget and 4998 requests are left\): run this again in a few minutes/.test(e.message) && e.status === 429);
  const waited = never.waits.reduce((a, b) => a + b, 0);
  assert.ok(waited >= 45_000 && waited <= 60_000, `waited ${waited}`);

  // What Linear says to wait is waited when it is short, and is a reason to stop when it isn't.
  const told = limited(1, { 'retry-after': '3' });
  await told.c.editComment('c1', 'x');
  assert.deepEqual(told.waits, [3000]);
  const long = limited(99, { 'retry-after': '900' });
  await assert.rejects(long.c.editComment('c1', 'x'), /budget is spent/);
  assert.deepEqual([long.waits, long.calls.n], [[], 1]);
});

test('with no request left until a distant reset it stops rather than wait for it', async () => {
  const { c, waits, calls } = limited(0, { 'x-ratelimit-requests-remaining': '1', 'x-ratelimit-requests-reset': '3600000' });
  await c.editComment('c1', 'x');
  await assert.rejects(c.editComment('c1', 'x'), /budget is spent/);
  assert.deepEqual([waits, calls.n], [[], 1]);
});

test('the list has what is open, its finished parts, and no other finished work', async () => {
  const fake = fakeLinear({
    states: [...STATES, { ...QA_STATE, type: 'completed' }],
    labels: [{ id: 'l-b', name: 'blocked', parent: { id: 'g', name: 'swarm' } }, { id: 'l-x', name: 'app' }],
    issues: [
      item(1), item(2, { stateId: 's-done' }), item(3, { stateId: 's-cancel' }), item(4, { stateId: 's-qa' }), item(5, { stateId: 's-backlog' }), item(6, { stateId: 's-human' }),
      item(7, { stateId: 's-doing' }), item(8, { stateId: 's-done', parentId: 'i7' }), item(9, { stateId: 's-cancel', parentId: 'i7' }), item(10, { stateId: 's-done', parentId: 'i2' }),
      item(11, { stateId: 's-done', labelIds: ['l-x', 'l-b'] }), item(12, { stateId: 's-done', labelIds: ['l-x'] }),
    ],
  });
  const c = client(fake);
  assert.deepEqual((await c.all()).map((i) => i.key).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))), ['COU-1', 'COU-4', 'COU-5', 'COU-6', 'COU-7', 'COU-8', 'COU-9', 'COU-11']);
  const items = t({ repo: 'getcouchy/couchy' }, c);
  assert.deepEqual((await items.inQA()).map((i) => i.number), ['COU-4'], 'Review, whatever type of state it is');
  assert.deepEqual(await items.subIssues('COU-7'), ['COU-8', 'COU-9']);
  assert.deepEqual((await items.labelledItems('swarm/blocked')).map((i) => i.number), ['COU-11'], 'the sweep takes the label off finished work');
  assert.deepEqual([items.seen('COU-7').title, items.seen('COU-2')], ['Item 7', null]);
  // One that isn't in it is still read by its key.
  assert.equal((await items.issue('COU-2')).state, 'closed');
  assert.equal(items.seen('COU-2').title, 'Item 2', 'and remembered');
  await items.comment('COU-12', 'x');
  assert.equal(fake.comments.i12.length, 1);
});

test('the clients of one team read its list, labels and relations once between them', async () => {
  const fake = fakeLinear({ issues: [item(1), item(2)], relations: [{ from: 'i1', to: 'i2', type: 'blocks' }] });
  const shared = sharedReads();
  const a = client(fake, { shared });
  const b = client(fake, { shared, repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' });
  const [x, y] = await Promise.all([a.all(), b.all()]);
  assert.deepEqual(x.map((i) => i.key), y.map((i) => i.key));
  await Promise.all([a.relations('COU-2'), b.relations('COU-2')]);
  for (const call of ['query organization', 'query issueLabels', 'query issues']) assert.equal(fake.calls.filter((c) => c === call).length, 1, call);
  await Promise.all([a.relations('COU-1'), b.relations('COU-1')]);
  assert.equal(fake.calls.filter((c) => c === 'query issueRelations').length, 1, 'every relation, read once');
  assert.ok(!fake.calls.includes('query issue'), 'and none by itself');
  // What one writes the other sees, and a list that failed to load is asked for again.
  await a.setStage('COU-1', 'completed');
  assert.equal((await b.all()).find((i) => i.key === 'COU-1').stage, 'completed');
  let fails = true;
  const flaky = client(fake, { fetchImpl: async (...args) => {
    if (fails) throw new Error('network');
    return fake.fetchImpl(...args);
  } });
  await assert.rejects(flaky.all(), /network/);
  fails = false;
  assert.equal((await flaky.all()).length, 1, 'COU-1 is done now');
  // A client made by itself shares nothing.
  fake.calls.length = 0;
  await client(fake).all();
  assert.equal(fake.calls.filter((c) => c === 'query issues').length, 1);
});

test('whether the other end of a relation is open is read from the list', async () => {
  const fake = fakeLinear({
    states: [...STATES, QA_STATE],
    labels: [{ id: 'l-td', name: 'tech-design', parent: { id: 'g', name: 'swarm' } }],
    issues: [item(1), item(2), item(3, { stateId: 's-done' }), item(4, { stateId: 's-qa' }), item(5, { stateId: 's-qa', labelIds: ['l-td'] }), { ...item(6), key: 'OPS-6' }, { ...item(7, { stateId: 's-done' }), key: 'OPS-7' }],
    relations: [2, 3, 4, 5, 6, 7].map((n) => ({ from: `i${n}`, to: 'i1', type: 'blocks' })).concat({ from: 'i1', to: 'i2', type: 'blocks' }, { from: 'i2', to: 'i1', type: 'related' }),
  });
  const c = client(fake);
  const blockers = async () => (await c.relations('COU-1')).blockedBy.filter((r) => r.open).map((r) => r.key);
  // Finished work isn't in the list; a merged design in Review still blocks; another team's item is asked about.
  assert.deepEqual(await blockers(), ['COU-2', 'COU-5', 'OPS-6']);
  assert.deepEqual((await c.relations('COU-1')).blocking, [{ key: 'COU-2', open: true, stage: 'unstarted' }]);
  assert.equal(fake.calls.filter((x) => x === 'query issue').length, 2, "only another team's, once each");
  assert.deepEqual((await c.all()).map((i) => i.key).filter((k) => k.startsWith('OPS')), [], "another team's item doesn't join this team's work");
  // A blocker this client finishes stops blocking, and a relation it makes is there.
  await c.setStage('COU-2', 'completed');
  assert.deepEqual(await blockers(), ['COU-5', 'OPS-6']);
  await c.setStage('COU-2', 'unstarted');
  await c.relate('COU-5', 'blocked_by', ['COU-2']);
  assert.deepEqual((await c.relations('COU-5')).blockedBy, [{ key: 'COU-2', open: true, stage: 'unstarted' }]);
  // Nothing blocked: nothing in either direction.
  assert.deepEqual(await client(fakeLinear({ issues: [item(1)] })).relations('COU-1'), { blocking: [], blockedBy: [] });
});

test('a stage is the state the settings name for it, and otherwise the first state of Linear\'s type for it', async () => {
  // A team with two started states, and a "Ready" that Linear files under Backlog but the team starts work from.
  const READY = { id: 's-ready', name: 'Ready', type: 'backlog', position: 0.5 };
  const fake = fakeLinear({ states: [...STATES, READY], issues: [item(1), item(2, { stateId: 's-ready' }), item(3, { stateId: 's-review' })] });
  const stages = async (c) => (await c.all()).map((i) => i.stage);
  const stateIds = () => fake.issues.map((i) => i.stateId);
  // Nothing named: Linear's types say where each item is, and `started` is the first started state.
  const plain = client(fake);
  assert.deepEqual(await stages(plain), ['unstarted', 'backlog', 'started']);
  await plain.setStage('COU-1', 'started');
  assert.deepEqual(stateIds(), ['s-doing', 's-ready', 's-review']);
  // Named: an item in "Ready" is unstarted, and work moves to the states named, not the first of each type.
  const named = client(fakeLinear({ states: [...STATES, READY], issues: fake.issues }), { states: { unstarted: 'Ready', started: 'In Review' } });
  assert.deepEqual(await stages(named), ['started', 'unstarted', 'started']);
  await named.setStage('COU-1', 'unstarted');
  await named.setStage('COU-2', 'started');
  await named.setStage('COU-3', 'backlog');
  assert.deepEqual((await named.all()).map((i) => [i.key, i.stage]), [['COU-1', 'unstarted'], ['COU-2', 'started'], ['COU-3', 'backlog']]);
});

test('Code Complete is a stage of its own where the team has the state, and missing where it has none', async () => {
  const CODE_STATE = { id: 's-code', name: 'Code Complete', type: 'started', position: 2.5 };
  const fake = fakeLinear({ states: [...STATES, QA_STATE, CODE_STATE], issues: [item(1), item(2, { stateId: 's-code' })], relations: [{ from: 'i2', to: 'i1', type: 'blocks' }] });
  const c = client(fake);
  assert.equal((await c.all()).find((i) => i.key === 'COU-2').stage, 'code-complete');
  assert.equal(await c.hasStage('code-complete'), true);
  // The relation says where the blocker is, so the tracker can tell it no longer holds anything up.
  assert.deepEqual((await c.relations('COU-1')).blockedBy, [{ key: 'COU-2', open: true, stage: 'code-complete' }]);
  // Moving work there finds the state by name, not the first of its type; moving it back to started skips it.
  await c.setStage('COU-1', 'code-complete');
  assert.equal((await c.all()).find((i) => i.key === 'COU-1').stage, 'code-complete');
  await c.setStage('COU-1', 'started');
  assert.equal((await c.all()).find((i) => i.key === 'COU-1').stage, 'started');
  assert.equal(await client(fakeLinear({ issues: [item(1)] })).hasStage('code-complete'), false);
});

test('from the environment, the repositories of one team share their reads', () => {
  const env = { LINEAR_API_KEY: 'k', LINEAR_TEAMS: 'o/a=COU,o/b=COU,o/c=OPS' };
  const of = (repo) => linearFromEnv(repo, env).shared;
  assert.equal(of('o/a'), of('o/b'));
  assert.notEqual(of('o/a'), of('o/c'));
  assert.notEqual(of('o/a'), linearFromEnv('o/a', { ...env }).shared, 'another environment is another sign-in');
});

test('a 401 renews the app token once; client credentials are cached until a day before they expire', async () => {
  const fake = fakeLinear({ issues: [item(1)] });
  let first = true;
  const fetchImpl = async (url, opts) => {
    if (first) { first = false; return { ok: false, status: 401, json: async () => ({}), headers: { get: () => null } }; }
    return fake.fetchImpl(url, opts);
  };
  let renewed = 0;
  await t({ repo: 'getcouchy/couchy' }, client(fake, { fetchImpl, auth: { get: async () => 'Bearer a', renew: async () => { renewed++; } } })).openIssues();
  assert.equal(renewed, 1);

  const minted = [];
  const tokenFetch = async (url, { body }) => {
    minted.push(new URLSearchParams(body).get('grant_type'));
    return { ok: true, json: async () => ({ access_token: `tok${minted.length}`, expires_in: 2_592_000 }) };
  };
  const { mkdtempSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(`${tmpdir()}/linear-`);
  chmodSync(dir, 0o700);
  const file = `${dir}/token.json`;
  assert.equal(await appToken({ clientId: 'c', clientSecret: 's', file, fetchImpl: tokenFetch as Untyped }).get(), 'tok1');
  assert.equal(await appToken({ clientId: 'c', clientSecret: 's', file, fetchImpl: tokenFetch as Untyped }).get(), 'tok1', 'the next command reuses it');
  assert.equal(await appToken({ clientId: 'c', clientSecret: 's', file, fetchImpl: tokenFetch as Untyped, now: () => Date.now() + 29.5 * 86_400_000 }).get(), 'tok2', 'within a day of expiry: a new one');
  assert.deepEqual(minted, ['client_credentials', 'client_credentials']);
});

test('blockers: relations and the description, by key, old key or the GitHub number an item came from', async () => {
  const fake = fakeLinear({
    issues: [
      item(1, { description: 'Blocked by COU-4, COUCHYUX-1, #1700 and #1680. Blocks COU-5.' }),
      item(2), item(3, { stateId: 's-done' }), item(4), item(5), item(6), item(7, { stateId: 's-done' }),
    ],
    relations: [{ from: 'i6', to: 'i1', type: 'blocks' }, { from: 'i7', to: 'i1', type: 'blocks' }, { from: 'i5', to: 'i1', type: 'related' }],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const [one] = await items.openIssues();
  assert.deepEqual(await items.blockers(one), ['COU-4', 'COU-2', 'COU-6'], 'itself, a done item and a related one block nothing');
});

test('blocking relations name the open items that wait, read once with the blockers', async () => {
  const fake = fakeLinear({
    issues: [item(1, { priority: 1 }), item(2), item(3, { stateId: 's-done' })],
    relations: [{ from: 'i1', to: 'i2', type: 'blocks' }, { from: 'i1', to: 'i3', type: 'blocks' }],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const [one] = await items.openIssues();
  assert.equal(one.priority, 'urgent');
  assert.deepEqual(await items.blocking(one), ['COU-2']);
  await items.blockers(one);
  assert.equal(fake.calls.filter((c) => c === 'query issueRelations').length, 1);
});

test('a PR names a work item by key, old key, or the GitHub issue it was copied from', async () => {
  assert.deepEqual(closingIssues('Closes COU-12 and #4. Fixes flaky-2.'), ['COU-12', 4]);
  assert.deepEqual(partOfIssues('Part of COUCHYUX-7 (2 of 3)'), ['COUCHYUX-7']);
  const linked = linkedPulls([{ number: 50, body: 'Closes #1680' }, { number: 51, body: 'Part of COUCHYUX-1' }, { number: 52, body: 'Part of COU-1' }]);
  const one = { number: 'COU-1', aliases: ['COUCHYUX-1', 'getcouchy/couchy#1680', 1680], stage: 'unstarted', state: 'open', labels: [] };
  assert.deepEqual(linkedTo(linked, one).map((p) => p.number).sort(), [50, 51, 52]);
  assert.match(whyNotClaimable(one, { linked }), /PR #5[12]/);
  const sprint: Untyped = { number: 'COU-9', labels: [] };
  const f = await focusOf({ openIssues: async () => [sprint], subIssues: async () => [], blockers: async (i) => (i === sprint ? ['#1680'] : []) }, [sprint, one]);
  assert.equal(f.of(one), 'COU-9');
});

test('tracker: work items go to Linear, pull requests to GitHub; a claimed Todo item moves to In Progress', async () => {
  const fake = fakeLinear({ issues: [item(1)] });
  const log = [];
  const gh = {
    repo: 'getcouchy/couchy',
    issue: async (n) => ({ number: n, labels: [], pull_request: {} }),
    addLabel: async (n, name) => log.push(`gh add ${n} ${name}`),
    removeLabel: async () => {},
  };
  const items = t(gh, client(fake));
  assert.equal(await claim(items, 'COU-1', 'codex'), true);
  assert.equal(fake.issues[0].stateId, 's-doing', 'the first started state by position, not In Review');
  await items.addLabel(57, 'swarm/agent/codex');
  assert.deepEqual(log, ['gh add 57 swarm/agent/codex']);
});

test('commands take a key, new or old; the event names the item by repository, number and key', async () => {
  const fake = fakeLinear({ issues: [item(12), item(1)] });
  const gh = { repo: 'getcouchy/couchy', rateLimitRemaining: () => 10 };
  const { out, event } = await run('needs-human', ['COU-12', 'Which', 'one?'], { clients: [t(gh, client(fake))], me: 'codex' });
  assert.deepEqual([out.commented, out.stage, out.label], [true, 'needs-human', undefined], 'a work item goes to Needs Human, unlabelled');
  assert.deepEqual([fake.issues[0].stateId, fake.issues[0].labelIds], ['s-human', []]);
  assert.match(fake.comments.i12[0].body, /Which one\?/);
  const line = await event();
  assert.deepEqual([line.repo, line.number, line.type, line.key], ['getcouchy/couchy', 12, 'issue', 'COU-12']);
  const old = await run('needs-human', ['COUCHYUX-1', 'Old', 'key?'], { clients: [t(gh, client(fake))], me: 'codex' });
  assert.equal(old.out.stage, 'needs-human');
  assert.match(fake.comments.i1[0].body, /Old key\?/);
});

test('sweep: work items follow their PRs, each link added once; Backlog stays Backlog', async () => {
  const fake = fakeLinear({ issues: [item(1, { stateId: 's-todo' }), item(2, { stateId: 's-doing' }), item(3, { stateId: 's-backlog' })] });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const gh = t({
    repo: 'getcouchy/couchy',
    closedPulls: async () => [
      { number: 60, title: 'Old', body: 'Closes #1680', merged_at: '2026-11-16T10:00:00Z', html_url: 'https://github.com/x/60' },
      { number: 61, title: 'Shut', body: 'Closes COU-1', merged_at: null, html_url: 'https://github.com/x/61' },
    ],
  }, client(fake));
  const pulls = [
    { number: 57, title: 'Work', body: 'Part of COUCHYUX-1', html_url: 'https://github.com/x/57' },
    { number: 58, title: 'Early', body: 'Closes COU-3', html_url: 'https://github.com/x/58' },
  ];
  const { lines, linked } = await followPulls(gh, { pulls, now });
  assert.deepEqual(lines, ['COU-1 is In Progress: PR #57 is open for it.', 'COU-2 is Done: PR #60 merged.']);
  assert.deepEqual(fake.issues.map((i) => i.stateId), ['s-doing', 's-done', 's-backlog'], 'an open PR does not take an item out of Backlog');
  assert.deepEqual(fake.attachments.i3.map((a) => a.url), ['https://github.com/x/58']);
  assert.deepEqual(fake.attachments.i1.map((a) => [a.url, a.title]), [['https://github.com/x/57', 'PR #57: Work']]);
  const again = await followPulls(gh, { pulls, stored: `<!-- swarm-linked: ${JSON.stringify(linked)} -->`, now });
  assert.deepEqual(again.lines, []);
  assert.equal(fake.attachments.i1.length, 1);
  assert.equal(await client(fake).addLink('COU-1', 'https://github.com/x/57', 'again'), false, 'a link already there is not added twice');
  assert.deepEqual(readLinked('nothing'), []);
});

test('QA: work that touches what people use waits there for the owner; backend work goes to Done', () => {
  const it = (...names) => ({ labels: names.map((name) => ({ name })) });
  assert.ok(needsQA(it('area/app', 'platform/web')));
  assert.ok(!needsQA(it('area/api', 'effort/small')));
  assert.ok(needsQA(it('area/ci', 'swarm/qa')));
});

test('Review state: no agent takes an item there and it blocks nothing; merges move it once, so a failed QA stays in Todo', async () => {
  const fake = fakeLinear({
    states: [...STATES, QA_STATE],
    labels: [{ id: 'l-app', name: 'area/app' }, { id: 'l-api', name: 'area/api' }],
    issues: [
      item(1, { stateId: 's-doing', labelIds: ['l-app'] }),
      item(2, { stateId: 's-doing', labelIds: ['l-api'] }),
      item(3, { stateId: 's-qa' }),
      item(4, { description: 'Blocked by COU-3.' }),
      item(5),
    ],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const open = await items.openIssues();
  assert.deepEqual(open.map((i) => i.number), ['COU-1', 'COU-2', 'COU-4', 'COU-5'], 'an item in Review is not open work');
  assert.deepEqual((await items.inQA()).map((i) => [i.number, i.stage]), [['COU-3', 'qa']]);
  assert.deepEqual(await items.blockers(open[2]), [], 'an item in Review blocks nothing');
  assert.equal(await items.setStage('COU-5', 'started'), 'started');
  assert.equal(fake.issues[4].stateId, 's-doing', 'a claim moves to In Progress, never to Review');

  const now = Date.parse('2026-11-16T12:00:00Z');
  const merged = (number, body) => ({ number, title: `PR ${number}`, body, merged_at: '2026-11-16T10:00:00Z', html_url: `https://github.com/x/${number}` });
  const gh = t({ repo: 'getcouchy/couchy', closedPulls: async () => [merged(60, 'Closes COU-1'), merged(61, 'Closes COU-2')] }, client(fake));
  const first = await followPulls(gh, { pulls: [], now });
  assert.deepEqual(first.lines, ['COU-1 is in Review: PR #60 merged.', 'COU-2 is Done: PR #61 merged.']);
  assert.deepEqual([fake.issues[0].stateId, fake.issues[1].stateId], ['s-qa', 's-done']);
  fake.issues[0].stateId = 's-todo';
  const stored = `<!-- swarm-linked: ${JSON.stringify(first.linked)} -->`;
  const again = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => [merged(60, 'Closes COU-1')] }, client(fake)), { pulls: [], stored, now });
  assert.deepEqual(again.lines, []);
  assert.equal(fake.issues[0].stateId, 's-todo');

  const noQa = t({ repo: 'getcouchy/couchy' }, client(fakeLinear({ issues: [item(1)] })));
  assert.equal(await noQa.setStage('COU-1', 'qa'), 'completed', 'a team with no Review state sends it to Done');
});

test('project branches: a merge into one makes its item Code Complete, unblocks its project\'s work only, and the project\'s own PR moves them on', async () => {
  const CODE_STATE = { id: 's-code', name: 'Code Complete', type: 'started', position: 2.5 };
  const inP = { projectId: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' };
  const fake = fakeLinear({
    states: [...STATES, QA_STATE, CODE_STATE],
    labels: [{ id: 'l-app', name: 'area/app' }],
    issues: [
      item(1, { ...inP, stateId: 's-doing', labelIds: ['l-app'] }),
      item(2, { ...inP, description: 'Blocked by COU-1.' }), // the same project: starts from the branch once COU-1 is in it
      item(3, { description: 'Blocked by COU-1.' }), // in no project: waits for COU-1 to merge into main
      item(4, { ...inP, stateId: 's-doing' }), // split into COU-5 and COU-6
      item(5, { ...inP, stateId: 's-doing', parentId: 'i4' }),
      item(6, { ...inP, stateId: 's-done', parentId: 'i4' }),
    ],
  });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const merged = (number, body, more = {}) => ({ number, title: `PR ${number}`, body, merged_at: '2026-11-16T10:00:00Z', html_url: `https://github.com/x/${number}`, base: { ref: 'project/P-COU-7/graph-functions-abc' }, head: { ref: `b${number}` }, ...more });
  const intoBranch = [merged(70, 'Closes COU-1'), merged(71, 'Closes COU-5')];
  const items = t({ repo: 'getcouchy/couchy', closedPulls: async () => intoBranch }, client(fake));
  // The branch's name is read from Linear: the project's identifier, then the end of its address.
  assert.equal(projectBranch((await items.openIssues()).find((i) => i.number === 'COU-1')), 'project/P-COU-7/graph-functions-abc');
  const first = await followPulls(items, { pulls: [], now });
  assert.deepEqual(first.lines, [
    'COU-1 is Code Complete: PR #70 merged into project/P-COU-7/graph-functions-abc.',
    'COU-5 is Code Complete: PR #71 merged into project/P-COU-7/graph-functions-abc.',
    'COU-4 is Code Complete: its sub-issues merged into its project\'s branch.',
  ]);
  assert.deepEqual(first.merged, [], 'nothing reached main, so nothing waits for a walk');
  assert.deepEqual(fake.issues.map((i) => i.stateId), ['s-code', 's-todo', 's-todo', 's-code', 's-code', 's-done']);
  const open = await items.openIssues();
  const byNumber = (n) => open.find((i) => i.number === n);
  assert.deepEqual(await items.blockers(byNumber('COU-2')), [], 'Code Complete in the same project blocks nothing');
  assert.deepEqual(await items.blockers(byNumber('COU-3')), ['COU-1'], 'outside the project it still blocks');

  // The project's own PR, its branch into main, moves what was Code Complete on: Review for what people use, else Done.
  const projectPull = merged(80, 'Merges the project Graph functions into `main`.', { base: { ref: 'main' }, head: { ref: 'project/P-COU-7/graph-functions-abc' } });
  const stored = `<!-- swarm-linked: ${JSON.stringify(first.linked)} -->`;
  const after = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => [...intoBranch, projectPull] }, client(fake)), { pulls: [], stored, now });
  assert.deepEqual(after.lines, [
    'COU-1 is in Review: PR #80 merged its project into main.',
    'COU-4 is in Review: PR #80 merged its project into main.',
    'COU-5 is Done: PR #80 merged its project into main.',
  ]);
  assert.deepEqual(after.merged.map((m) => [m.key, m.pull]), [['COU-1', 80], ['COU-4', 80]], 'a split item is walked as a whole, its parts are not');
  assert.deepEqual(fake.issues.map((i) => i.stateId), ['s-qa', 's-todo', 's-todo', 's-qa', 's-done', 's-done']);
  const again = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => [...intoBranch, projectPull] }, client(fake)), { pulls: [], stored: `<!-- swarm-linked: ${JSON.stringify(after.linked)} -->`, now });
  assert.deepEqual(again.lines, [], 'each merge moves its items once');
});

test('project branches: the sweep may change the base of the agents\' own open PRs only, and knows each by the open items it closes', async () => {
  const fake = fakeLinear({ states: [...STATES, QA_STATE], issues: [item(1, { stateId: 's-doing' }), item(2, { stateId: 's-doing' }), item(3, { stateId: 's-done' })] });
  const gh = t({ repo: 'getcouchy/couchy' }, client(fake));
  const pr = (number, body, labels = ['swarm/pr']): Untyped => ({ number, body, labels: labels.map((name) => ({ name })), head: { ref: `claude/${number}` }, base: { ref: 'main' } });
  const movable = await movablePulls(gh, [
    pr(70, 'Closes COU-1\n\nPart of COU-2'),
    pr(71, 'Part of COU-2'),
    pr(72, 'Closes COU-3'), // finished work: nothing open to place it by
    pr(73, 'Closes COU-1', ['swarm/pr', 'swarm/hands-off']),
    pr(74, 'Closes COU-1', ['swarm/review-only']),
    pr(75, 'Closes COU-1', ['swarm/pr', 'swarm/agent/codex']),
    pr(76, 'Closes COU-1', []),
  ]);
  assert.deepEqual(movable.map((m) => [m.pull.number, m.items.map((i) => i.number)]), [[70, ['COU-1']], [71, ['COU-2']], [72, []]]);
});

test('project branches: only what was in the branch merges with it, a finished item comes back, and another repository\'s blocker still blocks', async () => {
  const CODE_STATE = { id: 's-code', name: 'Code Complete', type: 'started', position: 2.5 };
  const inP = { projectId: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' };
  const issues = () => [
    item(1, { ...inP, stateId: 's-code' }), // in the branch when the project merged
    item(2, { ...inP, stateId: 's-doing' }), // its PR merged into the branch after the project's PR did
    item(3, { ...inP, stateId: 's-done' }), // the tracker's own link to GitHub moved it to Done on its merge into the branch
    item(4, { ...inP, stateId: 's-code', labelIds: ['l-agent'] }), // the same project, in another repository's branch
    item(5, { ...inP, description: 'Blocked by COU-4.' }),
  ];
  const fake = fakeLinear({ states: [...STATES, QA_STATE, CODE_STATE], labels: [{ id: 'l-agent', name: 'repo/couchy-agent' }], issues: issues() });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const merged = (number, body, at, more = {}) => ({ number, title: `PR ${number}`, body, merged_at: at, html_url: `https://github.com/x/${number}`, base: { ref: 'project/P-COU-7/graph-functions-abc' }, head: { ref: `b${number}` }, ...more });
  const closed = [
    merged(81, 'Closes COU-2', '2026-11-16T11:00:00Z'),
    merged(82, 'Closes COU-3', '2026-11-16T09:00:00Z'),
    merged(80, 'Merges the project Graph functions into `main`.', '2026-11-16T10:00:00Z', { base: { ref: 'main' }, head: { ref: 'project/P-COU-7/graph-functions-abc' } }),
  ];
  const items = t({ repo: 'getcouchy/couchy', closedPulls: async () => closed }, client(fake));
  const first = await followPulls(items, { pulls: [], now });
  assert.deepEqual(first.lines, [
    'COU-2 is Code Complete: PR #81 merged into project/P-COU-7/graph-functions-abc.',
    'COU-3 is in Review: PR #80 merged its project into main.', // on main already: not back to Code Complete first
    'COU-1 is in Review: PR #80 merged its project into main.',
  ]);
  assert.deepEqual(fake.issues.map((i) => i.stateId), ['s-qa', 's-code', 's-qa', 's-code', 's-todo'], 'COU-2 is not on main: it merges with the project\'s next PR');
  const again = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => [closed[2]] }, client(fake)), { pulls: [], stored: `<!-- swarm-linked: ${JSON.stringify(first.linked)} -->`, now });
  assert.deepEqual([again.lines, fake.issues[1].stateId], [[], 's-code'], 'a project\'s merge moves its items once, whatever the list of closed PRs still holds');
  const open = await items.openIssues();
  assert.deepEqual(await items.blockers(open.find((i) => i.number === 'COU-5')), ['COU-4'], 'its code is in another repository\'s branch, not this one\'s');

  // No Code Complete state: nothing to move the item to, and nothing thrown. keepProjects says so on the desk.
  const bare = fakeLinear({ states: [...STATES, QA_STATE], issues: issues().slice(1, 2) });
  const none = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => closed.slice(0, 1) }, client(bare)), { pulls: [], now });
  assert.deepEqual([none.lines, bare.issues[0].stateId], [[], 's-doing']);
});

/** Items of one project, and its PRs: #70 merged COU-1 into its branch, then #80 shipped the branch. */
function shippedProject(issue: Untyped = {}, more: Untyped[] = []): Untyped {
  const inP = { projectId: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' };
  const branch = 'project/P-COU-7/graph-functions-abc';
  const verdict = (id, name) => ({ id, name, parent: { id: 'g-v', name: 'qa-verdict' } });
  const fake = fakeLinear({
    states: [...STATES, QA_STATE, { id: 's-code', name: 'Code Complete', type: 'started', position: 2.5 }],
    labels: [{ id: 'l-app', name: 'area/app' }, verdict('l-pass', 'pass'), verdict('l-fail', 'fail')],
    issues: [item(1, { ...inP, labelIds: ['l-app'], ...issue }), ...more.map((m, i) => item(i + 2, { ...inP, ...m }))],
  });
  const pr = (number, merged_at, head, base, body = ''): Untyped => ({ number, title: `PR ${number}`, body, labels: [], merged_at, merge_commit_sha: `m${number}`, html_url: `https://github.com/getcouchy/couchy/pull/${number}`, head: { ref: head }, base: { ref: base } });
  const into = pr(70, '2026-11-16T08:36:00Z', 'issue/COU-1/x', branch, 'Closes COU-1');
  const ship = pr(80, '2026-11-16T09:06:00Z', branch, 'main');
  const all = [into, ship];
  const gh = (closed = all) => t({
    repo: 'getcouchy/couchy', closedPulls: async () => closed, pull: async (n) => all.find((p) => p.number === n),
    pullsFrom: async (b) => all.filter((p) => p.head.ref === b && p.base.ref === 'main'),
    contains: async (at) => at.startsWith('bbb'), // a commit with the ship in it
  }, client(fake)) as Untyped;
  return { fake, gh, pr, all, into, ship, branch, now: Date.parse('2026-11-16T12:00:00Z'), stage: () => fake.issues[0].stateId, labels: () => fake.issues[0].labelIds };
}

test('a merge into a project\'s branch that the project\'s PR has shipped since never moves its item back to Code Complete, in any order', async () => {
  for (const order of ['ship first', 'ship last']) {
    // What the desk remembers is lost before each run after the first, as when a run died or the pair was dropped.
    const p = shippedProject({ stateId: 's-code' });
    const closed = order === 'ship first' ? [p.ship, p.into] : [p.into, p.ship];
    const first = await followPulls(p.gh(closed), { pulls: [], now: p.now });
    assert.deepEqual([first.lines, p.stage()], [['COU-1 is in Review: PR #80 merged its project into main.'], 's-qa'], order);
    assert.deepEqual((await followPulls(p.gh(closed), { pulls: [], now: p.now })).lines, [], `${order}, replayed`);
    // The ship is no longer among the closed PRs the host lists: the link it left on the item still tells.
    assert.deepEqual((await followPulls(p.gh([p.into]), { pulls: [], now: p.now })).lines, [], `${order}, without the ship`);
    assert.equal(p.stage(), 's-qa');
    // Walked and closed by the owner, or sent back and being built again: neither is touched.
    for (const stage of ['s-done', 's-todo', 's-doing']) {
      p.fake.issues[0].stateId = stage;
      assert.deepEqual((await followPulls(p.gh(closed), { pulls: [], now: p.now })).lines, [], `${order}, ${stage}`);
      assert.equal(p.stage(), stage);
    }
    // Its fix merges into the branch after that ship: that one is Code Complete, until the next.
    const fix = p.pr(90, '2026-11-16T11:00:00Z', 'issue/COU-1/fix', p.branch, 'Closes COU-1');
    p.all.push(fix);
    const again = await followPulls(p.gh([fix, ...closed]), { pulls: [], now: p.now });
    assert.deepEqual([again.lines, p.stage()], [[`COU-1 is Code Complete: PR #90 merged into ${p.branch}.`], 's-code'], order);
    assert.deepEqual((await followPulls(p.gh([...closed, fix]), { pulls: [], now: p.now })).lines, [], `${order}: the older merge and ship leave the fix waiting`);
    assert.equal(p.stage(), 's-code');
  }
});

test('an item that merged and shipped between two sweeps goes on to Review, unless it is being built again', async () => {
  for (const closedFirst of [0, 1]) {
    const p = shippedProject({ stateId: 's-doing', labelIds: ['l-app', 'l-pass'] });
    const { lines, merged } = await followPulls(p.gh(closedFirst ? [p.ship, p.into] : [p.into, p.ship]), { pulls: [], now: p.now });
    assert.deepEqual(lines, ['COU-1: `qa-verdict/pass` taken off: PR #80 merged since that verdict.', 'COU-1 is in Review: PR #80 merged its project into main.']);
    assert.deepEqual([p.stage(), p.labels(), merged.map((m) => [m.key, m.pull, m.sha])], ['s-qa', ['l-app'], [['COU-1', 80, 'm80']]]);
  }
  const p = shippedProject({ stateId: 's-doing' });
  const open = { ...p.pr(91, null, 'issue/COU-1/again', p.branch, 'Closes COU-1'), draft: true };
  assert.deepEqual((await followPulls(p.gh(), { pulls: [open], now: p.now })).lines, []);
  assert.equal(p.stage(), 's-doing');
});

test('an item put back in Code Complete after it shipped moves on again, to be walked where it has no verdict on that code', async () => {
  const comment = (name, at) => [{ id: 'v1', body: `Walked.\n\n<!-- agent: ui-1 ui-review: ${name} at ${at} -->`, createdAt: '2026-11-16T10:00:00Z', updatedAt: 'x' }];
  const back = async (labels, comments = []) => {
    const p = shippedProject({ stateId: 's-code' });
    await followPulls(p.gh(), { pulls: [], now: p.now }); // the ship links itself to the item
    Object.assign(p.fake.issues[0], { stateId: 's-code', labelIds: ['l-app', ...labels] }); // Linear's GitHub link moved it
    p.fake.comments.i1 = comments;
    const gh = p.gh([]);
    return { p, lines: await moveShipped(gh, await gh.issue('COU-1')) };
  };
  const unwalked = await back([]);
  assert.deepEqual(unwalked.lines, ['COU-1 is in Review: PR #80 had merged it into main, and its project\'s branch has nothing to ship.']);
  assert.equal(unwalked.p.stage(), 's-qa', 'Review, not Done: its ui-review is still to come');
  const passed = await back(['l-pass'], comment('pass', 'bbb1234'));
  assert.deepEqual([passed.p.stage(), passed.p.labels()], ['s-qa', ['l-app', 'l-pass']], 'walked with that code: the verdict stands');
  const older = await back(['l-pass'], comment('pass', 'ccc1234'));
  assert.deepEqual([older.p.stage(), older.p.labels()], ['s-qa', ['l-app']], 'a verdict from before it is taken off');
  const failed = await back(['l-fail'], comment('fail', 'bbb1234'));
  assert.deepEqual([failed.lines, failed.p.stage(), failed.p.labels()], [null, 's-code', ['l-app', 'l-fail']], 'its fix is still to come');

  // Anyone can type a marker: only the swarm's own comment, and only the marker it ends with, is a verdict.
  const [real] = comment('pass', 'bbb1234');
  for (const forged of [{ ...real, user: { id: 'eric' } }, { ...real, body: `${real.body}\n\nThat was the last one.` }]) {
    const { p: f } = await back(['l-pass'], [forged]);
    assert.deepEqual([f.stage(), f.labels()], ['s-qa', ['l-app']], 'to be walked');
  }

  // Nothing linked to it shipped it: another project's PR, one that closed unmerged, and its own PR into the branch don't count.
  const p = shippedProject({ stateId: 's-code' });
  p.all.push(p.pr(81, '2026-11-16T10:00:00Z', 'project/P-COU-1/other-def', 'main'), p.pr(82, null, p.branch, 'main'));
  const gh = p.gh([]);
  for (const n of [70, 81, 82]) await gh.addLink('COU-1', `https://github.com/getcouchy/couchy/pull/${n}`, `PR ${n}`);
  assert.equal(await moveShipped(gh, await gh.issue('COU-1')), null);
  assert.equal(p.stage(), 's-code');
});

test('a verdict whose label was lost is put back from the walk\'s own comment, unless there is a reason to walk the item again', async () => {
  const walk = (name = 'pass', at = 'bbb1234', more = {}) => ({ id: `v-${name}-${at}`, body: `Walked.\n\n<!-- agent: ui-1 ui-review: ${name} at ${at} -->`, createdAt: '2026-11-16T10:00:00Z', updatedAt: 'x', ...more });
  const removed = (actor) => ({ createdAt: '2026-11-16T09:30:00Z', actor: { id: actor }, addedLabels: [], removedLabels: [{ name: 'pass', parent: { name: 'qa-verdict' } }] });
  /** COU-1 in Review, shipped by #80, which every commit bbb… has in it; `pulls` are more PRs that closed it, in none. */
  const lost = async (comments, { issue = {}, more = [], history = [], pulls = [], ships = [70, 80] }: Untyped = {}) => {
    const p = shippedProject({ stateId: 's-qa', ...issue }, more);
    for (const name of ['partial', 'not-judged']) p.fake.labels.push({ id: `l-${name}`, name, parent: { id: 'g-v', name: 'qa-verdict' } });
    p.fake.labels.push({ id: 'l-ui', name: 'swarm/agent/ui-1' });
    p.all.push(...pulls.map((make) => make(p)));
    p.fake.comments.i1 = comments;
    p.fake.history.i1 = history;
    if (!ships.includes(80)) p.all.splice(p.all.indexOf(p.ship), 1);
    const gh = p.gh();
    gh.contains = async (at, sha) => at.startsWith('bbb') && sha === 'm80';
    for (const n of [70, ...pulls.map((_, i) => p.all[i + 2].number)]) await gh.addLink('COU-1', `https://github.com/getcouchy/couchy/pull/${n}`, `PR ${n}`);
    const lines = await restoreVerdicts(gh);
    return [lines.length, p.labels().filter((l) => l !== 'l-app')];
  };
  for (const name of ['pass', 'partial', 'not-judged']) assert.deepEqual(await lost([walk(name)]), [1, [`l-${name}`]], name);
  assert.deepEqual(await lost([walk()], { history: [removed('bot')] }), [1, ['l-pass']], 'the sweep took it off, not a person');
  assert.deepEqual(await lost([walk('fail', 'bbb0000'), walk('pass', 'bbb1234', { createdAt: '2026-11-16T11:00:00Z' })]), [1, ['l-pass']], 'the newest walk is what counts');

  const again = async (why, comments, over = {}, labels: string[] = []) => assert.deepEqual(await lost(comments, over), [0, labels], why);
  await again('never walked', []);
  await again('a person took it off, though it was walked since', [walk()], { history: [removed('eric')] });
  await again('a forged marker', [walk('pass', 'bbb1234', { user: { id: 'eric' } })]);
  await again('a forged marker after a real walk that failed', [walk('fail'), walk('pass', 'bbb1234', { user: { id: 'eric' }, createdAt: '2026-11-16T11:00:00Z' })]);
  await again('walked before the ship', [walk('pass', 'ccc1234')]);
  await again('its newest walk failed', [walk(), walk('fail', 'bbb1234', { createdAt: '2026-11-16T11:00:00Z' })]);
  await again('a newer merge into main', [walk()], { pulls: [(p) => p.pr(90, '2026-11-16T11:00:00Z', 'fix', 'main', 'Closes COU-1')] });
  await again('a newer merge into the branch, not shipped', [walk()], { pulls: [(p) => p.pr(90, '2026-11-16T11:00:00Z', 'fix', p.branch, 'Closes COU-1')] });
  await again('its project has not shipped', [walk()], { ships: [70] });
  await again('split', [walk()], { more: [{ parentId: 'i1', stateId: 's-done' }] });
  await again('held', [walk()], { issue: { labelIds: ['l-app', 'l-ui'] } }, ['l-ui']);
  await again('sent back', [walk()], { issue: { stateId: 's-todo' } });
});

const pullUrl = (n, repo = 'getcouchy/couchy') => `https://github.com/${repo}/pull/${n}`;
const UI = { me: 'claude-ui-1', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all' } as Untyped;

test('a ship whose item had left Code Complete before it was followed is linked to it, and takes off a verdict from before', async () => {
  const p = shippedProject({ stateId: 's-doing', labelIds: ['l-app', 'l-pass'] });
  p.fake.comments.i1 = [{ id: 'v', body: 'Walked.\n\n<!-- agent: ui-1 ui-review: pass at ccc1234 -->', createdAt: '2026-11-16T08:00:00Z', updatedAt: 'x' }];
  p.all.pop(); // #80 has not merged yet
  const first = await followPulls(p.gh(), { pulls: [], now: Date.parse('2026-11-16T08:40:00Z') });
  p.all.push(p.ship);
  assert.equal(p.stage(), 's-code');
  p.fake.issues[0].stateId = 's-qa'; // by a person, before the sweep saw #80
  const stored = (r) => `<!-- swarm-linked getcouchy/couchy: ${JSON.stringify(r.linked)} -->`;
  const second = await followPulls(p.gh(), { pulls: [], stored: stored(first), now: p.now });
  assert.deepEqual([second.lines, p.stage(), p.labels()], [['COU-1: `qa-verdict/pass` taken off: PR #80 merged since that verdict.'], 's-qa', ['l-app']]);
  assert.deepEqual([p.fake.attachments.i1.map((a) => a.url), second.merged.map((m) => [m.key, m.pull])], [[pullUrl(70), pullUrl(80)], [['COU-1', 80]]]);
  // Walked since: the project's next ship, with nothing of this item in it, leaves its verdict alone.
  p.fake.issues[0].labelIds = ['l-app', 'l-pass'];
  p.all.push(p.pr(81, '2026-11-16T11:00:00Z', p.branch, 'main'));
  const third = await followPulls(p.gh(), { pulls: [], stored: stored(second), now: p.now });
  assert.deepEqual([third.lines, third.merged, p.labels()], [[], [], ['l-app', 'l-pass']]);
});

test('a ship that is neither linked nor among the last closed PRs is found by its branch; one that isn\'t there is never taken for walked', async () => {
  const records = { none: {}, ship: { 'COU-1': { pull: 80, sha: 'm80', at: '2026-11-16T09:06:00Z' } }, branch: { 'COU-1': { pull: 70, sha: 'm70', at: '2026-11-16T08:36:00Z' } } };
  for (const shipped of [true, false]) {
    for (const [name, waiting] of Object.entries(records).filter(([n]) => shipped || n !== 'ship')) {
      const p = shippedProject({ stateId: 's-qa' });
      if (!shipped) p.all.pop();
      const gh = p.gh([]);
      Object.assign(gh, { commit: async (s) => ({ sha: s === 'main' ? 'head' : s, parents: [{ sha: `before-${s}` }] }), compare: async () => ({ ahead_by: 5, merge_base_commit: { sha: 'parted' } }) });
      await gh.addLink('COU-1', pullUrl(70), 'PR 70');
      const [c] = await FUNCTIONS['ui-review'].candidates(snapshot(gh), UI) as Untyped;
      assert.equal(c.why === null, shipped, `${name}: offered only once it is on main`);
      const { verified } = await trackVerified(gh, { stored: verifiedMarkers({ waiting }).join('\n'), now: p.now });
      assert.deepEqual([verified?.commit, verified?.heldBy.map((h) => h.pull), verified?.unplaced], shipped ? ['before-m80', [80], []] : ['parted', [70], []], `${name}, ${shipped}`);
    }
  }
});

test('a verdict that another repository\'s merge took off is not put back', async () => {
  const p = shippedProject({ stateId: 's-qa', labelIds: ['l-app', 'l-pass'] });
  p.fake.comments.i1 = [{ id: 'v', body: 'Walked.\n\n<!-- agent: ui-1 ui-review: pass at bbb1234 -->', createdAt: '2026-11-16T10:00:00Z', updatedAt: 'x' }];
  await p.gh().addLink('COU-1', pullUrl(70), 'PR 70');
  const other = { ...p.pr(5, '2026-11-16T11:00:00Z', 'f', 'main', 'Closes COU-1'), html_url: pullUrl(5, 'getcouchy/couchy-agent') };
  const agent = t({ repo: 'getcouchy/couchy-agent', closedPulls: async () => [other], pull: async () => other, contains: async () => { throw Object.assign(new Error('not found'), { status: 404 }); } },
    client(p.fake, { repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' })) as Untyped;
  assert.deepEqual((await followPulls(agent, { pulls: [], now: p.now })).lines, ['COU-1: `qa-verdict/pass` taken off: PR #5 merged since that verdict.']);
  assert.deepEqual([await restoreVerdicts(p.gh()), p.labels()], [[], ['l-app']]);
});

test('a link that can\'t be read costs its own item at most: the rest are offered, and get their verdicts back', async () => {
  for (const [status, first] of [[404, true], [502, false]] as const) {
    const p = shippedProject({ stateId: 's-qa' }, [{ stateId: 's-qa', labelIds: ['l-app'] }]);
    p.all.push(p.pr(71, '2026-11-16T08:40:00Z', 'b71', p.branch, 'Closes COU-2'));
    const walked = { body: 'Walked.\n\n<!-- agent: ui-1 ui-review: pass at bbb1234 -->', createdAt: '2026-11-16T10:00:00Z', updatedAt: 'x' };
    Object.assign(p.fake.comments, { i1: [{ id: 'v1', ...walked }], i2: [{ id: 'v2', ...walked }] });
    const gh = p.gh();
    const { pull } = gh;
    gh.pull = async (n) => (n === 999 ? Promise.reject(Object.assign(new Error(`GET /pulls/999: ${status}`), { status })) : pull(n));
    for (const n of [70, 999]) await gh.addLink('COU-1', pullUrl(n), `PR ${n}`);
    await gh.addLink('COU-2', pullUrl(71), 'PR 71');
    const found = await FUNCTIONS['ui-review'].candidates(snapshot(gh), UI) as Untyped[];
    const why = first ? null : 'its pull requests can\'t be read (GET /pulls/999: 502)';
    assert.deepEqual(Object.fromEntries(found.map((c) => [c.ref, c.why])), { 'COU-1': why, 'COU-2': null }, String(status));
    const lines = await restoreVerdicts(gh);
    assert.match(lines[0]!, first ? /^COU-1: `qa-verdict\/pass` put back/ : /^COU-1: couldn't tell whether its last ui-review still stands: GET \/pulls\/999: 502$/);
    assert.match(lines[1]!, /^COU-2: `qa-verdict\/pass` put back/);
    assert.deepEqual(p.fake.issues.map((i) => i.labelIds.includes('l-pass')), [first, true]);
  }
});

test('a spent request budget ends the ui queue and the restoring of verdicts at the first item, rather than be waited for at each', async () => {
  const p = shippedProject({ stateId: 's-qa' }, [{ stateId: 's-qa' }, { stateId: 's-qa' }]);
  const asked: string[] = [];
  const spent = (what: string) => async () => { asked.push(what); throw Object.assign(new Error('Linear\'s budget is spent'), { status: 429 }); };
  const gh = Object.assign(p.gh(), { links: spent('links'), comments: spent('comments') });
  await assert.rejects(async () => FUNCTIONS['ui-review'].candidates(snapshot(gh), UI), /budget is spent/);
  assert.deepEqual(asked.splice(0), ['links']);
  await assert.rejects(restoreVerdicts(gh), /budget is spent/);
  assert.deepEqual(asked, ['comments']);
});

test('an item an agent held while its merge and its ship were followed moves on once it is let go', async () => {
  const p = shippedProject({ stateId: 's-doing' });
  await p.gh().addLabel('COU-1', 'swarm/agent/claude');
  const held = await followPulls(p.gh(), { pulls: [], now: p.now });
  assert.deepEqual([held.lines, p.stage()], [[], 's-doing'], 'left alone while it is held');
  assert.ok(!held.linked.includes('COU-1>70'), 'and not recorded as followed');
  await p.gh().removeLabel('COU-1', 'swarm/agent/claude');
  const next = await followPulls(p.gh(), { pulls: [], stored: `<!-- swarm-linked: ${JSON.stringify(held.linked)} -->`, now: p.now });
  assert.deepEqual([next.lines, p.stage()], [['COU-1 is in Review: PR #80 merged its project into main.'], 's-qa']);
  assert.deepEqual(next.merged.map((m) => [m.key, m.pull]), [['COU-1', 80]], 'and holds the verified commit');
  const after = await followPulls(p.gh(), { pulls: [], stored: `<!-- swarm-linked: ${JSON.stringify(next.linked)} -->`, now: p.now });
  assert.deepEqual([after.lines, after.merged], [[], []], 'once');
});

test('an item a ui-review held while its merge and its ship were followed, and then failed, stays in Todo for its fix', async () => {
  // At bbb1234 the walk had the ship in it; at ccc1234 it did not, so that verdict says nothing about what shipped.
  for (const [at, stage, labels] of [['bbb1234', 's-todo', ['l-app', 'l-fail']], ['ccc1234', 's-qa', ['l-app']]] as const) {
    const p = shippedProject({ stateId: 's-qa' });
    await p.gh().addLabel('COU-1', 'swarm/agent/claude');
    const held = await followPulls(p.gh(), { pulls: [], now: p.now });
    assert.deepEqual([held.lines, p.stage()], [[], 's-qa'], 'left alone while it is held');
    await p.gh().removeLabel('COU-1', 'swarm/agent/claude');
    Object.assign(p.fake.issues[0], { stateId: 's-todo', labelIds: ['l-app', 'l-fail'] });
    p.fake.comments.i1 = [{ id: 'v1', body: `Walked.\n\n<!-- agent: ui-1 ui-review: fail at ${at} -->`, createdAt: '2026-11-16T11:00:00Z', updatedAt: 'x' }];
    const next = await followPulls(p.gh(), { pulls: [], stored: `<!-- swarm-linked: ${JSON.stringify(held.linked)} -->`, now: p.now });
    assert.deepEqual([p.stage(), p.labels()], [stage, labels], at);
    assert.ok(next.linked.includes('COU-1>80'), `${at}: and the ship is recorded as followed`);
    assert.deepEqual((await followPulls(p.gh(), { pulls: [], now: p.now })).lines, [], `${at}: once, whatever the desk remembers`);
    assert.equal(p.stage(), stage);
  }
});

test('an item whose fix merged after its ship is not credited to that ship: only to one that had the fix', async () => {
  const p = shippedProject({ stateId: 's-code' });
  await followPulls(p.gh(), { pulls: [], now: p.now });
  Object.assign(p.fake.issues[0], { stateId: 's-code', labelIds: ['l-app', 'l-pass'] }); // sent back with its verdict still on, and fixed
  const fix = p.pr(90, '2026-11-16T11:00:00Z', 'issue/COU-1/fix', p.branch, 'Closes COU-1');
  const second = p.pr(95, '2026-11-16T11:30:00Z', p.branch, 'main');
  p.all.push(fix, second);
  const gh = p.gh([]);
  await gh.addLink('COU-1', fix.html_url, 'PR 90');
  assert.equal(await moveShipped(gh, await gh.issue('COU-1')), null, 'the second ship isn\'t linked to it yet');
  assert.deepEqual([p.stage(), p.labels()], ['s-code', ['l-app', 'l-pass']]);
  await gh.addLink('COU-1', second.html_url, 'PR 95');
  assert.match((await moveShipped(gh, await gh.issue('COU-1')))!.at(-1)!, /^COU-1 is in Review: PR #95 had merged it into main/);
  assert.equal(p.stage(), 's-qa');
});

test('a merge takes a ui-review\'s verdict off its item, whoever moved the item to Review', async () => {
  const verdict = (id, name) => ({ id, name, parent: { id: 'g-v', name: 'qa-verdict' } });
  const fake = fakeLinear({
    states: [...STATES, QA_STATE],
    labels: [{ id: 'l-app', name: 'area/app' }, verdict('l-pass', 'pass'), verdict('l-fail', 'fail')],
    issues: [
      item(1, { stateId: 's-qa', labelIds: ['l-app', 'l-pass'] }), // walked, then a second PR for it merged; Linear's own link kept it in Review
      item(2, { stateId: 's-doing', labelIds: ['l-app', 'l-fail'] }), // failed, sent back, and now its fix has merged
      item(3, { stateId: 's-qa', labelIds: ['l-pass'] }), // walked, and nothing has merged for it since
      item(4, { stateId: 's-done', labelIds: ['l-pass'] }), // the owner's Done is final
    ],
  });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const merged = (number, body) => ({ number, title: `PR ${number}`, body, merged_at: '2026-11-16T10:00:00Z', html_url: `https://github.com/getcouchy/couchy/pull/${number}` });
  const closedPulls = async () => [merged(60, 'Closes COU-1'), merged(61, 'Closes COU-2'), merged(62, 'Closes COU-4')];
  const first = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls }, client(fake)), { pulls: [], now });
  assert.deepEqual(first.lines, [
    'COU-1: `qa-verdict/pass` taken off: PR #60 merged since that verdict.',
    'COU-2: `qa-verdict/fail` taken off: PR #61 merged since that verdict.',
    'COU-2 is in Review: PR #61 merged.',
  ]);
  // The merges it followed into Review, for the verified commit: not the one whose item is Done.
  assert.deepEqual(first.merged.map((m) => [m.key, m.pull, m.at]), [['COU-1', 60, '2026-11-16T10:00:00Z'], ['COU-2', 61, '2026-11-16T10:00:00Z']]);
  assert.deepEqual(fake.issues.map((i) => i.labelIds), [['l-app'], ['l-app'], ['l-pass'], ['l-pass']]);
  assert.deepEqual(fake.issues.map((i) => i.stateId), ['s-qa', 's-qa', 's-qa', 's-done']);
  // Once for each merge: a verdict given after it stays.
  fake.issues[0].labelIds.push('l-pass');
  const stored = `<!-- swarm-linked: ${JSON.stringify(first.linked)} -->`;
  const again = await followPulls(t({ repo: 'getcouchy/couchy', closedPulls }, client(fake)), { pulls: [], stored, now });
  assert.deepEqual(again.lines, []);
  assert.deepEqual(fake.issues[0].labelIds, ['l-app', 'l-pass']);
});

test('two repositories on one desk each keep their own pairs, so a verdict given after a merge stays through both sweeps', async () => {
  const verdict = (id, name) => ({ id, name, parent: { id: 'g-v', name: 'qa-verdict' } });
  const fake = fakeLinear({
    states: [...STATES, QA_STATE],
    labels: [{ id: 'l-app', name: 'area/app' }, verdict('l-pass', 'pass')],
    issues: [item(1, { stateId: 's-doing', labelIds: ['l-app'] }), item(2, { stateId: 's-doing', labelIds: ['l-app'] })],
  });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const merged = (repo, number, body) => ({ number, title: `PR ${number}`, body, merged_at: '2026-11-16T10:00:00Z', html_url: `https://github.com/${repo}/pull/${number}` });
  const couchy = () => t({ repo: 'getcouchy/couchy', closedPulls: async () => [merged('getcouchy/couchy', 60, 'Closes COU-1')] }, client(fake));
  const agent = () => t({ repo: 'getcouchy/couchy-agent', closedPulls: async () => [merged('getcouchy/couchy-agent', 34, 'Closes COU-2')] },
    client(fake, { repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' }));
  // What the desk holds now: its body and the one comment with the markers.
  const desk = fake.issues.length;
  const stored = async (gh) => {
    const key = `COU-${fake.issues[desk].number}`;
    const stateComment = (await gh.comments(key)).find((c) => /agent-desk-state/.test(c.body));
    return { desk: await gh.issue(key), stateComment, stored: stateComment.body };
  };
  // A sweep run: follow the merges, then write the desk.
  const run = async (gh, first = false) => {
    const was = first ? { desk: null, stateComment: null, stored: '' } : await stored(gh);
    const followed = await followPulls(gh, { pulls: [], stored: was.stored, now });
    await writeDesk(gh, { desk: was.desk, stateComment: was.stateComment, overdue: [], fixed: [], linked: followed.linked, now, comments: false });
    return followed;
  };

  assert.deepEqual((await run(couchy(), true)).lines, ['COU-1 is in Review: PR #60 merged.']);
  assert.deepEqual((await run(agent())).lines, ['COU-2 is in Review: PR #34 merged.']);
  const after = (await stored(couchy())).stored;
  assert.match(after, /<!-- swarm-linked getcouchy\/couchy: \[.*"COU-1>60".*\] -->/);
  assert.match(after, /<!-- swarm-linked getcouchy\/couchy-agent: \[.*"COU-2>34".*\] -->/);
  assert.ok(!readLinked(after, 'getcouchy/couchy-agent').includes('COU-1>60'), 'each list holds its own repository\'s pairs');

  // The ui-review walks both after their merges; neither sweep's next run takes a verdict off.
  for (const i of fake.issues.slice(0, 2)) i.labelIds.push('l-pass');
  assert.deepEqual((await run(couchy())).lines, []);
  assert.deepEqual((await run(agent())).lines, []);
  assert.deepEqual((await run(couchy())).lines, []);
  assert.deepEqual(fake.issues.slice(0, 2).map((i) => i.labelIds), [['l-app', 'l-pass'], ['l-app', 'l-pass']]);
});

// A desk whose state comment is there, one item in progress with a verdict from before its PR #60 merged, and a
// client whose calls can be made to fail: what a run that stops part way leaves for the next.
function failing({ labels = ['l-app', 'l-pass'], stage = 's-doing', project = {}, more = [] as Untyped[] }: Untyped = {}): Untyped {
  const verdict = (id, name) => ({ id, name, parent: { id: 'g-v', name: 'qa-verdict' } });
  const now = Date.parse('2026-11-16T12:00:00Z');
  const fake = fakeLinear({
    states: [...STATES, QA_STATE, CODE_STATE],
    labels: [{ id: 'l-app', name: 'area/app' }, { id: 'l-desk', name: 'swarm/desk' }, verdict('l-pass', 'pass'), verdict('l-fail', 'fail')],
    issues: [item(1, { stateId: stage, labelIds: labels, ...project }), item(90, { title: 'Agent desk', labelIds: ['l-desk'], stateId: 's-backlog' }), ...more],
  });
  fake.comments.i90 = [{ id: 'state', body: 'Kept.\n\n<!-- agent-desk-state: ["human:COU-7"] -->\n<!-- swarm-recent: {"human:COU-7":"2026-11-16T11:50:00Z"} -->', createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z' }];
  const pull = { number: 60, title: 'PR 60', body: 'Closes COU-1', merged_at: '2026-11-16T10:00:00Z', merge_commit_sha: 'aaa6060', base: { ref: 'main' }, head: { ref: 'x' }, labels: [], html_url: 'https://github.com/getcouchy/couchy/pull/60' };
  const state = { fail: {} as Untyped, now, pulls: [pull], over: {} as Untyped };
  /** A client as a new run makes it, with the calls named in `state.fail` refused. */
  const gh = () => {
    const real = t({
      repo: 'getcouchy/couchy', openPulls: async () => [], closedPulls: async () => state.pulls, requiredChecks: async () => [],
      pull: async (n) => state.pulls.find((p) => p.number === n), compare: async () => ({ ahead_by: 1, behind_by: 0 }),
      commit: async (ref) => ({ sha: ref, parents: [{ sha: `before-${ref}` }] }),
      contains: async (at, sha) => at.startsWith('bbb') && sha === 'aaa6060', branchHead: async () => { throw new Error('GET /git/ref: 502'); },
    }, client(fake)) as Untyped;
    Object.assign(real, state.over);
    return new Proxy(real, { get: (o, k) => (state.fail[k] ? async (...args) => (state.fail[k](...args) ? Promise.reject(new Error(`${String(k)} refused`)) : o[k](...args)) : o[k]) });
  };
  const limits = { claim: 90, ready: 4, review: 4, uiReview: 12, fix: 2, hold: 24, heartbeat: 8 };
  const opts = { now, limits, keepMerge: false, functions: [{ name: 'ui-review', holds: ['qa'] }] as Untyped };
  return {
    fake, state,
    stored: () => fake.comments.i90[0].body,
    labels: () => fake.issues[0].labelIds,
    stage: () => fake.issues[0].stateId,
    /** A ui-review's verdict, as `done --as=ui-review` leaves it: the comment, then the label. */
    walk: (name, at) => {
      (fake.comments.i1 ??= []).push({ id: `v${fake.comments.i1?.length ?? 0}`, body: `Walked.\n\n<!-- agent: ui-1 ui-review: ${name} at ${at} -->`, createdAt: `2026-11-16T11:0${fake.comments.i1.length}:00Z`, updatedAt: 'x' });
      fake.issues[0].labelIds = ['l-app', `l-${name}`];
    },
    /** One whole run, the desk's write included. */
    run: async () => (await sweepAndSave(gh(), { ...opts, log: () => {}, logError: () => {} })).result,
    /** A run that is killed before it writes the desk. */
    killed: () => sweep(gh(), opts),
  };
}
const CODE_STATE = { id: 's-code', name: 'Code Complete', type: 'started', position: 3.2 };

test('a run killed after following the merges has recorded them, so the next does not take a new verdict off', async () => {
  const d = failing();
  await d.killed();
  assert.deepEqual([d.labels(), d.stage()], [['l-app'], 's-qa'], 'the merge was followed');
  assert.ok(readLinked(d.stored(), 'getcouchy/couchy').includes('COU-1>60'), 'and recorded, though the desk was never rewritten');
  assert.deepEqual(readWaiting(d.stored()), { 'COU-1': { pull: 60, sha: 'aaa6060', at: '2026-11-16T10:00:00Z' } }, 'with what the verified commit needs');
  assert.match(d.stored(), /^Kept\.\n\n<!-- agent-desk-state: \["human:COU-7"\] -->\n<!-- swarm-recent: /, 'the other markers are as they were');

  d.fake.issues[0].labelIds.push('l-pass'); // by hand, with no marker: only the record keeps it
  await d.killed();
  await d.killed();
  assert.deepEqual(d.labels(), ['l-app', 'l-pass']);
});

test('the sweep puts back a lost verdict before it says what waits for a walk, but not in a run that couldn\'t follow the merges', async () => {
  const d = failing();
  await d.run(); // #60 is followed, and the item waits for its walk
  d.walk('pass', 'bbb1234');
  d.fake.issues[0].labelIds = ['l-app'];
  const closedPulls = async () => (new Error().stack!.includes('followPulls') ? Promise.reject(new Error('GET /pulls: 502')) : d.state.pulls);
  d.state.over = { closedPulls };
  await assert.rejects(d.run(), /following pull requests/);
  assert.deepEqual([d.labels(), Object.keys(readWaiting(d.stored()))], [['l-app'], ['COU-1']]);
  d.state.over = {};
  const { followed, verified } = await d.run();
  assert.deepEqual(followed, ['COU-1: `qa-verdict/pass` put back: its ui-review walked bbb1234, which has its last merge (#60).']);
  assert.deepEqual([d.labels(), readWaiting(d.stored()), verified.heldBy], [['l-app', 'l-pass'], {}, []], 'and it holds nothing');
  assert.deepEqual((await d.run()).followed, [], 'once');
});

test('a project\'s second ship that a run did not follow is followed by the next, which takes the first walk\'s verdict off', async () => {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const pr = (number, merged_at, sha, head, base, body = '') => ({ number, title: `PR ${number}`, body, labels: [], merged_at, merge_commit_sha: sha, html_url: `https://github.com/getcouchy/couchy/pull/${number}`, head: { ref: head }, base: { ref: base } });
  const first = pr(80, '2026-11-15T09:00:00Z', 'aaa6060', branch, 'main'); // in what was walked
  const fix = pr(90, '2026-11-16T11:00:00Z', 'm90', 'issue/COU-1/fix', branch, 'Closes COU-1');
  const second = pr(95, '2026-11-16T11:55:00Z', 'm95', branch, 'main');
  for (const how of ['following fails', 'following fails, the fix not linked', 'it merged after the closed PRs were read']) {
    const d = failing({ stage: 's-code', project: { projectId: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' } });
    d.walk('pass', 'bbb1234');
    const unlinked = how.endsWith('not linked');
    d.fake.comments.i90[0].body += `\n<!-- swarm-linked getcouchy/couchy: ${JSON.stringify(['COU-1<80', 'COU-1>80', ...(unlinked ? [] : ['COU-1<90', 'COU-1>90'])])} -->`;
    d.state.pulls = [second, fix, first];
    const seed = t({ repo: 'getcouchy/couchy' }, client(d.fake)) as Untyped;
    for (const p of unlinked ? [first] : [first, fix]) await seed.addLink('COU-1', p.html_url, p.title);
    let missed = true;
    d.state.over = {
      branches: async () => [], // the project's was deleted as its PR merged
      branchHead: async (b = 'main') => (b === 'main' ? 'main-sha' : Promise.reject(Object.assign(new Error('not found'), { status: 404 }))),
      closedPulls: async () => {
        // Only followPulls' own read, not the others of the run.
        if (!missed || !new Error().stack!.includes('followPulls')) return d.state.pulls;
        if (how.startsWith('following')) throw new Error('GET /pulls: 502');
        return [fix, first];
      },
    };
    if (how.startsWith('following')) await assert.rejects(d.run(), /following pull requests: GET \/pulls: 502/, how);
    else await d.run();
    assert.deepEqual([d.stage(), d.labels()], ['s-code', ['l-app', 'l-pass']], `${how}: left for the run that follows #95`);
    if (how.startsWith('following')) assert.doesNotMatch(d.stored(), /projects:unplaced/, `${how}: and not reported lost`);
    missed = false;
    await d.run();
    assert.deepEqual([d.stage(), d.labels()], ['s-qa', ['l-app']], `${how}: to be walked again`);
    assert.equal(readWaiting(d.stored())['COU-1']?.pull, 95, `${how}: and it holds the verified commit`);
  }
});

test('a step that fails after the merges are followed is on the desk and fails the run, and the desk is saved', async () => {
  // Work in a project: keepProjects asks GitHub for its branch, and that fails. So does the tracker for the verified commit.
  const d = failing({ more: [item(5, { projectId: 'p1', projectSlug: 'abc', projectName: 'Graph functions', projectIdentifier: 'P-COU-7' })] });
  d.fake.comments.i90[0].body += '\n<!-- swarm-waiting: {"COU-5":{"pull":50,"sha":"m50","at":"2026-11-15T10:00:00Z"}} -->\n<!-- swarm-verified: {"commit":"old","behind":1,"head":"h","asOf":"x","heldBy":[],"more":0,"counts":{},"unplaced":[]} -->';
  d.state.fail.labelledItems = (name) => name === 'qa-verdict/fail';
  await assert.rejects(d.run(), /The sweep failed: project branches: GET \/git\/ref: 502; the verified commit: labelledItems refused/);
  const desk = d.fake.issues.find((i) => i.id === 'i90').description;
  assert.match(desk, /### Steps of the sweep that failed\n\n- project branches: GET \/git\/ref: 502\n- the verified commit: labelledItems refused/);
  assert.match(desk, /As of 2026-11-16 12:00 UTC/);
  assert.ok(readLinked(d.stored(), 'getcouchy/couchy').includes('COU-1>60'));
  assert.deepEqual(Object.keys(readWaiting(d.stored())), ['COU-5', 'COU-1'], 'the records it could not work out again are kept, with this run\'s merge');
  assert.equal(readVerified(d.stored())?.commit, 'old');
  d.fake.issues[0].labelIds.push('l-pass');
  await assert.rejects(d.run(), /The sweep failed/);
  assert.deepEqual(d.labels(), ['l-app', 'l-pass']);
});

test('the sweep that could not make swarm/validation: the desk is saved and the run fails; with the label made in its team, it passes', async () => {
  const was = config.projects.validation.status;
  config.projects.validation.status = 'Validation';
  try {
    const d = failing();
    const project = { id: 'p9', slug: 'def', identifier: 'P-COU-9', name: 'Shared albums', url: 'https://linear.app/couchy/project/shared-albums-def', status: 'In Progress', checklist: null };
    d.state.over = { projects: async () => [project], shipped: async () => [{ key: 'COU-40', title: 'Share one' }] };
    // The workspace as it was on 2026-12-22: `swarm` is the team's group and has no `validation`.
    d.fake.labels.push({ id: 'g-swarm', name: 'swarm', isGroup: true, team: { id: 't1' } });
    d.state.fail.createIssue = () => true;
    await assert.rejects(d.run(), /The sweep failed: project validation: createIssue refused/);
    assert.ok(readLinked(d.stored(), 'getcouchy/couchy').includes('COU-1>60'));
    d.walk('pass', 'ccc1234'); // on a commit GitHub can't place: only the record keeps it
    await assert.rejects(d.run(), /project validation/);
    assert.deepEqual(d.labels(), ['l-app', 'l-pass']);

    d.state.fail = {};
    const { followed } = await d.run();
    assert.match(followed.join('\n'), /asked for its acceptance checklist/);
    assert.deepEqual(d.fake.labels.at(-1).team, { id: 't1' });
    assert.doesNotMatch(d.fake.issues.find((i) => i.id === 'i90').description, /Steps of the sweep that failed/);
  } finally {
    config.projects.validation.status = was;
  }
});

test('a label is made where its group is: a team\'s group takes that team\'s labels, the workspace\'s its own', async () => {
  const fake = fakeLinear({
    issues: [item(1)],
    labels: [{ id: 'g-swarm', name: 'swarm', isGroup: true, team: { id: 't1' } }, { id: 'g-repo', name: 'repo', isGroup: true, team: { id: 't1' } }, { id: 'g-agent', name: 'swarm-agent', isGroup: true },
      { id: 'g-area', name: 'area', isGroup: true, team: { id: 't2' } }],
  });
  const docs = t({ repo: 'getcouchy/docs' }, client(fake, { repo: 'getcouchy/docs', defaultRepo: 'getcouchy/couchy' }));
  await docs.addLabel('COU-1', 'swarm/agent/codex');
  await docs.addLabel('COU-1', 'swarm/qa');
  await docs.addLabel('COU-1', 'area/app');
  const made = await docs.createIssue('Write the list', 'Body.', ['swarm/validation']);
  assert.deepEqual(labelNamesOf(made), ['swarm/validation', 'repo/docs']);
  assert.deepEqual(fake.labels.slice(4).map((l) => [l.name, l.parentId ?? null, l.team?.id ?? null]), [
    ['codex', 'g-agent', null], ['qa', 'g-swarm', 't1'],
    ['area/app', null, null], // the group is another team's, which this team can't use: a label in no group
    ['validation', 'g-swarm', 't1'], ['docs', 'g-repo', 't1'],
  ]);
});

test('while the desk refuses every write, a verdict given on a commit that has the merge stays; one from before it goes', async () => {
  const d = failing();
  d.state.fail.editComment = () => true;
  await assert.rejects(d.run(), /the desk's state \(\d+ characters\) could not be written: editComment refused/);
  assert.deepEqual([d.labels(), d.stage()], [['l-app'], 's-qa']);
  assert.deepEqual(readLinked(d.stored(), 'getcouchy/couchy'), [], 'nothing could be recorded');

  d.walk('pass', 'bbb1234');
  for (let i = 0; i < 3; i++) await assert.rejects(d.run(), /could not be written/);
  assert.deepEqual(d.labels(), ['l-app', 'l-pass'], 'the walk had the merge in it');

  // A failed walk sent it back: the same merge doesn't move it to Review again.
  d.walk('fail', 'bbb1235');
  d.fake.issues[0].stateId = 's-todo';
  await assert.rejects(d.run(), /could not be written/);
  assert.deepEqual([d.labels(), d.stage()], [['l-app', 'l-fail'], 's-todo']);

  // A verdict on a commit without the merge describes older code.
  d.walk('pass', 'ccc1234');
  d.fake.issues[0].stateId = 's-qa';
  await assert.rejects(d.run(), /could not be written/);
  assert.deepEqual(d.labels(), ['l-app']);

  // The desk takes writes again: recorded once, and nothing is taken off after.
  d.walk('pass', 'bbb1236');
  d.state.fail = {};
  await d.run();
  assert.ok(readLinked(d.stored(), 'getcouchy/couchy').includes('COU-1>60'));
  assert.deepEqual(d.labels(), ['l-app', 'l-pass']);
});

test('a verdict that could not be taken off is taken off by the next run, not skipped', async () => {
  for (const stage of ['s-doing', 's-qa']) {
    const d = failing({ stage });
    d.state.fail.removeLabel = (_ref, name) => name === 'qa-verdict/pass';
    await assert.rejects(d.run(), /removeLabel refused/);
    assert.deepEqual(d.labels(), ['l-app', 'l-pass']);
    assert.ok(!readLinked(d.stored(), 'getcouchy/couchy').includes('COU-1>60'), 'a merge is recorded only once it is wholly followed');
    d.state.fail = {};
    const { followed } = await d.run();
    assert.deepEqual([d.labels(), d.stage()], [['l-app'], 's-qa']);
    assert.equal(followed.filter((l) => /taken off/.test(l)).length, 1);
  }
  // The same where the project's own PR moves the item on, out of Code Complete, where a retry looks.
  const d = failing({ stage: 's-code', project: { projectId: 'p1', projectSlug: 'abc', projectName: 'Graph functions', projectIdentifier: 'P-COU-7' } });
  d.state.pulls = [{ ...d.state.pulls[0], number: 80, body: '', head: { ref: 'project/P-COU-7/graph-functions-abc' } }];
  d.state.fail.removeLabel = (_ref, name) => name === 'qa-verdict/pass';
  await assert.rejects(d.run(), /removeLabel refused/);
  assert.equal(d.stage(), 's-code');
  d.state.fail = {};
  await d.run();
  assert.deepEqual([d.labels(), d.stage()], [['l-app'], 's-qa']);
});

test('a merge followed before a later one fails is recorded', async () => {
  const d = failing({ more: [item(2, { stateId: 's-doing', labelIds: ['l-app'] })] });
  d.state.pulls.push({ ...d.state.pulls[0], number: 61, body: 'Closes COU-2' });
  d.state.fail.setStage = (ref) => ref === 'COU-2';
  await assert.rejects(d.run(), /setStage refused/);
  const pairs = readLinked(d.stored(), 'getcouchy/couchy');
  assert.deepEqual([pairs.includes('COU-1>60'), pairs.includes('COU-2>61')], [true, false]);
});

test('a refused description costs neither the state nor the comment, and the run still fails', async () => {
  const d = failing();
  d.fake.issues.push(item(3, { stateId: 's-human' }));
  d.state.fail.editIssue = (ref) => ref === 'COU-90';
  await assert.rejects(d.run(), /the desk's description \(\d+ characters\) could not be written: editIssue refused/);
  assert.match(d.stored(), /agent-desk-state: \[[^\]]*"human:COU-3"/);
  const said = () => d.fake.comments.i90.filter((c) => /^Newly overdue/.test(c.body)).length;
  assert.equal(said(), 1);
  await assert.rejects(d.run(), /description/);
  assert.equal(said(), 1, 'announced once');

  // With the state refused, nothing is announced: it would be again on every run.
  const e = failing();
  e.fake.issues.push(item(3, { stateId: 's-human' }));
  e.state.fail.editComment = () => true;
  await assert.rejects(e.run(), /state/);
  assert.equal(e.fake.comments.i90.length, 1);
});

test('swarm-linked: a repository with no list of its own reads the unkeyed one from before, which stays for the others', async () => {
  const legacy = '<!-- swarm-linked: ["COU-1>60","COU-2>34"] -->';
  assert.deepEqual(readLinked(legacy, 'getcouchy/couchy'), ['COU-1>60', 'COU-2>34']);
  assert.deepEqual(readLinked(legacy), ['COU-1>60', 'COU-2>34']);
  const own = `${legacy}\n<!-- swarm-linked getcouchy/couchy: ["COU-1>60"] -->`;
  assert.deepEqual(readLinked(own, 'getcouchy/couchy'), ['COU-1>60'], 'once it has its own, the unkeyed one is not read');
  assert.deepEqual(readLinked(own, 'getcouchy/couchy-agent'), ['COU-1>60', 'COU-2>34']);
  assert.deepEqual(readLinked('<!-- swarm-linked getcouchy/couchy.x: ["COU-9>1"] -->', 'getcouchy/couchy'), [], 'a repository\'s name is matched whole');

  // Writing its own list, a sweep copies the others through as they are, and the unkeyed one for a repository yet to run.
  const agentMarker = '<!-- swarm-linked getcouchy/couchy-agent: ["COU-2>34"] -->';
  const was = `${legacy}\n<!-- swarm-linked getcouchy/couchy: ["COU-1>59"] -->\n${agentMarker}`;
  const others = otherLinked(was, 'getcouchy/couchy');
  assert.deepEqual(others, [legacy, agentMarker]);
  const body = deskBody([], Date.parse('2026-11-16T12:00:00Z'), undefined, { linked: ['COU-1>60'], repo: 'getcouchy/couchy', otherLinked: others });
  assert.deepEqual(readLinked(body, 'getcouchy/couchy'), ['COU-1>60']);
  assert.deepEqual(readLinked(body, 'getcouchy/couchy-agent'), ['COU-2>34']);
  assert.ok(body.includes(legacy));
  assert.deepEqual(otherLinked(was, undefined), [], 'a sweep that doesn\'t know its repository writes the unkeyed list, as before');
});

test('Review state: a technical design there has not merged, so it still blocks; no tick takes it', async () => {
  const fake = fakeLinear({
    states: [...STATES, QA_STATE],
    labels: [{ id: 'l-td', name: 'tech-design', parent: { name: 'swarm' } }],
    issues: [item(1, { stateId: 's-qa', labelIds: ['l-td'] }), item(2, { description: 'Blocked by COU-1.' }), item(3)],
    relations: [{ from: 'i1', to: 'i3', type: 'blocks' }],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const [design, named, related] = await items.openIssues();
  assert.deepEqual([design.number, design.stage], ['COU-1', 'qa']);
  assert.deepEqual([await items.blockers(named), await items.blockers(related)], [['COU-1'], ['COU-1']]);
  assert.deepEqual((await items.inQA()).map((i) => i.number), ['COU-1'], 'the desk lists it for the owner');
  assert.match(whyNotClaimable(design, {}), /not ready: in qa/);
});

test('desk: the markers live in one comment the sweep edits, so the next run remembers what it said', async () => {
  const fake = fakeLinear({ issues: [] });
  const overdue = [{ section: 'Needs you', key: 'human:COU-7', line: 'COU-7 Item 7' }];
  await writeDesk(t({ repo: 'getcouchy/couchy' }, client(fake)), { desk: null, overdue, fixed: [], linked: ['COU-1<57'], now: Date.parse('2026-11-16T12:00:00Z') });
  const [desk] = fake.issues;
  assert.equal(desk.stateId, 's-backlog');
  assert.doesNotMatch(desk.description, /<!--/, 'the description is for people; the markers go in a comment');
  const posted = () => fake.comments[desk.id].map((c) => c.body);
  assert.equal(posted().length, 2, 'the state, then what is newly overdue');
  assert.match(posted()[0], /<!-- agent-desk-state: \["human:COU-7"\] -->/);
  assert.match(posted()[0], /<!-- swarm-linked getcouchy\/couchy: \["COU-1<57"\] -->/);

  const provider = client(fake);
  const again = t({ repo: 'getcouchy/couchy' }, provider);
  const key = `COU-${desk.number}`;
  const stateComment = (await again.comments(key)).find((c) => /agent-desk-state/.test(c.body));
  await writeDesk(again, { desk: await again.issue(key), stateComment, overdue, fixed: [], now: Date.parse('2026-11-16T12:10:00Z') });
  assert.equal(posted().length, 2, 'edited in place; no second "newly overdue"');
  assert.deepEqual(readLinked(posted()[0]), []);
});

test('desk: the sweep of a repository other than the team\'s first makes the desk in that repository, where its next run finds it', async () => {
  const fake = fakeLinear({ issues: [] });
  const agent = () => t({ repo: 'getcouchy/couchy-agent' }, client(fake, { repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' }));
  await writeDesk(agent(), { desk: null, overdue: [], fixed: [], now: Date.parse('2026-11-16T12:00:00Z') });
  const next = agent();
  assert.equal((await findDesk(next, await next.openIssues()))?.title, 'Agent desk');
  const couchy = t({ repo: 'getcouchy/couchy' }, client(fake));
  assert.equal(await findDesk(couchy, await couchy.openIssues()), null, 'not getcouchy/couchy\'s desk');
});

test('a work item made for a repository other than the team\'s first carries that repository\'s label', async () => {
  const fake = fakeLinear({ issues: [], labels: [{ id: 'l-runner', name: 'repo/agent-runner' }] });
  const agent = t({ repo: 'getcouchy/couchy-agent' }, client(fake, { repo: 'getcouchy/couchy-agent', defaultRepo: 'getcouchy/couchy' }));
  const made = await agent.createIssue('Agent work', 'Body.', ['swarm/focus']);
  assert.deepEqual([made.repo, labelNamesOf(made)], ['getcouchy/couchy-agent', ['swarm/focus', 'repo/couchy-agent']]);
  const named = await agent.createIssue('Runner work', 'Body.', ['repo/agent-runner']);
  assert.deepEqual([named.repo, labelNamesOf(named)], ['getcouchy/agent-runner', ['repo/agent-runner']], 'a repository named by the caller stands');
  const couchy = await t({ repo: 'getcouchy/couchy' }, client(fake)).createIssue('Couchy work', 'Body.');
  assert.deepEqual([couchy.repo, labelNamesOf(couchy)], ['getcouchy/couchy', []], 'the team\'s first repository needs no label');
});

test('events: label history reads as GitHub\'s issue events', async () => {
  const fake = (app) => fakeLinear({
    app,
    issues: [item(1)],
    history: { i1: [
      { createdAt: '2026-11-17T01:00:00Z', actor: { id: 'eric' }, addedLabels: [{ name: 'swarm/agent/codex' }], removedLabels: [] },
      { createdAt: '2026-11-17T00:00:00Z', addedLabels: [], removedLabels: [{ name: 'swarm/hold' }] },
      { createdAt: '2026-11-17T02:00:00Z', addedLabels: null, removedLabels: null },
    ] },
  });
  // `mine` where the swarm's app made the change. With a person's own key, theirs and the swarm's are one account.
  for (const app of [true, false]) {
    assert.deepEqual(await t({ repo: 'getcouchy/couchy' }, client(fake(app))).events('COU-1'), [
      { event: 'unlabeled', label: { name: 'swarm/hold' }, created_at: '2026-11-17T00:00:00Z', mine: app },
      { event: 'labeled', label: { name: 'swarm/agent/codex' }, created_at: '2026-11-17T01:00:00Z', mine: false },
    ]);
  }
});

test('comments: each says whether the swarm\'s own account wrote it', async () => {
  const fake = fakeLinear({ issues: [item(1)] });
  const at = (n) => ({ createdAt: `2026-11-17T0${n}:00:00Z`, updatedAt: 'x' });
  fake.comments.i1 = [{ id: 'a', body: 'Ours.', ...at(1) }, { id: 'b', body: 'Theirs.', user: { id: 'eric' }, ...at(2) }, { id: 'c', body: 'An integration\'s.', user: null, ...at(3) }];
  const items = t({ repo: 'getcouchy/couchy' }, client(fake)) as Untyped;
  assert.deepEqual((await items.comments('COU-1')).map((c) => c.mine), [true, false, false]);
});

test('events: a work item carries its title from what the tracker read, a PR its own; the line asks Linear nothing', async () => {
  const fake = fakeLinear({ issues: [item(12, { sprint: true }), item(13, { labelIds: ['l-agent'] })], labels: [{ id: 'l-agent', name: 'swarm/agent/codex' }] });
  const pulls = [{ number: 57, title: 'Fix login', labels: [{ name: 'swarm/pr' }, { name: 'swarm/agent/codex' }] }];
  const gh = {
    repo: 'getcouchy/couchy',
    closedPulls: async () => [],
    rateLimitRemaining: () => 10,
    openPulls: async () => pulls,
    requiredChecks: async () => [],
    issue: async (n) => ({ ...pulls.find((p) => p.number === n), pull_request: {} }),
    removeLabel: async () => {},
  };
  const line = async (cmd, args) => {
    const { event } = await run(cmd, args, { clients: [t(gh, client(fake))], me: 'codex', ceiling: 45, entry: 'agent.ts' });
    const before = fake.calls.length;
    const { v, at, rateLimitRemaining, ...rest } = await event();
    assert.equal(fake.calls.length, before, `${cmd}: no Linear call for its line`);
    return rest;
  };
  const twelve = { repo: 'getcouchy/couchy', number: 12, type: 'issue', key: 'COU-12', title: 'Item 12' };
  const thirteen = { repo: 'getcouchy/couchy', number: 13, type: 'issue', key: 'COU-13', title: 'Item 13' };
  const pr = { repo: 'getcouchy/couchy', number: 57, type: 'pull', title: 'Fix login' };
  assert.deepEqual(await line('claim', ['COU-12']), { cmd: 'claim', role: 'general', ...twelve, claimed: [twelve] });
  assert.deepEqual(await line('release', ['COU-12']), { cmd: 'release', role: 'general', ...twelve, released: [twelve] });
  assert.deepEqual(await line('finish', []), { cmd: 'finish', role: 'general', released: [thirteen, pr] });
  pulls.length = 0;
  fake.issues.splice(1);
  fake.issues[0].labelIds = [];
  fake.issues[0].stateId = 's-todo';
  // What it chose from is read through the snapshot the choice read: still no Linear call.
  const { queue, rank, ready, ...next } = await line('next', []);
  assert.deepEqual(next, { cmd: 'next', role: 'general', job: 'implement', function: 'start', ...twelve, claimed: [twelve] });
  assert.deepEqual([queue.size, queue.items[0].key, rank], [1, 'COU-12', 1]);
  assert.deepEqual(ready, { fix: 0, resolve: 0, 'auto-merge': 0, review: 0, resume: 0, start: 0 });
});

test('descriptions are Markdown as Linear stores them: blockers read straight from them', () => {
  assert.deepEqual(bodyBlockers('### Scope\n\nBlocked by COU-3 & #5.').map((b) => b.key ?? b.number), ['COU-3', 5]);
});

test('task breakdown: child items are made in Backlog under their parent; relations; files upload, then attach', async () => {
  const fake = fakeLinear({ issues: [item(1, { labelIds: ['lg'] }), item(2)], labels: [{ id: 'lg', name: 'groom', parent: { id: 'g-swarm', name: 'swarm' } }] });
  const puts = [];
  const fetchImpl = async (url, opts: Untyped = {}) => {
    if (url === 'https://storage.example/put') {
      puts.push([opts.method, opts.headers['Content-Type'], opts.headers['x-goog-meta'], opts.body.length]);
      return { ok: true, status: 200, text: async () => '' };
    }
    return fake.fetchImpl(url, opts);
  };
  const items = t({ repo: 'getcouchy/couchy' }, client(fake, { fetchImpl }));
  assert.equal(await claim(items, 'COU-1', 'claude-task-breakdown-1'), true);
  assert.equal(fake.issues[0].stateId, 's-todo', 'breaking down is not building');

  const child = await items.createIssue('Slice one', '### Scope\n\n- this', ['swarm/focus'], { parent: 'COUCHYUX-1', priority: 'high' });
  const made = fake.issues.at(-1);
  assert.deepEqual([made.stateId, made.parentId, made.priority, made.description], ['s-backlog', 'i1', 2, '### Scope\n\n- this']);
  await items.relate(child.key, 'blocked_by', ['COU-2']);
  assert.deepEqual(fake.relations.at(-1), { from: 'i2', to: made.id, type: 'blocks' });
  assert.deepEqual(await items.blockers(await items.issue(child.key)), ['COU-2']);

  assert.deepEqual(await items.attach('COU-1', { name: 'board.png', type: 'image/png', bytes: Buffer.from('png') }), { id: fake.attachments.i1[0].id, name: 'board.png' });
  assert.deepEqual(puts, [['PUT', 'image/png', '1', 3]], 'the signed PUT carries the headers Linear handed out');
  assert.deepEqual((await items.attachments('COU-1')).map((a) => [a.name, a.type, a.size]), [['board.png', 'image/png', 3]]);
  await items.addLink('COU-1', 'https://github.com/x/1', 'PR #1');
  assert.equal((await items.attachments('COU-1')).length, 1, 'links are not uploads');
});

test('task breakdown: a slice goes in the project and the cycle of the item it came from, with no parent', async () => {
  const fake = fakeLinear({
    issues: [item(1, { projectId: 'p1', sprint: true, labelIds: ['lw', 'la'] }), item(2, { cycleId: 'cy0' })],
    labels: [{ id: 'lw', name: 'web', parent: { id: 'g-platform', name: 'platform' } }, { id: 'la', name: 'app', parent: { id: 'g-area', name: 'area' }, retiredAt: '2026-11-20T00:00:00Z' }],
  });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const from = await items.issue('COU-1');
  assert.deepEqual([from.project, from.cycle, from.sprint], ['p1', 'cy1', true]);
  assert.deepEqual(from.labels, [{ name: 'platform/web' }, { name: 'area/app', retired: true }], 'a retired label is still read, and known as retired');
  const past = await items.issue('COU-2');
  assert.deepEqual([past.project, past.cycle, past.sprint], [null, 'cy0', false]);

  const slice = await items.createIssue('Slice one', 'Body.', [], { priority: 'high', project: from.project, cycle: from.cycle });
  const made = fake.issues.at(-1);
  assert.deepEqual([made.projectId, made.cycleId, made.parentId, made.stateId], ['p1', 'cy1', null, 's-backlog']);
  assert.deepEqual([slice.project, slice.parent], ['p1', null]);

  await items.createIssue('Polish one', 'Body.', [], { project: past.project, sprint: true, stage: 'unstarted' });
  const followUp = fake.issues.at(-1);
  assert.deepEqual([followUp.cycleId, followUp.stateId], ['cy1', 's-todo'], 'a ui-review\'s follow-up goes to Todo in the current cycle');
});

test('dry run: reads happen, writes are logged and not made', async () => {
  const fake = fakeLinear({ issues: [item(1)] });
  const logged = [];
  const items = t({ repo: 'getcouchy/couchy' }, client(fake, { dryRun: true, log: (l) => logged.push(l) }));
  await items.comment('COU-1', 'hi');
  await items.setStage('COU-1', 'started');
  assert.deepEqual(fake.calls.filter((c) => c.startsWith('mutation')), []);
  assert.equal(logged.length, 2);
  assert.equal(fake.issues[0].stateId, 's-todo');
});

test('an item back from QA: the job says what shipped it and what the owner wrote since, so the agent fixes only that', async () => {
  const fake = fakeLinear({ issues: [item(5, { sprint: true }), item(6, { sprint: true }), item(7, { sprint: true })] });
  const p = client(fake);
  // The sweep linked the PRs it followed; COU-5's closing PR merged, COU-6's PR was only part of it.
  await p.addLink('COU-5', 'https://github.com/getcouchy/couchy/pull/60', 'PR #60: Couch rail');
  await p.addLink('COU-5', 'https://github.com/getcouchy/other/pull/61', 'elsewhere');
  await p.addLink('COU-6', 'https://github.com/getcouchy/couchy/pull/62', 'PR #62: part');
  fake.comments.i5 = [
    { id: 'c1', body: 'Before the merge.', createdAt: '2026-11-17T00:00:00Z', updatedAt: 'x' },
    { id: 'c2', body: 'QA failed: criterion 3, the count shifts the tab width.', createdAt: '2026-11-18T10:00:00Z', updatedAt: 'x' },
    { id: 'c3', body: 'Released by claude-1\n\n<!-- agent: claude-1 -->', createdAt: '2026-11-18T11:00:00Z', updatedAt: 'x' },
  ];
  const pulls = {
    60: { number: 60, merged_at: '2026-11-17T12:00:00Z', body: 'Closes COUCHYUX-1', html_url: 'https://github.com/getcouchy/couchy/pull/60' },
    62: { number: 62, merged_at: '2026-11-17T12:00:00Z', body: 'Part of COU-6', html_url: 'https://github.com/getcouchy/couchy/pull/62' },
  };
  const asked = [];
  const gh = {
    repo: 'getcouchy/couchy', openPulls: async () => [], requiredChecks: async () => [],
    pull: async (n) => { asked.push(n); return pulls[n]; },
  };
  // COUCHYUX-1 is COU-1 in MAP; give COU-5 that name too, as moved.json would.
  const map = { ...MAP, 'COUCHYUX-1': 'COU-5' };
  const t5 = tracker(gh as Untyped, client(fake, { map }), { map });
  const job = await next(t5, { me: 'codex', doClaim: false });
  assert.equal(job.issue, 'COU-5');
  assert.deepEqual(job.returned.pulls, [{ pull: 60, url: 'https://github.com/getcouchy/couchy/pull/60', merged_at: '2026-11-17T12:00:00Z' }]);
  assert.deepEqual(job.returned.feedback.map((f) => f.text), ['QA failed: criterion 3, the count shifts the tab width.'], 'only people\'s comments since the merge');
  assert.match(job.returned.how, /Fix only that.*Closes COU-5/);
  assert.deepEqual(asked, [60], 'a PR in another repository is not asked about');

  // With no word on what failed, the agent asks rather than guesses.
  fake.comments.i5 = fake.comments.i5.filter((c) => c.id !== 'c2');
  const again = await next(tracker(gh as Untyped, client(fake, { map }), { map }), { me: 'codex', doClaim: false });
  assert.match(again.returned.how, /needs-human COU-5/);

  // A PR that is only part of an item, or none at all: an ordinary job.
  fake.issues.splice(0, 1);
  const six = await next(tracker(gh as Untyped, client(fake, { map }), { map }), { me: 'codex', doClaim: false });
  assert.equal(six.issue, 'COU-6');
  assert.equal(six.returned, undefined);
});

test('links: what is linked to an item, its uploads aside', async () => {
  const fake = fakeLinear({ issues: [item(1)] });
  const p = client(fake);
  await p.addLink('COU-1', 'https://github.com/getcouchy/couchy/pull/60', 'PR #60: x');
  fake.attachments.i1.push({ id: 'up', url: 'https://uploads.linear.app/w/board.png', title: 'board.png', metadata: {} });
  assert.deepEqual(await p.links('COU-1'), [{ url: 'https://github.com/getcouchy/couchy/pull/60', title: 'PR #60: x' }]);
});

// Linear's label groups as the couchy workspace has them: locks in
// `swarm-agent` and repositories in `repo` take one label each; `swarm` takes several.
const GROUPED = [
  { id: 'g-agent', name: 'swarm-agent', isGroup: true, groupType: 'singleSelect' },
  { id: 'g-swarm', name: 'swarm', isGroup: true, groupType: 'multiSelect' },
  { id: 'g-repo', name: 'repo', isGroup: true, groupType: 'singleSelect' },
  { id: 'g-platform', name: 'platform', isGroup: true, groupType: 'singleSelect' },
  { id: 'l-claude-1', name: 'claude-1', parent: { id: 'g-agent', name: 'swarm-agent' } },
  { id: 'l-human', name: 'needs-human', parent: { id: 'g-swarm', name: 'swarm' } },
  { id: 'l-sim', name: 'needs-ios-sim', parent: { id: 'g-swarm', name: 'swarm' } },
  { id: 'l-blocked', name: 'blocked', parent: { id: 'g-swarm', name: 'swarm' } },
  { id: 'l-blocked-flat', name: 'swarm/blocked' },
  { id: 'l-runner', name: 'agent-runner', parent: { id: 'g-repo', name: 'repo' } },
  { id: 'l-ios', name: 'platform/ios', parent: { id: 'g-platform', name: 'platform' } },
  { id: 'l-desk-old', name: 'swarm/desk', retiredAt: '2026-11-20T00:00:00Z' },
];
const grouped = (more = {}) => fakeLinear({ labels: GROUPED.map((l) => ({ ...l })), ...more });

test('label groups: a child reads as the protocol names it, and goes back to its group', () => {
  const as = (name, group?) => protocolName({ name, parent: group ? { name: group } : null });
  assert.deepEqual([as('claude-1', 'swarm-agent'), as('needs-human', 'swarm'), as('needs-ios-sim', 'swarm'), as('blocked', 'swarm'),
    as('agent-runner', 'repo'), as('platform/ios', 'platform'), as('web', 'platform'), as('swarm/blocked')],
  ['swarm/agent/claude-1', 'swarm/needs-human', 'swarm/needs/ios-sim', 'swarm/blocked', 'repo/agent-runner', 'platform/ios', 'platform/web', 'swarm/blocked']);
  for (const name of ['swarm/agent/claude-1', 'swarm/needs-human', 'swarm/needs/ios-sim', 'swarm/qa', 'repo/ops']) {
    const { group, child } = linearPlace(name);
    assert.equal(as(child, group), name, `${name} round-trips`);
  }
  assert.equal(linearPlace('conflicts-with-main'), null);
});

test('label groups: items read grouped labels, the repo group routes them, new labels are made in their group', async () => {
  const fake = grouped({ issues: [item(1, { labelIds: ['l-runner', 'l-sim', 'l-human'] }), item(2, { labelIds: ['l-blocked', 'l-blocked-flat'] })] });
  const runner = linearClient({ auth: { get: async () => 'k' }, team: 'COU', repo: 'getcouchy/agent-runner', defaultRepo: 'getcouchy/couchy', map: MAP, fetchImpl: fake.fetchImpl, sleep: async () => {} });
  const [one] = (await t({ repo: 'getcouchy/agent-runner' }, runner).openIssues());
  assert.equal(one.number, 'COU-1', 'only the item the repo group gives this repository');
  assert.deepEqual(labelNamesOf(one), ['repo/agent-runner', 'swarm/needs/ios-sim', 'swarm/needs-human']);
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  await items.addLabel('COU-2', 'swarm/agent/claude-5');
  assert.deepEqual(fake.labels.at(-1), { id: 'l-swarm-agent/claude-5', name: 'claude-5', parentId: 'g-agent', color: '#5319e7', parent: { id: 'g-agent', name: 'swarm-agent' } });
  await items.addLabel('COU-2', 'swarm/desk');
  assert.equal(fake.labels.at(-1).parentId, 'g-swarm', 'a retired label is not reused: swarm/desk is made in the swarm group');
  await items.removeLabel('COU-2', 'swarm/blocked');
  assert.deepEqual(fake.issues[1].labelIds, ['l-swarm-agent/claude-5', 'l-swarm/desk'], 'grouped and ungrouped swarm/blocked both come off');
});

test('label groups: a second agent\'s lock is refused, and that agent has lost the claim', async () => {
  const fake = grouped({ issues: [item(1, { labelIds: ['l-claude-1'] }), item(2)] });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  await assert.rejects(items.addLabel('COU-1', 'swarm/agent/claude-2'), (e) => e instanceof LabelGroupTaken && /Only one label in swarm-agent/.test(e.message));
  // As if claude-1's label landed between claude-2's read and its write.
  const racing: Untyped = { ...items, issue: async (n) => (n === 'COU-1' ? { number: n, labels: [] } : items.issue(n)) };
  assert.equal(await claim(racing, 'COU-1', 'claude-2'), false);
  assert.equal(await claim(items, 'COU-2', 'claude-2'), true);
  assert.equal(fake.issues[1].stateId, 's-doing', 'In Progress, not Needs Human, though Needs Human comes first');
});

test('Needs Human: a work item waiting on a person; the sweep moves labelled ones there', async () => {
  const fake = grouped({ issues: [item(1, { labelIds: ['l-human'] }), item(2, { stateId: 's-human' }), item(3, { title: 'Agent desk', stateId: 's-backlog' })] });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const two = await items.issue('COU-2');
  assert.deepEqual([two.stage, two.state], ['needs-human', 'open']);
  assert.match(whyNotClaimable(two, {}), /Needs Human/);
  const issues = await items.openIssues();
  const lines = await moveHandedOff(items, issues);
  assert.deepEqual(lines, ['COU-1: `swarm/needs-human` is now the Needs Human state.']);
  assert.deepEqual([fake.issues[0].stateId, fake.issues[0].labelIds], ['s-human', []]);
  assert.equal(issues[0].stage, 'needs-human', 'updated in place for the rest of the run');
  const desk = await findDesk(items, issues);
  assert.equal(desk.number, 'COU-3', 'found by its title when the label is gone');
  assert.deepEqual(labelNamesOf(await items.issue('COU-3')), ['swarm/desk']);
});

test('Needs Human: without that state the label stays, and the sweep says why', async () => {
  const fake = grouped({ states: STATES.filter((s) => s.id !== 's-human'), issues: [item(1, { labelIds: ['l-human'] })] });
  const items = t({ repo: 'getcouchy/couchy' }, client(fake));
  const [line] = await moveHandedOff(items, await items.openIssues());
  assert.match(line, /^COU-1 and the rest keep `swarm\/needs-human`: Linear team COU has no needs-human state/);
  assert.deepEqual([fake.issues[0].stateId, fake.issues[0].labelIds], ['s-todo', ['l-human']]);
});

const SPLIT_LABELS = [{ id: 'l-app', name: 'area/app' }, { id: 'l-api', name: 'area/api' }, { id: 'l-qa', name: 'qa', parent: { id: 'g-swarm', name: 'swarm' } }, { id: 'l-lock', name: 'claude-1', parent: { id: 'g-agent', name: 'swarm-agent' } }];
const splitItem = (parent, ...parts) => fakeLinear({
  states: [...STATES, QA_STATE], labels: SPLIT_LABELS,
  issues: [item(1, { stateId: 's-doing', labelIds: ['l-app'], sprint: true, ...parent }), ...parts.map((p, i) => item(i + 2, { parentId: 'i1', labelIds: ['l-app'], sprint: true, ...p }))],
});
const mergedPull = (number, body) => ({ number, title: `PR ${number}`, body, merged_at: '2026-11-16T10:00:00Z', html_url: `https://github.com/getcouchy/couchy/pull/${number}` });
const follow = (fake, { closed = [], pulls = [], linked = [] }: Untyped = {}) => followPulls(t({ repo: 'getcouchy/couchy', closedPulls: async () => closed }, client(fake)), {
  pulls, stored: `<!-- swarm-linked: ${JSON.stringify(linked)} -->`, now: Date.parse('2026-11-16T12:00:00Z'),
});
const statesOf = (fake) => fake.issues.map((i) => i.stateId);

test('split: a merged part is Done, though its labels would send it to Review; swarm/qa on it still does', async () => {
  const fake = splitItem({}, { stateId: 's-doing' }, { stateId: 's-doing', labelIds: ['l-app', 'l-qa'] }, {});
  const { lines } = await follow(fake, { closed: [mergedPull(60, 'Closes COU-2 (part of COU-1)'), mergedPull(61, 'Closes COU-3 (part of COU-1)')] });
  assert.deepEqual(lines, ['COU-2 is Done: PR #60 merged.', 'COU-3 is in Review: PR #61 merged.']);
  assert.deepEqual(statesOf(fake), ['s-doing', 's-done', 's-qa', 's-todo'], 'a part is left, so the item stays');
});

test('split: sub-issues of an item that is not being built are the owner\'s grouping, and go to Review by their own labels', async () => {
  const fake = splitItem({ stateId: 's-backlog' }, { stateId: 's-doing' });
  await follow(fake, { closed: [mergedPull(60, 'Closes COU-2')] });
  assert.deepEqual(statesOf(fake), ['s-backlog', 's-qa']);
});

test('split: after its last part the item goes to Review or Done by its own labels, whoever closed the part', async () => {
  const ui = splitItem({}, { stateId: 's-done' }, { stateId: 's-doing' });
  const first = await follow(ui, { closed: [mergedPull(60, 'Closes COU-3 (part of COU-1)')] });
  assert.deepEqual(first.lines, ['COU-3 is Done: PR #60 merged.', 'COU-1 is in Review: its sub-issues are done.']);
  assert.deepEqual(statesOf(ui), ['s-qa', 's-done', 's-done']);
  // Linear's own GitHub integration closed both parts before this run; one was dropped.
  const api = splitItem({ labelIds: ['l-api'] }, { stateId: 's-done' }, { stateId: 's-cancel' });
  assert.deepEqual((await follow(api)).lines, ['COU-1 is Done: its sub-issues are done.']);
  assert.deepEqual(statesOf(api), ['s-done', 's-done', 's-cancel']);
});

test('split: an item the owner sends back stays, even In Progress again, until new parts are done', async () => {
  const fake = splitItem({}, { stateId: 's-done' });
  const { linked } = await follow(fake);
  assert.equal(fake.issues[0].stateId, 's-qa');
  for (const stateId of ['s-todo', 's-doing']) {
    fake.issues[0].stateId = stateId;
    assert.deepEqual((await follow(fake, { linked })).lines, []);
    assert.equal(fake.issues[0].stateId, stateId);
  }
  fake.issues.push(item(3, { parentId: 'i1', stateId: 's-done' }));
  assert.deepEqual((await follow(fake, { linked })).lines, ['COU-1 is in Review: its sub-issues are done.']);
});

test('split: the item waits while a part is open in any state, an agent holds it, a PR for it is open, or it is not In Progress', async () => {
  const open = { number: 70, title: 'More', body: 'Part of COU-1', html_url: 'https://github.com/x/70' };
  for (const [parent, parts, pulls] of [
    [{}, [{ stateId: 's-done' }, { stateId: 's-backlog' }], []],
    [{}, [{ stateId: 's-done' }, { stateId: 's-human' }], []],
    [{ labelIds: ['l-app', 'l-lock'] }, [{ stateId: 's-done' }], []],
    [{}, [{ stateId: 's-done' }], [open]],
    [{ stateId: 's-todo' }, [{ stateId: 's-done' }], []],
    [{}, [{ stateId: 's-cancel' }], []],
    [{}, [], []],
  ]) {
    const fake = splitItem(parent, ...(parts as Untyped[]));
    const before = fake.issues[0].stateId;
    assert.deepEqual((await follow(fake, { pulls })).lines, []);
    assert.equal(fake.issues[0].stateId, before);
  }
});

test('split: a part in another repository keeps the item open', async () => {
  const fake = splitItem({}, { stateId: 's-done' }, { labelIds: ['l-agent'] });
  fake.labels.push({ id: 'l-agent', name: 'couchy-agent', parent: { id: 'g-repo', name: 'repo' } });
  assert.deepEqual((await follow(fake)).lines, []);
});

const tickOn = (fake, gh = {}) => t({ repo: 'getcouchy/couchy', openPulls: async () => [], requiredChecks: async () => [], pull: async () => null, ...gh }, client(fake));

test('split: the job for a part names the item it is part of; the item itself is not offered', async () => {
  const fake = splitItem({}, { stateId: 's-done' }, {});
  const job = await next(tickOn(fake), { me: 'codex', doClaim: false });
  assert.equal(job.issue, 'COU-3');
  assert.deepEqual([job.partOf.issue, job.partOf.title], ['COU-1', 'Item 1']);
  assert.match(job.partOf.how, /show COU-1.*Closes COU-3 \(part of COU-1\)/);
  const draft = { number: 70, title: 'D', draft: true, labels: [{ name: 'swarm/pr' }], body: 'Closes COU-3 (part of COU-1)', head: { sha: 's', ref: 'b' }, user: { login: 'o' }, created_at: 'x' };
  const resumed = await next(tickOn(fake, { openPulls: async () => [draft], checks: async () => [], reviews: async () => [], commit: async () => ({ commit: { committer: { date: 'x' } } }) }), { me: 'codex', doClaim: false });
  assert.deepEqual([resumed.pull, resumed.issue, resumed.partOf.issue], [70, 'COU-3', 'COU-1']);
  assert.equal((await next(tickOn(fakeLinear({ issues: [item(1, { sprint: true })] })), { me: 'codex', doClaim: false })).partOf, undefined);
});

test('split: an item whose parts are done is the sweep\'s to move, not an agent\'s to take, until the owner sends it back', async () => {
  const fake = splitItem({}, { stateId: 's-done' });
  const done = await next(tickOn(fake), { me: 'codex', doClaim: false });
  assert.equal(done.job, 'none');
  assert.match(done.skipped[0].why, /sub-issues are done/);
  // Back from Review: the parts' PRs shipped it, and the owner's comment says what failed.
  fake.issues[0].stateId = 's-todo';
  await client(fake).addLink('COU-1', 'https://github.com/getcouchy/couchy/pull/60', 'PR #60');
  fake.comments.i1 = [{ id: 'c1', body: 'Criterion 2 failed.', createdAt: '2026-11-18T10:00:00Z', updatedAt: 'x' }];
  const gh = { pull: async () => mergedPull(60, 'Closes COU-2 (part of COU-1)') };
  for (const stateId of ['s-todo', 's-doing']) {
    fake.issues[0].stateId = stateId;
    const job = await next(tickOn(fake, gh), { me: 'codex', doClaim: false });
    assert.equal(job.issue, 'COU-1');
    assert.deepEqual([job.returned.pulls.map((p) => p.pull), job.returned.feedback.map((f) => f.text)], [[60], ['Criterion 2 failed.']]);
  }
});

test('split: with every part Canceled the item is an agent\'s to take; with one the owner keeps, it is not', async () => {
  const dropped = await next(tickOn(splitItem({}, { stateId: 's-cancel' })), { me: 'codex', doClaim: false });
  assert.equal(dropped.issue, 'COU-1', 'neither the sweep nor a part would move it on');
  const kept = splitItem({}, { stateId: 's-done' }, { labelIds: ['l-off'] });
  kept.labels.push({ id: 'l-off', name: 'hands-off', parent: { id: 'g-swarm', name: 'swarm' } });
  assert.equal((await next(tickOn(kept), { me: 'codex', doClaim: false })).job, 'none');
});

test('split: the recorded queue leaves out what next would not offer', async () => {
  const keys = async (fake) => (await queueOf([tickOn(fake)], { me: 'codex' })).map((i) => i.key);
  assert.deepEqual(await keys(splitItem({}, { stateId: 's-done' })), [], 'its parts are done');
  const kept = splitItem({}, { stateId: 's-done' }, { labelIds: ['l-off'] });
  kept.labels.push({ id: 'l-off', name: 'hands-off', parent: { id: 'g-swarm', name: 'swarm' } });
  assert.deepEqual(await keys(kept), [], 'the owner keeps a part');
  assert.deepEqual(await keys(splitItem({}, { stateId: 's-done' }, {})), ['COU-3']);
  // Just claimed: it was offered, so it is in the record.
  const mine = splitItem({ labelIds: ['l-mine'] }, { stateId: 's-done' });
  mine.labels.push({ id: 'l-mine', name: 'codex', parent: { id: 'g-agent', name: 'swarm-agent' } });
  assert.deepEqual(await keys(mine), ['COU-1']);
});

test("linear: what is left of the complexity budget is read from its answers", async () => {
  const left = { 'x-ratelimit-complexity-remaining': '184250' };
  const c = linearClient({
    auth: { get: async () => 'k' }, team: 'COU', repo: 'o/r',
    fetchImpl: (async () => ({ ok: true, status: 200, headers: { get: (name) => left[name] ?? null }, json: async () => ({ data: { issueUpdate: null } }) })) as Untyped,
  });
  assert.equal(c.complexityRemaining(), null);
  await c.editComment('c1', 'x');
  assert.equal(c.complexityRemaining(), 184250);
});
