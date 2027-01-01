// node --test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DESIGN_RULES, checkDesign } from '../lib/design.ts';

const here = dirname(fileURLToPath(import.meta.url));
const GOOD = readFileSync(join(here, 'fixtures', 'design.md'), 'utf8');

/** The fixture with each [from, to] replaced once; a from that isn't there is the test's mistake. */
function edit(...pairs) {
  return pairs.reduce((md, [from, to]) => {
    assert.ok(md.includes(from), `the fixture has no ${JSON.stringify(from)}`);
    return md.replace(from, to);
  }, GOOD);
}
const problems = (md) => checkDesign(md).problems.map((p) => `${p.rule} | ${p.where} | ${p.why}`);

test('design: a complete design has no problems', () => {
  assert.deepEqual(checkDesign(GOOD), { problems: [], warnings: [] });
});

test('design: an entry without a section it needs is named, with the section', () => {
  const md = edit(["#### Not in this item\n\nA note's page (item 3).\n\n", ''], ['#### Scope\n\n- `NotePage.view.tsx`, registered as a page.\n\n', '']);
  assert.deepEqual(problems(md), [
    'Section missing | 2. Show the notes list | no "#### Not in this item"',
    'Section missing | 3. Open a note on its own page | no "#### Scope"',
  ]);
});

test('design: a section heading with nothing under it is empty, and so is a Design holding only its Fan-out line', () => {
  const md = edit(['#### Not in this item\n\nEditing a note.\n\n', '#### Not in this item\n\n'], ['App rule 5.\n\n', '']);
  assert.deepEqual(problems(md), [
    'Section empty | 3. Open a note on its own page | "#### Not in this item" has nothing under it',
    'Section empty | 3. Open a note on its own page | "#### Design" has nothing under it but its Fan-out line',
  ]);
});

test('design: the Labels, Waits on and Contracts lines, the goal paragraph and the Fan-out line are each required', () => {
  const md = edit(
    ['Labels: area/api\n', ''],
    ['Waits on: 2\n', 'Waits on:\n'],
    ['When this merges the API keeps notes: `GET /notes` lists them and `POST /notes` adds one.\n\n', ''],
    ['Fan-out: 3 files.\n\n', ''],
  );
  assert.deepEqual(problems(md), [
    'Entry line missing | 1. Store notes in the API | no "Labels:" line',
    'No goal paragraph | 1. Store notes in the API | no paragraph saying what exists when it merges',
    'Entry line missing | 3. Open a note on its own page | "Waits on:" is empty',
    'No fan-out | 3. Open a note on its own page | no "Fan-out:" line',
  ]);
});

test('design: an entry takes one platform label, for work on that platform alone, or none', () => {
  // The fixture has both kinds that pass: entry 2 is for both platforms and lists none, entry 3 is for the web alone.
  const md = edit(['Labels: area/app\n', 'Labels: area/app, platform/ios, platform/web\n']);
  assert.deepEqual(problems(md), [
    'Two platform labels | 2. Show the notes list | "Labels:" lists platform/ios and platform/web: a platform label is for work on that platform alone, so work on more than one takes none',
  ]);
  assert.deepEqual(problems(edit(['Labels: area/app, platform/web\n', 'Labels: area/app, platform/web, platform/web\n'])), [], 'one platform named twice is one platform');
});

test('design: an entry may name only the contracts the design has', () => {
  const md = edit(['Contracts: Note, Notes list model', 'Contracts: Note, `Notes page model`.']);
  assert.deepEqual(problems(md), ['Unknown contract | 2. Show the notes list | names "Notes page model", which is not a heading under Contracts']);
});

test('design: contracts are matched as a reader would: semicolons separate them too, and backticks, case and a comma inside a heading don\'t matter', () => {
  const md = edit(
    ['### Note\n', '### Note (`app/src/notes/types.ts`)\n'],
    ['### Notes list model\n', '### Notes list, the model\n'],
    ['Contracts: Note, Notes list model', 'Contracts: note (app/src/notes/types.ts); Notes list, the model.'],
    ['Contracts: Note\n', 'Contracts: Note (`app/src/notes/types.ts`)\n'],
  );
  assert.deepEqual(problems(md), []);
});

test('design: an entry waits only on earlier entries; work item keys are anyone\'s', () => {
  const md = edit(['Waits on: 1, COU-12', 'Waits on: 3, COU-12'], ['Waits on: 2\n', 'Waits on: 7\n']);
  assert.deepEqual(problems(md), [
    'Waits on a later entry | 2. Show the notes list | waits on 3, which is not an earlier entry',
    'Waits on a later entry | 3. Open a note on its own page | waits on 7, which is not an earlier entry',
  ]);
});

test('design: an entry left to be cut later is an open split, in the entry or in Decisions', () => {
  const md = edit(
    ['When this merges choosing a note opens its page.', 'When this merges choosing a note opens its page. If this is more than a day, split it.'],
    ['## Decisions\n\nNone.', '## Decisions\n\n- **Item 2 holds two parts**; it may be filed as two if a builder finds it over a day.'],
  );
  assert.deepEqual(problems(md), [
    'Open split | 3. Open a note on its own page | "If this is more than a day": cut it into entries now, or keep it whole and say so',
    'Open split | Decisions | "may be filed as two": cut it into entries now, or keep it whole and say so',
  ]);
});

