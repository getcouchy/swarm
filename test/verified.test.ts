// node --test
// The verified commit (lib/verified.ts): what holds it, what lets it go, and
// how the desk and `agent.ts verified` carry it from the sweep to a reader.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVerified, readWaiting, trackVerified, verifiedLine, verifiedMarkers } from '../lib/verified.ts';
import { deskBody } from '../jobs/sweep.ts';
import { run as runOf } from '../lib/commands.ts';
import type { Untyped } from './untyped.ts';
// The tests hand run() fakes and partial contexts, and read whatever it prints, so it is loose here.
const run = runOf as (...args: Untyped[]) => Promise<Untyped>;

const NOW = Date.parse('2026-11-30T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3_600_000).toISOString();
const L = (...names) => names.map((name) => ({ name }));
const item = (number, stage, labels = []) => ({ number, title: `Issue ${number}`, stage, state: ['qa', 'completed'].includes(stage) ? 'closed' : 'open', labels: L(...labels) });
const url = (n) => `https://github.com/getcouchy/couchy/pull/${n}`;
const merge = (key, pull, hoursAgo) => ({ key, pull, sha: `m${pull}`, at: ago(hoursAgo) });

/** A repository with work items by key, the merged PRs linked to them, and a base branch 23 merges past any commit. */
function repo({ items = {}, shipped = {}, broken = false }: Untyped = {}): Untyped {
  const pulls = Object.fromEntries(Object.values(shipped).flat().map(([n, key, h]) => [n, { number: n, body: `Closes ${key}`, merged_at: ago(h), merge_commit_sha: `m${n}`, html_url: url(n) }]));
  return {
    repo: 'getcouchy/couchy',
    items,
    inQA: async () => Object.values<Untyped>(items).filter((i) => i.stage === 'qa'),
    labelledItems: async (name) => Object.values<Untyped>(items).filter((i) => i.labels.some((l) => l.name === name)),
    findIssue: async (key) => (items[key] && !['completed', 'cancelled'].includes(items[key].stage) ? items[key] : null),
    links: async (key) => (shipped[key] ?? []).map(([n]) => ({ url: url(n) })),
    subIssues: async () => [],
    pull: async (n) => pulls[n] ?? { number: n, base: { ref: 'main' }, head: { ref: `b${n}` } },
    pullsFrom: async () => [],
    commit: async (ref) => {
      if (broken) throw new Error('GET /commits: 502');
      return ref === 'main' ? { sha: 'head000aaa' } : { sha: ref, parents: [{ sha: `before-${ref}` }] };
    },
    compare: async (base, head) => ({ ahead_by: 23, merge_base_commit: { sha: `base-of-${base}-${head}` } }),
  };
}
const stored = (r) => verifiedMarkers(r).join('\n');

test('nothing waits: the base branch is verified up to its head', async () => {
  const gh = repo({ items: { 'COU-2': item('COU-2', 'qa', ['qa-verdict/pass']), 'COU-4': item('COU-4', 'qa', ['swarm/tech-design']) } });
  const { waiting, verified, lines } = await trackVerified(gh, { now: NOW });
  assert.deepEqual(waiting, {});
  assert.deepEqual(verified, { commit: 'head000aaa', behind: 0, head: 'head000aaa', asOf: new Date(NOW).toISOString(), heldBy: [], more: 0, counts: {}, unplaced: [] });
  assert.deepEqual(lines, ['`main` is verified up to its head, `head000`: no merged work waits for a ui-review or failed one.']);
});

test('the oldest merge that waits holds it: unwalked, failed, or fixed and not walked again', async () => {
  const gh = repo({
    items: {
      'COU-1': item('COU-1', 'qa'), // merged this run
      'COU-3': item('COU-3', 'unstarted', ['qa-verdict/fail']), // failed before the records began
      'COU-5': item('COU-5', 'qa'), // in Review since before the records began
      'COU-6': item('COU-6', 'qa'), // nothing merged is linked to it
      'COU-7': item('COU-7', 'qa', ['swarm/hands-off']), // hands-off is excluded from unwalked, matching waitsForUiReview
    },
    shipped: { 'COU-3': [[40, 'COU-3', 50]], 'COU-5': [[58, 'COU-5', 30], [59, 'COU-5', 20]], 'COU-7': [[61, 'COU-7', 5]] },
  });
  const first = await trackVerified(gh, { merges: [merge('COU-1', 60, 10)], now: NOW });
  assert.deepEqual(first.waiting, {
    'COU-1': { pull: 60, sha: 'm60', at: ago(10) },
    'COU-5': { pull: 58, sha: 'm58', at: ago(30) },
    'COU-3': { pull: 40, sha: 'm40', at: ago(50), failed: true },
  });
  assert.deepEqual([first.verified.commit, first.verified.behind], ['before-m40', 23], 'the commit before the oldest waiting merge');
  assert.deepEqual(first.verified.heldBy, [
    { item: 'COU-3', pull: 40, why: 'failed' }, { item: 'COU-5', pull: 58, why: 'not walked' },
    { item: 'COU-1', pull: 60, why: 'not walked' },
  ]);
  assert.deepEqual(first.verified.unplaced, ['COU-6']);
  assert.deepEqual(first.verified.counts, { failed: 1, 'not walked': 2 });
  assert.deepEqual(first.lines, ['`main` is verified up to `before-`, 23 merges behind its head. COU-3 holds it (#40, failed), and 2 more items wait behind it. COU-6 waits for a walk with no merged pull request linked, so it holds nothing.']);

  // The fix for COU-3 merges and it is back in Review: its first merge still holds, until the fix is walked.
  // COU-1 passes. The owner sends COU-5 back by hand, with no label: it failed all the same.
  Object.assign(gh.items['COU-3'], { stage: 'qa', labels: [] });
  gh.items['COU-1'].labels = L('qa-verdict/pass');
  gh.items['COU-5'].stage = 'started';
  const second = await trackVerified(gh, { stored: stored(first), merges: [merge('COU-3', 70, 1)], now: NOW });
  assert.deepEqual(second.verified.heldBy, [
    { item: 'COU-3', pull: 40, why: 'fix not walked' }, { item: 'COU-5', pull: 58, why: 'failed' },
  ]);
  assert.deepEqual(second.lines, [], 'the commit hasn\'t moved, so nothing new to log');

  // COU-3's fix passes; the owner moves COU-5 to Backlog: each lets go.
  gh.items['COU-3'].labels = L('qa-verdict/partial');
  gh.items['COU-5'].stage = 'backlog';
  gh.items['COU-6'].labels = L('qa-verdict/not-judged');
  const third = await trackVerified(gh, { stored: stored(second), now: NOW });
  assert.deepEqual([third.waiting, third.verified.commit, third.verified.heldBy, third.verified.unplaced], [{}, 'head000aaa', [], []]);
});

test('swarm/hands-off items in Review do not pin the verified commit, and adding it releases an existing holder', async () => {
  const gh = repo({
    items: {
      'COU-1': item('COU-1', 'qa'),
      'COU-2': item('COU-2', 'qa', ['swarm/hands-off']),
      'COU-3': item('COU-3', 'qa', ['swarm/hands-off']), // no linked merge either
    },
    shipped: { 'COU-1': [[60, 'COU-1', 10]], 'COU-2': [[50, 'COU-2', 40]] },
  });
  const first = await trackVerified(gh, { now: NOW });
  assert.deepEqual(first.waiting, { 'COU-1': { pull: 60, sha: 'm60', at: ago(10) } });
  assert.deepEqual([first.verified.commit, first.verified.heldBy, first.verified.unplaced], ['before-m60', [{ item: 'COU-1', pull: 60, why: 'not walked' }], []]);

  // Adding swarm/hands-off to COU-1 releases its existing waiting record and unpins verified.
  gh.items['COU-1'].labels = L('swarm/hands-off');
  const second = await trackVerified(gh, { stored: stored(first), now: NOW });
  assert.deepEqual([second.waiting, second.verified.commit, second.verified.heldBy, second.verified.unplaced], [{}, 'head000aaa', [], []]);
});

test('a second merge for an item that waits doesn\'t move its record forward', async () => {
  const gh = repo({ items: { 'COU-1': item('COU-1', 'qa') } });
  const first = await trackVerified(gh, { merges: [merge('COU-1', 60, 10)], now: NOW });
  const second = await trackVerified(gh, { stored: stored(first), merges: [merge('COU-1', 65, 2)], now: NOW });
  assert.deepEqual(second.waiting, { 'COU-1': { pull: 60, sha: 'm60', at: ago(10) } });
});

test('work that shipped in its project\'s squashed PR is placed by that merge, and a record of the merge into the branch is put right', async () => {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const pr = (number, h, head, base, body = '') => ({ number, body, merged_at: ago(h), merge_commit_sha: `m${number}`, html_url: url(number), head: { ref: head }, base: { ref: base } });
  const all = [pr(40, 40, 'b40', branch, 'Closes COU-1'), pr(41, 30, branch, 'main'), pr(50, 35, 'b50', 'main', 'Closes COU-2'), pr(60, 10, 'b60', branch, 'Closes COU-3')];
  const linked = { 'COU-1': [40], 'COU-2': [50], 'COU-3': [60] };
  const gh = () => ({
    ...repo({ items: { 'COU-1': item('COU-1', 'qa'), 'COU-2': item('COU-2', 'qa'), 'COU-3': item('COU-3', 'qa') } }),
    links: async (key) => linked[key].map((n) => ({ url: url(n) })),
    pull: async (n) => all.find((p) => p.number === n),
    pullsFrom: async (b) => all.filter((p) => p.head.ref === b && p.base.ref === 'main'),
  });
  const right = { 'COU-1': { pull: 41, sha: 'm41', at: ago(30) }, 'COU-2': { pull: 50, sha: 'm50', at: ago(35) }, 'COU-3': { pull: 60, sha: 'm60', at: ago(10) } };
  const fresh = await trackVerified(gh(), { now: NOW });
  assert.deepEqual([fresh.waiting, fresh.verified.unplaced], [right, []], 'COU-3 has not shipped: its merge into the branch holds');
  // As the desk had it: the oldest records name merges into the branch, whose commits are not on main.
  const old = { waiting: { 'COU-1': { pull: 40, sha: 'm40', at: ago(40), failed: true }, 'COU-2': right['COU-2'], 'COU-3': right['COU-3'] }, verified: null };
  const healed = await trackVerified(gh(), { stored: stored(old), now: NOW });
  assert.deepEqual(healed.waiting, { ...right, 'COU-1': { ...right['COU-1'], failed: true } });
  assert.deepEqual([healed.verified.commit, healed.verified.heldBy.map((h) => [h.item, h.pull, h.why])], ['before-m50', [['COU-2', 50, 'not walked'], ['COU-1', 41, 'fix not walked'], ['COU-3', 60, 'not walked']]]);
});

test('work whose project\'s merge isn\'t found never releases the verified commit: it holds it where the project last had the base branch', async () => {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const into = { number: 40, body: 'Closes COU-1', merged_at: ago(40), merge_commit_sha: 'm40', html_url: url(40), head: { ref: 'b40' }, base: { ref: branch } };
  const record = { 'COU-1': { pull: 40, sha: 'm40', at: ago(40) } };
  for (const waiting of [{}, record]) {
    const gh = { ...repo({ items: { 'COU-1': item('COU-1', 'qa'), 'COU-2': item('COU-2', 'qa') }, shipped: { 'COU-2': [[50, 'COU-2', 35]] } }) };
    const pull = gh.pull;
    const links = gh.links;
    Object.assign(gh, { links: async (key) => (key === 'COU-1' ? [{ url: url(40) }] : links(key)), pull: async (n) => (n === 40 ? into : pull(n)) });
    const found = await trackVerified(gh, { stored: stored({ waiting, verified: null }), now: NOW });
    assert.deepEqual([found.verified.commit, found.verified.unplaced, found.waiting['COU-1']], ['base-of-head000aaa-m40', [], record['COU-1']]);
    assert.deepEqual(found.verified.heldBy.map((h) => [h.item, h.pull]), [['COU-1', 40], ['COU-2', 50]]);
  }
});

/** A repository whose items shipped by way of their project's branch: `pulls` are [number, hours ago, 'into' the branch | 'ship' it | 'main', the item it closes]. */
function onBranch(items: Untyped, pulls: Untyped[]): Untyped {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const all = () => pulls.map(([number, h, kind, key]) => ({ number, body: key ? `Closes ${key}` : '', merged_at: ago(h), merge_commit_sha: `m${number}`, html_url: url(number), head: { ref: kind === 'ship' ? branch : `b${number}` }, base: { ref: kind === 'into' ? branch : 'main' } }));
  return {
    ...repo({ items }),
    links: async (key) => all().filter((p) => p.body === `Closes ${key}`).map((p) => ({ url: p.html_url })),
    pull: async (n) => all().find((p) => p.number === n),
    pullsFrom: async (b) => all().filter((p) => p.head.ref === b),
  };
}
const held = ({ verified }: Untyped) => [verified.commit, verified.heldBy.map((h) => [h.item, h.pull, h.why])];

test('failed work holds the verified commit while its fix is only on its project\'s branch, until that ships and is walked', async () => {
  const at41 = ['before-m41', [['COU-1', 41, 'failed']]];
  // As the desk has it: recorded as failed; not walked yet, where the failure and the fix both came since; or no record left.
  const rec = { pull: 41, sha: 'm41', at: ago(30) };
  for (const [name, waiting, labels] of [
    ['failed', { 'COU-1': { ...rec, failed: true } }, []],
    ['failed since', { 'COU-1': rec }, ['qa-verdict/fail']],
    ['no record', {}, ['qa-verdict/fail']],
  ] as Untyped[]) {
    const pulls: Untyped[] = [[40, 40, 'into', 'COU-1'], [41, 30, 'ship'], [50, 10, 'into', 'COU-1']];
    const gh = onBranch({ 'COU-1': item('COU-1', 'code-complete', labels) }, pulls);
    const fixed = await trackVerified(gh, { stored: stored({ waiting, verified: null }), now: NOW });
    assert.deepEqual([held(fixed), fixed.waiting], [at41, { 'COU-1': { ...rec, failed: true } }], name);
    // The project ships the fix, and the sweep moves the item to Review: it still waits for its walk.
    pulls.push([51, 2, 'ship']);
    Object.assign(gh.items['COU-1'], { stage: 'qa', labels: [] });
    const shipped = await trackVerified(gh, { stored: stored(fixed), merges: [merge('COU-1', 51, 2)], now: NOW });
    assert.deepEqual(held(shipped), ['before-m41', [['COU-1', 41, 'fix not walked']]], name);
    assert.ok(!('unshipped' in shipped.verified!.heldBy[0]!), 'it can be walked now');
    gh.items['COU-1'].labels = L('qa-verdict/pass');
    assert.deepEqual(held(await trackVerified(gh, { stored: stored(shipped), now: NOW })), ['head000aaa', []], name);
  }
});

test('work in Code Complete that never failed holds the verified commit only where some of it shipped and wasn\'t walked', async () => {
  const pulls = [[40, 40, 'into', 'COU-1'], [41, 30, 'ship'], [50, 10, 'into', 'COU-1']];
  const track = (pull: number, labels: string[] = [], from = pulls) => trackVerified(onBranch({ 'COU-1': item('COU-1', 'code-complete', labels) }, from), { stored: stored({ waiting: { 'COU-1': { pull, sha: `m${pull}`, at: ago(30) } }, verified: null }), now: NOW });
  assert.deepEqual(held(await track(41)), ['before-m41', [['COU-1', 41, 'not walked']]], 'more of it merged before anyone walked what shipped');
  const free = ['head000aaa', []];
  assert.deepEqual(held(await track(41, ['qa-verdict/pass'])), free, 'what shipped was walked');
  assert.deepEqual(held(await track(40, [], [pulls[0]!])), free, 'none of it is on main');
  assert.deepEqual(held(await trackVerified(onBranch({ 'COU-1': item('COU-1', 'code-complete') }, pulls), { now: NOW })), free, 'no record: it was walked before');
});

test('the desk says why work in Review that has not shipped holds the verified commit, and that the owner must move it', async () => {
  const why = ' #50 merged into its project\'s branch, and no merged pull request from that branch into `main` is found since, so COU-1 can\'t be walked. It holds until that pull request merges; if the project doesn\'t merge that way, the owner must move COU-1 on to Done, Canceled or Backlog.';
  const never = [[50, 10, 'into', 'COU-1']];
  const again = [[40, 40, 'into', 'COU-1'], [41, 30, 'ship'], ...never]; // some of it shipped, its last merge didn't
  for (const pulls of [never, again]) {
    const found = await trackVerified(onBranch({ 'COU-1': item('COU-1', 'qa') }, pulls), { now: NOW });
    assert.equal(found.verified!.heldBy[0]!.unshipped, 50);
    assert.ok(deskBody([], NOW, null, found).includes(`not walked).${why}\n`), verifiedLine(found.verified!));
  }
  for (const [stage, pulls] of [['qa', [...never, [51, 2, 'ship']]], ['unstarted', again]] as Untyped[]) {
    const { verified } = await trackVerified(onBranch({ 'COU-1': item('COU-1', stage, stage === 'qa' ? [] : ['qa-verdict/fail']) }, pulls), { now: NOW });
    assert.ok(verified!.heldBy.length && !/must move/.test(verifiedLine(verified!)), stage);
  }
  // A link that can't be read costs the reason, not the commit.
  const gh = { ...onBranch({ 'COU-1': item('COU-1', 'qa') }, [[60, 5, 'main', 'COU-1']]), links: async () => { throw new Error('502'); } };
  const found = await trackVerified(gh, { merges: [merge('COU-1', 60, 5)], now: NOW });
  assert.equal(found.verified!.commit, 'before-m60');
  assert.equal(found.lines[0], 'couldn\'t tell whether COU-1 has shipped: 502');
});

test('GitHub not answering costs the commit, never the sweep, and the records are kept', async () => {
  const gh = repo({ items: { 'COU-1': item('COU-1', 'qa') }, broken: true });
  const { waiting, verified, lines } = await trackVerified(gh, { merges: [merge('COU-1', 60, 10)], now: NOW });
  assert.deepEqual([Object.keys(waiting), verified], [['COU-1'], null]);
  assert.match(lines[0], /couldn't work out the verified commit: GET \/commits: 502/);
  assert.deepEqual(verifiedMarkers({ waiting, verified }).length, 1, 'only the records are written; the last commit recorded is not replaced by nothing');
});

test('the desk carries the sentence and the markers, and agent.ts verified reads them back', async () => {
  const gh = repo({ items: { 'COU-1': item('COU-1', 'qa') } });
  const found = await trackVerified(gh, { merges: [merge('COU-1', 60, 10)], now: NOW });
  const body = deskBody([], NOW, null, found);
  assert.match(body, /\n`main` is verified up to `before-`, 23 merges behind its head\. COU-1 holds it \(#60, not walked\)\.\n\nAs of /);
  assert.deepEqual(readWaiting(body), found.waiting);
  assert.deepEqual(readVerified(body), found.verified);
  assert.equal(verifiedLine({ ...found.verified, behind: 1 }).includes('1 merge behind'), true);
  // A desk nobody has written a commit on, or a marker broken by hand, reads as none.
  assert.deepEqual([readVerified('<!-- swarm-verified: {oops -->'), readWaiting('')], [null, {}]);
  assert.ok(!/swarm-verified|is verified/.test(deskBody([], NOW, null)), 'where no role walks merged work, the desk says nothing of it');

  // On a work item the markers are in the desk's state comment.
  const desk = { number: 'COU-90', body: 'What the agents are behind on.', labels: L('swarm/desk') };
  const client = (comments) => ({ repo: 'getcouchy/couchy', openIssues: async (labels = []) => (labels.includes('swarm/desk') ? [desk] : []), comments: async () => comments, openPulls: async () => [] });
  const ctx = { me: undefined, can: new Set(), role: 'general', ceiling: 45, minutes: 20, entry: 'agent.ts' };
  const { out, event } = await run('verified', [], { clients: [client([{ body: `The Agent sweep reads this back.\n\n${stored(found)}` }])], ...ctx });
  assert.deepEqual([out.repo, out.commit, out.behind, out.heldBy], ['getcouchy/couchy', 'before-m60', 23, [{ item: 'COU-1', pull: 60, why: 'not walked' }]]);
  assert.equal(event, null, 'reading is no event');
  const none = await run('verified', ['--repo=getcouchy/couchy'], { clients: [client([])], ...ctx });
  assert.deepEqual([none.out.commit, none.out.why], [null, 'the sweep has recorded no verified commit yet: it does where a role runs ui-review']);
  await assert.rejects(run('verified', ['--repo=o/other'], { clients: [client([])], ...ctx }), /verified --repo=o\/other: not one of getcouchy\/couchy/);
});
