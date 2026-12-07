// node --test
// The lint suppressions per rule (lib/suppressions.ts): the gauge's series, the
// record the desk keeps, and when a rule that stays flat gets the desk's line.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readSuppressions, sumSuppressions, trackSuppressions } from '../lib/suppressions.ts';
import { registry } from '../lib/metrics.ts';
import { client } from '../lib/hosts/github/client.ts';
import { deskBody, sweepMetrics as sweepMetricsOf } from '../jobs/sweep.ts';
import type { Untyped } from './untyped.ts';
// The tests hand sweepMetrics() a run's result with only the parts it reads.
const sweepMetrics = sweepMetricsOf as (...args: Untyped[]) => void;

const FIXTURE = readFileSync(new URL('./fixtures/eslint-suppressions.json', import.meta.url), 'utf8');
const T0 = Date.parse('2026-11-01T12:00:00Z');
const DAY = 24 * 3600 * 1000;
const OPTS = { file: 'app/eslint-suppressions.json', escapeLabel: 'suppressions/keep', stallDays: 21, branch: 'main' };

/** A GitHub that serves `files` (head -> text) and answers the search with `merged`. */
function fakeGh({ head = 'h1', files = { h1: FIXTURE } as Record<string, string>, merged = 0, fail = {} as { head?: boolean; file?: boolean; search?: boolean } } = {}) {
  const calls = { head: 0, file: 0, search: [] as Untyped[] };
  return {
    calls,
    branchHead: async () => {
      calls.head++;
      if (fail.head) throw new Error('500 head');
      return head;
    },
    fileText: async (path, ref) => {
      calls.file++;
      if (fail.file) throw new Error('502 contents');
      return files[ref] ?? null;
    },
    countMerged: async (q) => {
      calls.search.push(q);
      if (fail.search) throw new Error('403 search');
      return merged;
    },
  };
}

/** The desk's stored state after a run, as the next run reads it. */
const storedAfter = (result) => deskBody([], T0, undefined, { suppressions: result });

test('sum: each rule over every file', () => {
  assert.deepEqual(sumSuppressions(FIXTURE), { 'no-restricted-syntax': 7, 'react-hooks/refs': 7, 'react-hooks/set-state-in-effect': 1 });
  assert.throws(() => sumSuppressions('[]'));
  assert.throws(() => sumSuppressions('{"a": {"r": {}}}'));
});

test('a sweep run pushes one swarm_eslint_suppressions series per rule, with the summed counts', async () => {
  const result = await trackSuppressions(fakeGh(), { ...OPTS, now: T0 });
  const reg = registry();
  sweepMetrics(reg, {
    result: { pulls: [], issues: [], locks: [], overdue: [], heartbeats: [], fixedCounts: {}, suppressions: result },
    counters: { needsHuman: {}, hold: {} }, limits: {}, now: T0,
  });
  const series = reg.render().split('\n').filter((l) => l.startsWith('swarm_eslint_suppressions{'));
  assert.deepEqual(series.sort(), [
    'swarm_eslint_suppressions{rule="no-restricted-syntax"} 7',
    'swarm_eslint_suppressions{rule="react-hooks/refs"} 7',
    'swarm_eslint_suppressions{rule="react-hooks/set-state-in-effect"} 1',
  ]);
});

test('a repository without the file, or with no file set, pushes nothing for it and keeps nothing', async () => {
  const gh = fakeGh({ files: {} });
  const result = await trackSuppressions(gh, { ...OPTS, now: T0 });
  assert.deepEqual([result.totals, result.record, result.lines], [null, null, []]);
  const off = await trackSuppressions(gh, { ...OPTS, file: null, now: T0 });
  assert.equal(off.totals, null);
  assert.equal(gh.calls.file, 1);
  const reg = registry();
  sweepMetrics(reg, { result: { pulls: [], issues: [], locks: [], overdue: [], heartbeats: [], fixedCounts: {}, suppressions: result }, counters: { needsHuman: {}, hold: {} }, limits: {}, now: T0 });
  assert.doesNotMatch(reg.render(), /swarm_eslint_suppressions/);
});

test('the file is read again only when the head moved', async () => {
  const gh = fakeGh();
  const first = await trackSuppressions(gh, { ...OPTS, now: T0 });
  const second = await trackSuppressions(gh, { ...OPTS, now: T0 + 600_000, stored: storedAfter(first) });
  assert.equal(gh.calls.file, 1);
  assert.deepEqual(second.totals, first.totals);
  assert.deepEqual(second.record.since, first.record.since);
});

/** Runs the sweep's look at `days` after T0 for each step, the counts at each step from `history`. */
async function history(steps, { merged = 1 } = {}) {
  let stored = '';
  let result;
  const searches = [];
  for (const [day, text] of steps) {
    const head = `h${day}`;
    const gh = fakeGh({ head, files: { [head]: text }, merged });
    result = await trackSuppressions(gh, { ...OPTS, now: T0 + day * DAY, stored });
    searches.push(...gh.calls.search);
    stored = storedAfter(result);
  }
  return { result, stored, searches };
}

const fewer = JSON.stringify({ ...JSON.parse(FIXTURE), 'app/b.tsx': { 'no-restricted-syntax': { count: 3 } } });

