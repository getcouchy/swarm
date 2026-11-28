// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TITLE_RULES, titleWarnings } from '../lib/titles.mjs';

const quirks = (t) => titleWarnings(t).map((w) => w.quirk);

test('titles: a plain title that starts with a verb passes', () => {
  for (const t of [
    'Fix new sessions pushing the card under the pointer down',
    'Show a toast when new model files arrive',
    "Let people paste a model's page when Civitai can't match its file",
    'Split the run screen into a model and views (no visible change)',
    'Make checkpoint and LoRA pages fill the window on desktop, in two columns',
    'Fix crashes when saving',
    'Update dependencies',
    'Show models in the picker',
    'Raise the upload limit',
    'Remove the no-op handler',
    'Support macOS in the installer',
  ]) assert.deepEqual(quirks(t), [], t);
});

test('titles: the quirks a program can spot are named as PROTOCOL.md names them', () => {
  assert.deepEqual(quirks('Sessions mode: a session that arrives keeps the card under the pointer where it is (C18)'),
    ['Breadcrumb prefix', 'Spec code', 'Fragment', 'Too long']);
  assert.deepEqual(quirks('Presentation 43b2c: split useRunModel'), ['Package number', 'Code name']);
  assert.deepEqual(quirks('form: changing a setting raises no toast, and switching tabs replays none'),
    ['Literary negation', 'Poetic verb', 'Breadcrumb prefix', 'Fragment']);
  assert.deepEqual(quirks('Fix the drawer, not the sheet.'), ['Dramatic contrast', 'Trailing period']);
  assert.deepEqual(quirks('Cache fails on reload'), ['Noun-subject sentence']);
  assert.deepEqual(quirks('Library › Models: the cover picker’s From source tab'), ['Breadcrumb prefix', 'Fragment']);
  assert.deepEqual(quirks('Add smoke checks for POST /model-fetches/apply and model_fetches'), ['Code name']);
});

test('titles: each warning says what to do instead', () => {
  const [w] = titleWarnings('Fix the drawer (B10, B12)');
  assert.equal(w.quirk, 'Spec code');
  assert.match(w.why, /B10, B12: cite the rule in Acceptance/);
});

test('titles: every rule has a name from PROTOCOL.md\'s table and a check', async () => {
  const { readFile } = await import('node:fs/promises');
  const protocol = await readFile(new URL('../templates/PROTOCOL.md', import.meta.url), 'utf8');
  const names = new Set(TITLE_RULES.map((r) => r.name));
  assert.equal(names.size, TITLE_RULES.length, 'rule names are unique');
  for (const rule of TITLE_RULES) {
    assert.equal(typeof rule.check, 'function', rule.name);
    if (rule.name !== 'Too long') assert.match(protocol, new RegExp(`^\\| ${rule.name} \\|`, 'm'), rule.name);
  }
});

test('titles: titleWarnings takes its own rules', () => {
  const rules = [{ name: 'Shouting', check: (t) => (t === t.toUpperCase() ? 'Write it in sentence case.' : null) }];
  assert.deepEqual(titleWarnings('FIX THE DRAWER', rules), [{ quirk: 'Shouting', why: 'Write it in sentence case.' }]);
  assert.deepEqual(titleWarnings('Fix the drawer', rules), []);
});