test('design: the plan card\'s range of pull requests may say a package could split, since that is what the range is for', () => {
  assert.deepEqual(problems(edit(['| Pull requests expected | 3 (3 to 4) |', '| Pull requests expected | 3 (3 to 4): 2 may split in two |'])), []);
});

test('design: the plan card has its seven rows, and its count of packages is the number of entries', () => {
  const md = edit(['| Widest fan-out | 2, the notes list: 6 files |\n', ''], ['| Packages | 3,', '| Packages | 4,']);
  assert.deepEqual(problems(md), [
    'Plan card row missing | Plan card | no "Widest fan-out" row',
    'Package count | Plan card | says 4 packages; the issue sequence has 3 entries',
  ]);
});

test('design: only a Ready design is handed on', () => {
  assert.deepEqual(problems(edit(['status: Ready', 'status: Draft'])), ['Not ready | frontmatter | status is Draft, not Ready']);
  assert.deepEqual(problems(edit(['status: Ready\n', ''])), ['Not ready | frontmatter | no "status: Ready"']);
});

test('design: entries are numbered from 1, in order', () => {
  assert.deepEqual(problems(edit(['### 3. Open a note', '### 4. Open a note'])), [
    'Entry number | 4. Open a note on its own page | is entry 3 of the sequence: number the entries 1 to 3 in order',
  ]);
  assert.deepEqual(problems(edit(['### 3. Open a note', '### Open a note'])), [
    'Entry number | Open a note on its own page | starts "### <n>. <title>" with no number',
  ]);
});

test('design: a design with no proposed issue sequence has nothing to file', () => {
  const md = GOOD.slice(0, GOOD.indexOf('## Proposed issue sequence')) + GOOD.slice(GOOD.indexOf('## Tests'));
  assert.deepEqual(problems(md), ['No entries | Proposed issue sequence | no "## Proposed issue sequence" with "### 1. <title>" entries']);
});

test('design: a heading inside a code block is not a heading', () => {
  const md = edit(
    ['## Shared pieces', '```md\n### Fake contract\n```\n\n## Shared pieces'],
    ['#### Verify\n\nA screen test of the page.', '```md\n#### Verify\n```\n\nA screen test of the page.'],
    ['Contracts: none', 'Contracts: Fake contract'],
  );
  assert.deepEqual(problems(md), [
    'Unknown contract | 3. Open a note on its own page | names "Fake contract", which is not a heading under Contracts',
    'Section missing | 3. Open a note on its own page | no "#### Verify"',
  ]);
});

test('design: a title that reads poorly is a warning, since a pm tick files entries as written', () => {
  const out = checkDesign(edit(['### 3. Open a note on its own page', '### 3. Notes: a note\'s page']));
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.warnings.map((w) => `${w.where} | ${w.quirk}`), ["3. Notes: a note's page | Breadcrumb prefix", "3. Notes: a note's page | Fragment"]);
});

test('design: a check on the deployed app that changes no files must run after the project merges', () => {
  const deployed = ['Fan-out: 3 files.', 'Fan-out: none. On pre.couchy.ai, run it once.'];
  assert.deepEqual(problems(edit(deployed)), [
    'Deployed check inside the project | 3. Open a note on its own page | checks the deployed app and changes no files: give it "Runs: after the project merges", so it waits for the project\'s merge instead of holding it',
  ]);
  const after = ['Waits on: 2\nContracts: none', 'Waits on: 2\nContracts: none\nRuns: after the project merges'];
  assert.deepEqual(problems(edit(deployed, after)), []);
  assert.deepEqual(problems(edit(['Waits on: 2\nContracts: none', 'Waits on: 2\nContracts: none\nRuns: later'])), [
    'Runs line | 3. Open a note on its own page | "Runs: later": the only value is "after the project merges"',
  ]);
});

test('design: every rule has a name and a check', () => {
  for (const r of DESIGN_RULES) assert.ok(r.name && typeof r.check === 'function', JSON.stringify(r));
  assert.equal(new Set(DESIGN_RULES.map((r) => r.name)).size, DESIGN_RULES.length);
});

test('design.ts check: exit 0 and "ready" for a complete design; exit 1 and each problem for one that is not', () => {
  const script = join(here, '..', 'design.ts');
  const ok = spawnSync(process.execPath, [script, 'check', join(here, 'fixtures', 'design.md')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /ready to hand on: 3 entries/);
  const dir = mkdtempSync(join(tmpdir(), 'design-'));
  const bad = join(dir, 'tech-design.md');
  writeFileSync(bad, edit(["#### Not in this item\n\nA note's page (item 3).\n\n", '']));
  const no = spawnSync(process.execPath, [script, 'check', bad], { encoding: 'utf8' });
  assert.equal(no.status, 1);
  assert.match(no.stdout, /- 2\. Show the notes list: no "#### Not in this item"/);
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
});
