// Every command input the tools declare (lib/args.ts) round-trips: what a job prints
// for the agent to type is what the tools read back, for every value each input can take.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completion, inputs } from '../lib/args.ts';
import type { Flag, Inputs } from '../lib/args.ts';
import { SUBMIT } from '../lib/breakdown.ts';
import { MORE } from '../lib/commands.ts';
import { verdictInputs } from '../lib/functions/verdicts.ts';
import { DONE as UI_REVIEW } from '../lib/functions/ui-review.ts';
import { FunctionUsage } from '../lib/functions/usage.ts';
import type { Untyped } from '../lib/untyped.ts';

const DECLARED: [string, Inputs<Record<string, Flag>>][] = [
  ['more', MORE], ['submit', SUBMIT], ['review done', verdictInputs('review')], ['ui-review done', UI_REVIEW],
];

/** Every value one input can take, as parse returns it. */
function samples(f: Flag): unknown[] {
  switch (f.kind) {
    case 'choice': return [...f.values];
    case 'file': return f.orText ? [{ file: 'notes/check.md' }, { text: 'Walked each check; the list holds at 390 px.' }] : ['notes/design.md'];
    case 'value': return ['1a2b3c4d'];
    case 'time': return ['2026-11-30T03:00:00.000Z'];
    case 'refs': return [['ABC-12'], ['ABC-12', '57', 'acme/api#15']];
    case 'text': return ['Rewrote it in three slices; the owner should read the second.'];
  }
}

/** A command line as a shell splits it: quoted text is one argument. */
const split = (line: string) => (line.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? []).map((a) => (a.startsWith('"') ? JSON.parse(a) : a));

test('every declared input round-trips: parse(format(v)) is v', () => {
  for (const [name, declared] of DECLARED) {
    const entries = Object.entries(declared.flags);
    // Each input on its own, then every input at once with its first value.
    const cases = [
      ...entries.flatMap(([k, f]) => samples(f).map((v) => ({ [k]: v }))),
      Object.fromEntries(entries.map(([k, f]) => [k, samples(f)[0]])),
    ];
    for (const values of cases) {
      const required = Object.fromEntries(entries.filter(([k, f]) => f.required && !(k in values)).map(([k, f]) => [k, samples(f)[0]]));
      const full: Untyped = { ...required, ...values };
      assert.deepEqual(declared.parse(split(declared.format(full))), full, `${name}: ${declared.format(full)}`);
    }
  }
});

test('the usage a job prints is what the commands always printed', () => {
  assert.equal(verdictInputs('review').usage(), '--verdict=<ok|changes> --body=<review.md>');
  assert.equal(UI_REVIEW.usage(), '--verdict=<pass|partial|fail|not-judged> --at=<the commit you walked> --body=<what you checked.md>');
  assert.equal(SUBMIT.usage(['summary']), '"<summary>"');
  assert.equal(SUBMIT.usage(['summary', 'design']), '"<summary>" --design=<tech-design.md>');
  assert.equal(MORE.format({ started: '2026-11-30T03:00:00.000Z', wrote: ['12'], skip: ['ABC-1', '57'] }), '--started=2026-11-30T03:00:00.000Z --wrote=12 --skip=ABC-1,57');
});

test('parse throws only where the command does: a required input missing, a choice or value it refuses', () => {
  const declared = inputs({ verdict: { kind: 'choice', values: ['ok'], required: true, message: 'say ok' }, at: { kind: 'value', pattern: /^\d+$/ } });
  assert.throws(() => declared.parse([]), (e: Error) => e instanceof FunctionUsage && e.message === 'say ok');
  assert.throws(() => declared.parse(['--verdict=no']), (e: Error) => e.message === 'say ok');
  assert.throws(() => declared.parse(['--verdict=ok', '--at=x']), FunctionUsage);
  assert.deepEqual(declared.parse(['--verdict=ok']), { verdict: 'ok' });
  // MORE never throws: a missing or malformed --started is the clock's to explain.
  assert.deepEqual(MORE.parse([]), {});
  assert.deepEqual(MORE.parse(['--started=yesterday']), { started: 'yesterday' });
});

test('a completion parses what comes after the ref, and leaves --as alone', async () => {
  const seen = [];
  const done = completion({ body: { kind: 'file', orText: true, required: true } }, async (ref, values) => {
    seen.push([ref, values]);
    return {};
  });
  assert.equal(done.usage, '--body=<body.md>');
  await done.run(21, ['21', '--as=review', 'Looks', 'right.'], { client: null, me: 'codex' });
  await done.run('ABC-1', ['ABC-1', '--body=r.md'], { client: null, me: 'codex' });
  assert.deepEqual(seen, [[21, { body: { text: 'Looks right.' } }], ['ABC-1', { body: { file: 'r.md' } }]]);
});
