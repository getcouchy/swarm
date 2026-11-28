// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { titleWarnings } from '../lib/titles.mjs';

const quirks = (t) => titleWarnings(t).map((w) => w.quirk);

test('titles: a plain title that starts with a verb passes', () => {
  for (const t of [
    'Fix new sessions pushing the card under the pointer down',
    'Show a toast when new model files arrive',
    "Let people paste a model's page when Civitai can't match its file",
    'Split the run screen into a model and views (no visible change)',
    'Make checkpoint and LoRA pages fill the window on desktop, in two columns',
  ]) assert.deepEqual(quirks(t), [], t);
});

test('titles: the quirks a program can spot are named as PROTOCOL.md names them', () => {
  assert.deepEqual(quirks('Sessions mode: a session that arrives keeps the card under the pointer where it is (C18)'),
    ['Breadcrumb prefix', 'Spec code', 'Fragment', 'Too long']);
  assert.deepEqual(quirks('Presentation 43b2c: split useRunModel'), ['Package number', 'Code name']);
  assert.deepEqual(quirks('form: changing a setting raises no toast, and switching tabs replays none'),
    ['Breadcrumb prefix', 'Clipped clause', 'Fragment']);
  assert.deepEqual(quirks('Library › Models: the cover picker’s From source tab'), ['Breadcrumb prefix', 'Fragment']);
  assert.deepEqual(quirks('Add smoke checks for POST /model-fetches/apply and model_fetches'), ['Code name']);
});

test('titles: each warning says what to do instead', () => {
  const [w] = titleWarnings('Fix the drawer (B10, B12)');
  assert.equal(w.quirk, 'Spec code');
  assert.match(w.why, /B10, B12: cite the rule in Acceptance/);
});