test('a rule flat for 21 days with a labelled merge in the window gets the desk line', async () => {
  const { result, stored, searches } = await history([[0, FIXTURE], [10, FIXTURE], [21, FIXTURE]]);
  assert.deepEqual(result.stalls.map((s) => [s.rule, s.total, s.since]), [
    ['no-restricted-syntax', 7, '2026-11-01T12:00:00.000Z'],
    ['react-hooks/refs', 7, '2026-11-01T12:00:00.000Z'],
    ['react-hooks/set-state-in-effect', 1, '2026-11-01T12:00:00.000Z'],
  ]);
  // One search, over the 21 days, only on the run that found a rule flat that long.
  assert.deepEqual(searches, [{ label: 'suppressions/keep', since: '2026-11-01T12:00:00.000Z' }]);
  const body = deskBody([], T0 + 21 * DAY, undefined, { suppressions: result });
  assert.match(body, /### Lint suppressions that stall/);
  assert.match(body, /- `no-restricted-syntax`: 7 suppressions, flat since 2026-11-01\n/);
  assert.ok(readSuppressions(stored));
});

test('a fall in the count takes the line away; flat again starts from the fall', async () => {
  const { result } = await history([[0, FIXTURE], [21, FIXTURE], [25, fewer], [40, fewer]]);
  assert.deepEqual(result.stalls.map((s) => s.rule), ['react-hooks/refs', 'react-hooks/set-state-in-effect']);
  const fallen = (await history([[0, FIXTURE], [25, fewer], [46, fewer]])).result;
  assert.equal(fallen.record.since['no-restricted-syntax'], new Date(T0 + 25 * DAY).toISOString());
  assert.deepEqual(fallen.stalls.map((s) => s.rule), ['no-restricted-syntax', 'react-hooks/refs', 'react-hooks/set-state-in-effect']);
});

test('a flat count with no labelled merge, or one not yet 21 days flat, gets no line', async () => {
  const quiet = await history([[0, FIXTURE], [30, FIXTURE]], { merged: 0 });
  assert.deepEqual(quiet.result.stalls, []);
  assert.doesNotMatch(deskBody([], T0, undefined, { suppressions: quiet.result }), /stall/);
  const young = await history([[0, FIXTURE], [20, FIXTURE]]);
  assert.deepEqual([young.result.stalls, young.searches], [[], []]);
});

test('a rule at zero never stalls', async () => {
  const zero = JSON.stringify({ 'app/a.tsx': { gone: { count: 0 } } });
  const { result, searches } = await history([[0, zero], [30, zero]]);
  assert.deepEqual([result.stalls, searches], [[], []]);
});

test('a failing head, contents or search request costs a logged line; the record is kept', async () => {
  const first = await trackSuppressions(fakeGh(), { ...OPTS, now: T0 });
  const stored = storedAfter(first);
  const noFile = await trackSuppressions(fakeGh({ head: 'h2', fail: { file: true } }), { ...OPTS, now: T0 + DAY, stored });
  assert.equal(noFile.totals, null); // nothing pushed for it this run
  assert.deepEqual(noFile.record, first.record); // and the next run reads the file again
  assert.equal(noFile.lines.length, 1);
  const noHead = await trackSuppressions(fakeGh({ fail: { head: true }, files: { main: FIXTURE } }), { ...OPTS, now: T0 + DAY, stored });
  assert.deepEqual([noHead.totals, noHead.lines.length], [first.totals, 1]);
  const noSearch = await trackSuppressions(fakeGh({ fail: { search: true } }), { ...OPTS, now: T0 + 22 * DAY, stored });
  assert.deepEqual([noSearch.stalls, noSearch.lines.length], [[], 1]);
  assert.deepEqual(noSearch.totals, first.totals);
});

test('a record broken by hand starts again', () => {
  assert.equal(readSuppressions('<!-- swarm-suppressions: {nope -->'), null);
  assert.equal(readSuppressions(''), null);
});

test('github: the head, the file and the search are one request each', async () => {
  const urls = [];
  const answers = {
    '/git/ref/heads/main': { object: { sha: 'abc' } },
    '/contents/app/eslint-suppressions.json?ref=abc': { content: Buffer.from(FIXTURE).toString('base64'), encoding: 'base64' },
  };
  const fetchImpl = (async (url) => {
    urls.push(url);
    const path = url.replace('https://api.github.com/repos/acme/app', '');
    if (url.includes('/search/issues')) return { ok: true, status: 200, json: async () => ({ total_count: 2 }) };
    if (answers[path]) return { ok: true, status: 200, json: async () => answers[path] };
    return { ok: false, status: 404, text: async () => 'Not Found' };
  }) as Untyped;
  const gh = client({ token: 't', repo: 'acme/app', fetchImpl });
  assert.equal(await gh.branchHead('main'), 'abc');
  assert.equal(await gh.fileText('app/eslint-suppressions.json', 'abc'), FIXTURE);
  assert.equal(await gh.fileText('app/none.json', 'abc'), null);
  assert.equal(await gh.countMerged({ label: 'suppressions/keep', since: '2026-11-01T12:00:00.000Z' }), 2);
  const q = decodeURIComponent(new URL(urls.at(-1)).searchParams.get('q'));
  assert.equal(q, 'repo:acme/app is:pr is:merged label:"suppressions/keep" merged:>=2026-11-01');
});
