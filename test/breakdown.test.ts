// node --test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BreakdownUsage, breakdownCommand, titled } from '../lib/breakdown.ts';
import type { Untyped } from './untyped.ts';

const DESIGN = readFileSync(new URL('fixtures/design.md', import.meta.url), 'utf8');

/** A work item's tracker, in memory: one item and what the commands did to it. */
function fakeClient(item, { comments = [], attachments = [], files = {}, others = [], blocking = {}, activeCycle = true }: Untyped = {}) {
  const log = [];
  const labels = () => item.labels.map((l) => l.name);
  const known = () => [item, ...others];
  return {
    log,
    item,
    files,
    made: [],
    issue: async (key) => structuredClone(known().find((i) => i.key === key) ?? null),
    openIssues: async () => structuredClone(known()),
    blocking: async (i) => blocking[i.key] ?? [],
    setStage: async (key, stage) => { log.push(`stage ${key} ${stage}`); return stage; },
    comments: async () => comments,
    subIssues: async () => ['COU-9'],
    seen: (k) => (k === 'COU-9' ? { title: 'Child', stage: 'completed' } : null),
    blockers: async () => ['COU-2'],
    attachments: async () => attachments,
    attachmentUrl: async (key, id) => `https://uploads.linear.app/w/${id}/`,
    download: async (url) => ({ type: url.endsWith('/a1/') ? 'image/png' : 'image/jpeg', bytes: Buffer.from(url) }),
    comment: async (key, md) => log.push(`comment ${md.split('\n')[0]}`),
    editIssue: async (key, { body, title }) => { log.push(`describe ${body}${title ? ` as ${title}` : ''}`); },
    addLabel: async (key, name) => { log.push(`add ${name}`); if (!labels().includes(name)) item.labels.push({ name }); },
    removeLabel: async (key, name) => { log.push(`remove ${name}`); item.labels = item.labels.filter((l) => l.name !== name); },
    createIssue: async function (title, body, ls, opts) {
      this.made.push({ title, body, labels: ls, ...opts });
      log.push(`create ${title}`);
      const key = `COU-${49 + this.made.length}`;
      // The tracker knows what it made, as Linear does.
      if (!others.some((o) => o.key === key)) others.push({ key, number: key, id: key, title, body, labels: ls.map((name) => ({ name })), parent: opts.parent ?? null, stage: opts.stage ?? 'backlog', project: opts.project ?? null });
      // In the team's current cycle when asked (`sprint`), if the team has one.
      return { key, html_url: 'u', sprint: Boolean(opts.cycle) || Boolean(opts.sprint && activeCycle) };
    },
    relate: async (key, kind, keys) => log.push(`relate ${key} ${kind} ${keys}`),
    attach: async (key, f) => { log.push(`attach ${f.name} ${f.type} ${f.bytes.length}`); return { id: 'x', name: f.name }; },
  };
}
const item = (labels = ['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1'], extra = {}) => ({
  key: 'COU-7', number: 'COU-7', title: 'Add the seventh thing', html_url: 'https://linear.app/couchy/issue/COU-7/seven', stage: 'backlog', priority: 'high',
  labels: labels.map((name) => ({ name })), parent: null, body: 'Old text.\n\n![Board](https://uploads.linear.app/w/b.png)', ...extra,
});
const me = 'claude-task-breakdown-1';
const run = (cmd, args, client, more = {}): Promise<Untyped> => breakdownCommand(cmd, args, { client, me, readFile: (f) => client.files[f], ...more });

test('show: the work item as Markdown, with its comments, children, blockers and attachments', async () => {
  const c = fakeClient(item(), { comments: [{ created_at: 't', body: 'Make it **smaller**.' }], attachments: [{ id: 'a1', name: 'board.png' }] });
  const out = await run('show', ['COU-7'], c);
  assert.equal(out.description, 'Old text.\n\n![Board](https://uploads.linear.app/w/b.png)');
  assert.deepEqual(out.comments, [{ at: 't', text: 'Make it **smaller**.' }]);
  assert.deepEqual(out.children, [{ key: 'COU-9', title: 'Child', stage: 'completed' }]);
  assert.deepEqual([out.blockers, out.attachments.map((a) => a.name)], [['COU-2'], ['board.png']]);
});

test('show: a sub-issue names its parent by key', async () => {
  const c = fakeClient(item(undefined, { parent: 'i3' }), { others: [{ ...item([]), key: 'COU-3', number: 'COU-3', id: 'i3' }] });
  assert.equal((await run('show', ['COU-7'], c)).parent, 'COU-3');
});

test('images: every image the description shows and every attachment, saved where the agent can read them', async () => {
  const c = fakeClient(item(), { attachments: [{ id: 'a1', name: 'wire frame.png' }] });
  const written = [];
  const out = await run('images', ['COU-7'], c, { dir: '/tmp/t', mkdir: () => {}, writeFile: (p) => written.push(p) });
  assert.deepEqual(out.files.map((f) => f.path), ['/tmp/t/swarm-images/COU-7/01-b.png', '/tmp/t/swarm-images/COU-7/02-wire-frame.png']);
  assert.deepEqual(written, out.files.map((f) => f.path));
});

test('images: a comment\'s screenshots too, named by their alt text, each image once', async () => {
  const shot = 'https://uploads.linear.app/w/fa61?signature=x';
  const c = fakeClient(item(), {
    comments: [
      { created_at: '2026-11-19T00:17:34Z', body: `QA failed: criterion 1.\n\n![image.png](${shot})` },
      { created_at: '2026-11-19T01:00:00Z', body: `Same again: ![image.png](${shot})` },
      { created_at: '2026-11-19T02:00:00Z', body: 'No picture.' },
    ],
  });
  const out = await run('images', ['COU-7'], c, { dir: '/tmp/t', mkdir: () => {}, writeFile: () => {} });
  assert.deepEqual(out.files.map((f) => [f.source, f.path]), [
    ['description', '/tmp/t/swarm-images/COU-7/01-b.png'],
    ['comment 2026-11-19T00:17:34Z', '/tmp/t/swarm-images/COU-7/02-image.png'],
  ]);
});

test('changes need the lock; describe keeps the old description in a comment', async () => {
  const unlocked = fakeClient(item(['swarm/task-breakdown']), { files: { 'd.md': 'New.' } });
  await assert.rejects(run('describe', ['COU-7', 'd.md'], unlocked), (e) => e instanceof BreakdownUsage && /claim it first/.test(e.message));
  const c = fakeClient(item(), { files: { 'd.md': '### Scope\n\n- New.' } });
  assert.deepEqual(await run('describe', ['COU-7', 'd.md'], c), { key: 'COU-7', described: true });
  assert.deepEqual(c.log, ['comment The description before claude-task-breakdown-1 rewrote it:', 'describe ### Scope\n\n- New.']);
});

test('describe: --title renames the item too, for one rewritten as its last slice', async () => {
  const c = fakeClient(item(), { files: { 'd.md': '### Scope\n\n- The last part.' } });
  await run('describe', ['COU-7', 'd.md', '--title=Add the last part of the seventh thing'], c);
  assert.equal(c.log.at(-1), 'describe ### Scope\n\n- The last part. as Add the last part of the seventh thing');
});

test('create and describe stop before writing a title that reads poorly, unless --keep-title', async () => {
  const c = fakeClient(item(), { files: { 's.md': '# App: the drawer stays open (B10)\n\nBody.', 'd.md': 'New.' } });
  await assert.rejects(run('create', ['COU-7', 's.md'], c), (e) => e instanceof BreakdownUsage
    && /Breadcrumb prefix/.test(e.message) && /Spec code: B10/.test(e.message) && /--keep-title/.test(e.message));
  await assert.rejects(run('describe', ['COU-7', 'd.md', '--title=Sessions: none'], c), BreakdownUsage);
  assert.deepEqual(c.log, [], 'nothing is written');
  const out = await run('create', ['COU-7', 's.md', '--keep-title'], c);
  assert.equal(out.title, 'App: the drawer stays open (B10)');
});

test('describe without --title says when the old title reads poorly', async () => {
  const c = fakeClient(item(undefined, { title: 'Sessions mode: cards (C18)' }), { files: { 'd.md': 'New.' } });
  const out = await run('describe', ['COU-7', 'd.md'], c);
  assert.deepEqual(out.titleWarnings.map((w) => w.quirk), ['Breadcrumb prefix', 'Spec code', 'Fragment']);
  assert.match(out.then, /run describe again with --title/);
});

const SPLIT = ['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1', 'swarm/focus', 'swarm/needs/ios-sim', 'platform/web', 'area/app', 'repo/couchy-agent'];

test('create: a slice is a sibling, not a child, with the item\'s product labels, focus, needs, project, priority and sprint', async () => {
  assert.deepEqual(titled('# Slice one\n\nBody.'), { title: 'Slice one', body: 'Body.' });
  assert.throws(() => titled('No heading'), BreakdownUsage);
  const c = fakeClient(item(SPLIT, { project: 'p1', cycle: 'cy1', sprint: true }), { files: { 's.md': '# Add slice one\n\n### Scope\n\n- this' } });
  const out = await run('create', ['COU-7', 's.md'], c);
  assert.deepEqual(c.made, [{
    title: 'Add slice one', body: '### Scope\n\n- this',
    labels: ['swarm/focus', 'swarm/needs/ios-sim', 'platform/web', 'area/app', 'repo/couchy-agent'],
    priority: 'high', project: 'p1', cycle: 'cy1',
  }]);
  assert.deepEqual([out.from, out.created, out.url], ['COU-7', 'COU-50', 'u']);
  assert.equal('parent' in out, false);
});

test('create: --labels adds, takes the place of the item\'s label in the same group, and drops one with a minus; swarm labels are not the agent\'s to add; --priority wins', async () => {
  // In an earlier cycle, not the sprint: the slice goes in none.
  const c = fakeClient(item(SPLIT, { project: null, cycle: 'cy0', sprint: false }), { files: { 's.md': '# Add the API slice\n\nBody.' } });
  const out = await run('create', ['COU-7', 's.md', '--labels=area/api,-platform/web,-swarm/needs/ios-sim,swarm/hold', '--blocked-by=COU-2,COU-3', '--priority=low'], c);
  assert.deepEqual(c.made[0].labels, ['swarm/focus', 'repo/couchy-agent', 'area/api']);
  assert.deepEqual([c.made[0].priority, c.made[0].project, c.made[0].cycle], ['low', null, null]);
  assert.deepEqual(out.labels, c.made[0].labels);
  assert.deepEqual(c.log, ['create Add the API slice', 'relate COU-50 blocked_by COU-2,COU-3']);
});

test('labels: product labels only; attach: known file types', async () => {
  const c = fakeClient(item(), { files: { 'b.png': Buffer.from('png!'), 'x.exe': Buffer.from('') } });
  assert.deepEqual(await run('labels', ['COU-7', '+platform/web', '-area/api'], c), { key: 'COU-7', added: ['platform/web'], removed: ['area/api'] });
  await assert.rejects(run('labels', ['COU-7', '-swarm/task-breakdown'], c), /own commands/);
  assert.deepEqual(await run('attach', ['COU-7', 'b.png'], c), { key: 'COU-7', attached: ['b.png'] });
  await assert.rejects(run('attach', ['COU-7', 'x.exe'], c), /attach takes/);
  assert.deepEqual(c.log, ['remove area/api', 'add platform/web', 'attach b.png image/png 4'], 'removals first, so a one-label group can swap');
});

test('submit: the summary, then the request and the lock come off', async () => {
  const c = fakeClient(item(['swarm/design', 'swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1', 'platform/web']));
  await assert.rejects(run('submit', ['COU-7'], c), /Usage/);
  assert.deepEqual(await run('submit', ['COU-7', 'Spec in getcouchy/couchy-design#40.'], c), { key: 'COU-7', submitted: true, released: ['COU-7'] });
  assert.deepEqual(c.log, ['comment Spec in getcouchy/couchy-design#40.', 'remove swarm/task-breakdown', 'remove swarm/design', 'remove swarm/agent/claude-task-breakdown-1']);
  assert.deepEqual(c.item.labels.map((l) => l.name), ['platform/web']);
});

test('submit: a technical design keeps its label and waits in Review until its PR merges', async () => {
  const c = fakeClient(item(['swarm/tech-design', 'swarm/agent/claude-task-breakdown-1', 'area/app'], { stage: 'unstarted' }), { files: { 'td.md': DESIGN } });
  assert.deepEqual(await run('submit', ['COU-7', 'Design in getcouchy/couchy-design#154.', '--design=td.md'], c), { key: 'COU-7', submitted: true, stage: 'qa', released: ['COU-7'] });
  assert.deepEqual(c.log, ['comment Design in getcouchy/couchy-design#154.', 'stage COU-7 qa', 'remove swarm/agent/claude-task-breakdown-1'], 'in Review before the lock comes off, so no other architect tick takes it');
  assert.deepEqual(c.item.labels.map((l) => l.name), ['swarm/tech-design', 'area/app']);
  const merged = fakeClient(item(['swarm/tech-design', 'swarm/agent/claude-task-breakdown-1'], { stage: 'completed', state: 'closed' }), { files: { 'td.md': DESIGN } });
  assert.equal((await run('submit', ['COU-7', 'Design.', '--design=td.md'], merged)).stage, 'completed', 'a design the owner has merged already stays Done');
  assert.ok(!merged.log.some((l) => l.startsWith('stage')));
});

test('submit: a technical design names the file its pull request adds, and that file is read', async () => {
  const c = fakeClient(item(['swarm/tech-design', 'swarm/agent/claude-task-breakdown-1'], { stage: 'unstarted' }), { files: { 'td.md': DESIGN } });
  await assert.rejects(run('submit', ['COU-7', 'Design in getcouchy/couchy-design#154.'], c), (e) => e instanceof BreakdownUsage && /--design=<path to tech-design\.md>/.test(e.message));
  await assert.rejects(run('submit', ['COU-7', 'Design.', '--design=gone.md'], c), (e) => e instanceof BreakdownUsage && /gone\.md: can't read it/.test(e.message));
  assert.deepEqual(c.log, []);
});

test('submit: a technical design a pm tick could not file as written stops before anything changes, naming each problem', async () => {
  const broken = DESIGN.replace("#### Not in this item\n\nA note's page (item 3).\n\n", '').replace('Contracts: none', 'Contracts: Note page');
  const c = fakeClient(item(['swarm/tech-design', 'swarm/agent/claude-task-breakdown-1'], { stage: 'unstarted' }), { files: { 'td.md': broken } });
  await assert.rejects(run('submit', ['COU-7', 'Design.', '--design=td.md'], c), (e) => e instanceof BreakdownUsage
    && /td\.md is not ready to hand on/.test(e.message)
    && /- 2\. Show the notes list: no "#### Not in this item"/.test(e.message)
    && /- 3\. Open a note on its own page: names "Note page", which is not a heading under Contracts/.test(e.message)
    && /push the fix to the same pull request, then submit again/.test(e.message));
  assert.deepEqual(c.log, [], 'no comment, no Review, and the lock stays on');
});

test('create: a slice of an item with no labels of its own has none, like one a technical design asks for', async () => {
  const c = fakeClient(item(['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1']), { files: { 's.md': '# Add a slice\n\nBody.' } });
  await run('create', ['COU-7', 's.md'], c);
  assert.deepEqual(c.made[0].labels, []);
});

test('create: a label the tracker has retired stays behind', async () => {
  const from = item(['swarm/agent/claude-task-breakdown-1', 'platform/web', 'area/app']);
  (from.labels.find((l) => l.name === 'area/app') as Untyped).retired = true;
  const c = fakeClient(from, { files: { 's.md': '# Add a slice\n\nBody.' } });
  await run('create', ['COU-7', 's.md'], c);
  assert.deepEqual(c.made[0].labels, ['platform/web']);
});

test('submit --replaced-by: what waited on the item waits on its last slices, then the item is closed', async () => {
  const other = (key, body = '') => ({ ...item([]), key, number: key, id: key, title: key, body });
  const c = fakeClient(item(['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1', 'platform/web'], { id: 'COU-7' }), {
    // COU-71 names it in its description only. COU-51 waits on COU-50 and COU-53 on COU-52 (in its description
    // only), so COU-51 and COU-53 are the last slices.
    others: [other('COU-50'), other('COU-51'), other('COU-52'), other('COU-53', 'Blocked by COU-52.'), other('COU-70'), other('COU-71', 'Blocked by COU-7.'), other('COU-72', 'Blocked by COU-3.')],
    blocking: { 'COU-7': ['COU-70', 'COU-50'], 'COU-50': ['COU-51'] },
  });
  const out = await run('submit', ['COU-7', 'Four slices.', '--replaced-by=COU-50,COU-51,COU-52,COU-53'], c);
  assert.deepEqual(c.log, [
    'relate COU-70 blocked_by COU-51,COU-53',
    'relate COU-71 blocked_by COU-51,COU-53',
    'comment Four slices.',
    'remove swarm/task-breakdown',
    'remove swarm/agent/claude-task-breakdown-1',
    'stage COU-7 cancelled',
  ], 'the relations move before the item closes, so nothing is free to start in between');
  assert.deepEqual(out, {
    key: 'COU-7', submitted: true, closed: true, replacedBy: ['COU-50', 'COU-51', 'COU-52', 'COU-53'],
    waiting: ['COU-70', 'COU-71'], waitOn: ['COU-51', 'COU-53'], released: ['COU-7'],
  });
});

test('submit --filed: a "Task breakdown" item is Done with its label; what waited on it waits on the last of the work it filed', async () => {
  const other = (key, body = '') => ({ ...item([]), key, number: key, id: key, title: key, body });
  const c = fakeClient(item(['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1'], { id: 'COU-7' }), {
    others: [other('COU-50'), other('COU-51', 'Blocked by COU-50.'), other('COU-70')], blocking: { 'COU-7': ['COU-70'] },
  });
  const out = await run('submit', ['COU-7', 'Two packages.', '--filed=COU-50,COU-51'], c);
  assert.deepEqual(c.log, ['relate COU-70 blocked_by COU-51', 'comment Two packages.', 'stage COU-7 completed', 'remove swarm/agent/claude-task-breakdown-1'], 'Done before the lock comes off, so nothing is filed twice');
  assert.deepEqual(c.item.labels.map((l) => l.name), ['swarm/task-breakdown']);
  assert.deepEqual(out, { key: 'COU-7', submitted: true, closed: true, filed: ['COU-50', 'COU-51'], waiting: ['COU-70'], waitOn: ['COU-51'], released: ['COU-7'] });
});

test('submit --replaced-by: a key that is no work item stops it before anything changes', async () => {
  const c = fakeClient(item());
  await assert.rejects(run('submit', ['COU-7', 'Two slices.', '--replaced-by=COU-50,COU-99'], c), (e) => e instanceof BreakdownUsage && /COU-50, COU-99: no such work item/.test(e.message));
  assert.deepEqual(c.log, []);
});

const BUILDING = ['swarm/agent/claude-task-breakdown-1', 'swarm/focus', 'swarm/qa', 'area/app'];

test('create --sub: a part of the item being built is its sub-issue, with its labels but not its QA', async () => {
  const c = fakeClient(item(BUILDING, { stage: 'started', project: 'p1', cycle: 'cy1', sprint: true }), { files: { 's.md': '# Add part one\n\nBody.' } });
  const out = await run('create', ['COU-7', 's.md', '--sub', '--blocked-by=COU-2'], c);
  assert.deepEqual(c.made, [{ title: 'Add part one', body: 'Body.', labels: ['swarm/focus', 'area/app'], parent: 'COU-7', priority: 'high', project: 'p1', cycle: 'cy1' }]);
  assert.equal(out.parent, 'COU-7');
  assert.deepEqual(c.log, ['create Add part one', 'relate COU-50 blocked_by COU-2'], 'it stays in Backlog until submit --split');
});

test('create --ready: work an approved item waits on goes to Todo, in its project and sprint', async () => {
  const c = fakeClient(item(BUILDING, { stage: 'started', project: 'p1', cycle: 'cy1', sprint: true }), { files: { 's.md': '# Fix the queue staying stuck\n\nBody.' } });
  const out = await run('create', ['COU-7', 's.md', '--ready'], c);
  assert.deepEqual([c.made[0].project, c.made[0].cycle, 'parent' in c.made[0]], ['p1', 'cy1', false]);
  assert.deepEqual(c.log, ['create Fix the queue staying stuck', 'stage COU-50 unstarted']);
  assert.match(out.then, /blocked-by COU-7 COU-50/);
});

test('create: other work found on an approved item waits in Backlog, outside its project and sprint', async () => {
  const c = fakeClient(item(BUILDING, { stage: 'started', project: 'p1', cycle: 'cy1', sprint: true }), { files: { 's.md': '# Add a nicer error\n\nBody.' } });
  await run('create', ['COU-7', 's.md'], c);
  assert.deepEqual([c.made[0].project, c.made[0].cycle], [null, null]);
  assert.deepEqual(c.log, ['create Add a nicer error']);
});

test('create --ready: only from approved work, never for a slice or a part', async () => {
  for (const [labels, stage, extra] of [[BUILDING, 'backlog', []], [SPLIT, 'unstarted', []], [BUILDING, 'started', ['--sub']]] as [string[], string, string[]][]) {
    const c = fakeClient(item(labels, { stage }), { files: { 's.md': '# Add a thing\n\nBody.' } });
    await assert.rejects(run('create', ['COU-7', 's.md', '--ready', ...extra], c), BreakdownUsage);
    assert.deepEqual(c.log, []);
  }
});

test('create --qa-feedback: what a ui-review found goes to Todo in the sprint, labelled, related to the item, without its focus or verdict', async () => {
  const walked = ['swarm/agent/ui-1', 'swarm/focus', 'swarm/qa', 'qa-verdict/fail', 'platform/web', 'area/app'];
  const c = fakeClient(item(walked, { stage: 'qa', project: 'p1', cycle: 'cy0', sprint: false }), { files: { 's.md': '# Fix a refused load leaving its file ticked\n\nBody.' } });
  const out = await run('create', ['COU-7', 's.md', '--qa-feedback'], c, { me: 'ui-1' });
  assert.deepEqual(c.made, [{ title: 'Fix a refused load leaving its file ticked', body: 'Body.', labels: ['platform/web', 'area/app', 'swarm/qa-feedback'], priority: 'high', project: 'p1', sprint: true, stage: 'unstarted' }]);
  assert.deepEqual(c.log, ['create Fix a refused load leaving its file ticked', 'relate COU-50 relates_to COU-7']);
  assert.equal(out.created, 'COU-50');
  const building = fakeClient(item(['swarm/agent/ui-1'], { stage: 'started' }), { files: { 's.md': '# Add one\n\nBody.' } });
  await assert.rejects(run('create', ['COU-7', 's.md', '--qa-feedback'], building, { me: 'ui-1' }), BreakdownUsage);
});

test('create --sub and submit --split: only work the owner approved is split, and never a task-breakdown tick\'s item', async () => {
  const part = { ...item([]), key: 'COU-50', number: 'COU-50', id: 'COU-50', parent: 'i7' };
  for (const [labels, stage] of [[BUILDING, 'backlog'], [BUILDING, 'needs-human'], [[...BUILDING, 'swarm/task-breakdown'], 'unstarted']]) {
    const c = fakeClient(item(labels as string[], { id: 'i7', stage }), { files: { 's.md': '# Add a part\n\nBody.' }, others: [part] });
    await assert.rejects(run('create', ['COU-7', 's.md', '--sub'], c), BreakdownUsage);
    await assert.rejects(run('submit', ['COU-7', 'Two parts.', '--split=COU-50'], c), BreakdownUsage);
    assert.deepEqual(c.log, []);
  }
});

test('submit --split: the parts go to Todo together, the item says what they are and its lock comes off', async () => {
  const part = (key, extra = {}) => ({ ...item([]), key, number: key, id: key, title: `Part ${key}`, parent: 'i7', ...extra });
  const c = fakeClient(item(BUILDING, { id: 'i7', stage: 'started' }), { others: [part('COU-50'), part('COU-51'), part('COU-52', { stage: 'started' })] });
  const out = await run('submit', ['COU-7', 'Cut by folder.', '--split=COU-50,COU-51,COU-52'], c);
  assert.deepEqual(c.log, ['comment Cut by folder.', 'stage COU-50 unstarted', 'stage COU-51 unstarted', 'remove swarm/agent/claude-task-breakdown-1'], 'one already under way is left where it is');
  assert.deepEqual([out.split, out.released], [['COU-50', 'COU-51', 'COU-52'], ['COU-7']]);
  assert.deepEqual(c.item.labels.map((l) => l.name), ['swarm/focus', 'swarm/qa', 'area/app']);
});

test('create --sub made again: the part already in Backlog is given what it lacks, not made twice', async () => {
  const c = fakeClient(item(BUILDING, { stage: 'started', project: 'p1' }), { files: { 'a.md': '# Add part one\n\nBody.', 'b.md': '# Add part one\n\nBody, sharper.' } });
  const first = await run('create', ['COU-7', 'a.md', '--sub'], c);
  c.log.length = 0;
  const again = await run('create', ['COU-7', 'b.md', '--sub', '--blocked-by=COU-2,COU-3'], c);
  assert.deepEqual([again.created, again.reused, c.made.length], [first.created, true, 1]);
  assert.deepEqual(c.log, ['describe Body, sharper.', 'relate COU-50 blocked_by COU-3'], 'a new body, and only the blocker it lacked');
  const other = await run('create', ['COU-7', 'a.md'], c);
  assert.equal(other.reused, undefined, 'found work, no part: made as before');
});

test('submit --split: a part left in Backlog that it does not list stops it; --drop cancels one made by mistake', async () => {
  const part = (key, extra = {}) => ({ ...item([]), key, number: key, id: key, title: `Part ${key}`, parent: 'i7', ...extra });
  const parts = () => [part('COU-50'), part('COU-51'), part('COU-53', { title: 'Part COU-50' })];
  const c = fakeClient(item(BUILDING, { id: 'i7', stage: 'started' }), { others: parts() });
  await assert.rejects(run('submit', ['COU-7', 'Parts.', '--split=COU-50,COU-51'], c), (e) => e instanceof BreakdownUsage && /COU-53 \("Part COU-50"\): a part of COU-7 in Backlog that --split leaves out[^]*--drop=COU-53/.test(e.message));
  await assert.rejects(run('submit', ['COU-7', 'Parts.', '--split=COU-50,COU-51', '--drop=COU-51,COU-53'], c), /--drop=COU-51: --drop takes only parts/);
  assert.deepEqual(c.log, [], 'nothing changes');
  const out = await run('submit', ['COU-7', 'Parts.', '--split=COU-50,COU-51', '--drop=COU-53'], c);
  assert.deepEqual(c.log.slice(0, 3), ['comment Made by mistake while COU-7 was split; its parts are COU-50, COU-51.', 'stage COU-53 cancelled', 'comment Parts.']);
  assert.deepEqual(out.dropped, ['COU-53']);
});

test('submit --split: a key that is not a sub-issue of the item stops it before anything changes', async () => {
  const other = { ...item([]), key: 'COU-50', number: 'COU-50', id: 'COU-50', parent: 'i8' };
  const c = fakeClient(item(BUILDING, { id: 'i7', stage: 'started' }), { others: [other] });
  await assert.rejects(run('submit', ['COU-7', 'Parts.', '--split=COU-50,COU-99'], c), (e) => e instanceof BreakdownUsage && /COU-50, COU-99: not a sub-issue of COU-7/.test(e.message));
  await assert.rejects(run('submit', ['COU-7', 'Parts.', '--split='], c), BreakdownUsage);
  assert.deepEqual(c.log, []);
});

// A "Task breakdown" item as couchy-design's hand-off files it, and the "Technical design" item it names.
const BREAKDOWN_BODY = 'File the proposed issue sequence of `features/notes/tech-design.md`, merged at abc1234. Technical design: COU-3.';
const breakdown = (extra = {}) => item(['swarm/task-breakdown', 'swarm/agent/claude-task-breakdown-1'], { stage: 'unstarted', project: 'p1', body: BREAKDOWN_BODY, ...extra });
const techDesign = (extra = {}) => ({ ...item(['swarm/tech-design', 'area/app']), key: 'COU-3', number: 'COU-3', title: 'Technical design: notes', stage: 'qa', body: 'features/notes/spec.md', ...extra });
const DESIGN_PATH = '../couchy-design/features/notes/tech-design.md';

test('return-design: the "Technical design" item goes back to the architect with what each entry lacks, and the breakdown waits in In Progress', async () => {
  const c = fakeClient(breakdown(), { others: [techDesign()] });
  const out = await run('return-design', ['COU-7', 'Entry 2: its acceptance check "Notes lists every note" is not in the spec.'], c);
  assert.deepEqual(out, { key: 'COU-7', returnedTo: 'COU-3', stage: 'started', released: ['COU-7'] });
  assert.deepEqual(c.log, [
    'comment A pm tick could not file this design\'s entries as written (COU-7):',
    'stage COU-3 unstarted',
    'comment Sent back to the architect on COU-3:',
    'stage COU-7 started',
    'remove swarm/agent/claude-task-breakdown-1',
  ], 'the architect takes it from Todo; the merge of the fix moves this item back to Todo');
});

test('return-design: --design-item names the "Technical design" item when the description does not, and it must be one', async () => {
  const c = fakeClient(breakdown({ body: 'File the design.' }), { others: [techDesign(), { ...item(['area/app']), key: 'COU-4', number: 'COU-4' }] });
  await assert.rejects(run('return-design', ['COU-7', 'Entry 2 lacks Scope.'], c), (e) => e instanceof BreakdownUsage && /--design-item=<key>/.test(e.message));
  await assert.rejects(run('return-design', ['COU-7', 'Entry 2 lacks Scope.', '--design-item=COU-4'], c), (e) => e instanceof BreakdownUsage && /COU-4 is not a technical design/.test(e.message));
  assert.equal((await run('return-design', ['COU-7', 'Entry 2 lacks Scope.', '--design-item=COU-3'], c)).returnedTo, 'COU-3');
});

test('return-design: only for a "Task breakdown" item the tick holds, with what to fix', async () => {
  await assert.rejects(run('return-design', ['COU-7', 'Entry 2.'], fakeClient(item(['swarm/task-breakdown']), { others: [techDesign()] })), /claim it first/);
  await assert.rejects(run('return-design', ['COU-7', 'Entry 2.'], fakeClient(item(['swarm/design', 'swarm/agent/claude-task-breakdown-1']), { others: [techDesign()] })), /only a "Task breakdown" item/);
  await assert.rejects(run('return-design', ['COU-7'], fakeClient(breakdown(), { others: [techDesign()] })), /Usage/);
});

test('file-design: each entry is filed as written, in order, with its labels, what it waits on, and its contracts pasted under Design', async () => {
  const c = fakeClient(breakdown(), { files: { [DESIGN_PATH]: DESIGN } });
  const out = await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], c);
  assert.deepEqual(c.made.map((m) => [m.title, m.labels, m.project, m.priority]), [
    ['Store notes in the API', ['area/api'], 'p1', 'high'],
    ['Show the notes list', ['area/app'], 'p1', 'high'],
    ['Open a note on its own page', ['area/app', 'platform/web'], 'p1', 'high'],
  ]);
  // The owner's merge of the design is the approval: each is in Todo, in the current cycle. One that waits on
  // something is made in Backlog and moved once its blockers are set, so no tick takes it between.
  assert.deepEqual(c.made.map((m) => [m.sprint, m.stage, m.cycle]), [[true, 'unstarted', undefined], [true, undefined, undefined], [true, undefined, undefined]]);
  const after = (a, b) => c.log.indexOf(a) > c.log.indexOf(b) && c.log.indexOf(b) >= 0;
  assert.ok(after('stage COU-51 unstarted', 'relate COU-51 blocked_by COU-50,COU-12') && after('stage COU-52 unstarted', 'relate COU-52 blocked_by COU-51'), c.log.join('\n'));
  assert.ok(!c.log.includes('stage COU-50 unstarted'), 'entry 1 is made in Todo');
  assert.equal(out.notes, undefined);
  const second = c.made[1].body;
  assert.ok(second.startsWith('When this merges Library has a Notes tab listing every note.\n\nTechnical design: `features/notes/tech-design.md` in getcouchy/couchy-design, entry 2. Spec: `features/notes/spec.md`.\n\n### Scope\n\n- `notesList.model.ts`'), second);
  assert.ok(!/^####? (Scope|Not in this item|Acceptance|Verify)$/m.test(second.replace(/^### /gm, '')), 'each section is a ### heading');
  assert.match(second, /### Design\n\nApp rules 7 and 8\.\n\nFan-out: 6 files[^\n]*\n\n#### Note\n\n```ts\n\/\/ app\/src\/notes\/types\.ts\nexport type Note = \{ id: string; text: string \};\n```\n\n#### Notes list model\n\n```ts\n[\s\S]*?```\n\n### Verify\n\nModel tests; simulator flow `notes\.yaml`\.$/);
  assert.ok(!/Labels:|Waits on:|Contracts:/.test(second), 'the lines under the title are for filing, not for the builder');
  assert.ok(c.log.includes('relate COU-51 blocked_by COU-50,COU-12') && c.log.includes('relate COU-52 blocked_by COU-51'), c.log.join('\n'));
  assert.ok(!c.log.some((l) => l.startsWith('relate COU-50')), 'entry 1 waits on nothing');
  assert.deepEqual(c.log.slice(-3), ['comment Filed the proposed issue sequence of `features/notes/tech-design.md`: 1 COU-50, 2 COU-51, 3 COU-52.', 'stage COU-7 completed', 'remove swarm/agent/claude-task-breakdown-1']);
  assert.deepEqual(out.entries, [
    { number: 1, key: 'COU-50', title: 'Store notes in the API', reused: false },
    { number: 2, key: 'COU-51', title: 'Show the notes list', reused: false },
    { number: 3, key: 'COU-52', title: 'Open a note on its own page', reused: false },
  ]);
  assert.deepEqual([out.submitted, out.closed, out.filed], [true, true, ['COU-50', 'COU-51', 'COU-52']]);
});

test('file-design: an entry a tick filed before it stopped is used again, not filed twice', async () => {
  const filed = { ...item([]), key: 'COU-60', number: 'COU-60', title: 'Store notes in the API', project: 'p1', stage: 'backlog' };
  const c = fakeClient(breakdown(), { files: { [DESIGN_PATH]: DESIGN }, others: [filed] });
  const out = await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], c);
  assert.deepEqual(c.made.map((m) => m.title), ['Show the notes list', 'Open a note on its own page']);
  assert.deepEqual(out.entries.map((e) => [e.number, e.key, e.reused]), [[1, 'COU-60', true], [2, 'COU-50', false], [3, 'COU-51', false]]);
  assert.ok(c.log.includes('relate COU-50 blocked_by COU-60,COU-12'), c.log.join('\n'));
  // Its state is the owner's to change once it is filed: it is left in Backlog, and the output says so.
  assert.ok(!c.log.includes('stage COU-60 unstarted'));
  assert.deepEqual(out.notes, ['COU-60: filed before and still in Backlog. Left there; no tick takes it until the owner moves it to Todo.']);
});

test('file-design: with no current cycle the entries still go to Todo, in no cycle, and the output says so', async () => {
  const c = fakeClient(breakdown(), { files: { [DESIGN_PATH]: DESIGN }, activeCycle: false });
  const out = await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], c);
  assert.deepEqual(c.made.map((m) => m.stage), ['unstarted', undefined, undefined]);
  assert.ok(c.log.includes('stage COU-51 unstarted') && c.log.includes('stage COU-52 unstarted'), c.log.join('\n'));
  assert.deepEqual(out.notes, ['The team has no current cycle: COU-50, COU-51, COU-52 are in Todo with no cycle.']);
});

test('file-design: an entry that runs after the project merges is filed outside the project, still waiting on its entries', async () => {
  const md = DESIGN.replace('Waits on: 2\nContracts: none', 'Waits on: 2\nContracts: none\nRuns: after the project merges');
  const c = fakeClient(breakdown(), { files: { [DESIGN_PATH]: md } });
  await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], c);
  assert.deepEqual(c.made.map((m) => m.project), ['p1', 'p1', null]);
  assert.ok(!c.made[2].body.includes('Runs:'), 'the line is for filing, not for the builder');
  assert.ok(c.log.includes('relate COU-52 blocked_by COU-51'), c.log.join('\n'));
  // Entry 2 holds it until the project merges, so it is approved like the rest: Todo, in the current cycle.
  assert.ok(c.made[2].sprint && c.log.indexOf('stage COU-52 unstarted') > c.log.indexOf('relate COU-52 blocked_by COU-51'), c.log.join('\n'));
  // One that waits on no entry would be ready before the project merges: it stays in Backlog, in no cycle.
  const free = fakeClient(breakdown(), { files: { [DESIGN_PATH]: md.replace('Waits on: 2\nContracts: none', 'Waits on: nothing\nContracts: none') } });
  const unheld = await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], free);
  assert.deepEqual([free.made[2].sprint, free.made[2].stage, free.log.includes('stage COU-52 unstarted')], [undefined, undefined, false]);
  assert.deepEqual(unheld.notes, ['COU-52: runs after the project merges and waits on no entry, so nothing would hold it until then. Left in Backlog, in no cycle, for the owner.']);
  // A tick that stopped half way: the one outside the project is found there, and the project's own title match isn't taken for it.
  const outside = { ...item([]), key: 'COU-61', number: 'COU-61', title: 'Open a note on its own page', project: null, stage: 'backlog' };
  const inside = { ...item([]), key: 'COU-62', number: 'COU-62', title: 'Open a note on its own page', project: 'p1', stage: 'backlog' };
  const again = fakeClient(breakdown(), { files: { [DESIGN_PATH]: md }, others: [inside, outside] });
  const out = await run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], again);
  assert.deepEqual(out.entries.map((e) => [e.number, e.key, e.reused]).at(-1), [3, 'COU-61', true]);
});

test('file-design: a design the check refuses files nothing, and says to send it back', async () => {
  const broken = DESIGN.replace("#### Not in this item\n\nA note's page (item 3).\n\n", '');
  const c = fakeClient(breakdown(), { files: { [DESIGN_PATH]: broken } });
  await assert.rejects(run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], c), (e) => e instanceof BreakdownUsage
    && /- 2\. Show the notes list: no "#### Not in this item"/.test(e.message)
    && /agent\.ts return-design COU-7 "<the entries, and what each lacks>"/.test(e.message));
  assert.deepEqual([c.made, c.log], [[], []]);
});

test('file-design: only for a "Task breakdown" item the tick holds, from a design it can read', async () => {
  const files = { [DESIGN_PATH]: DESIGN };
  await assert.rejects(run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], fakeClient(item(['swarm/task-breakdown']), { files })), /claim it first/);
  await assert.rejects(run('file-design', ['COU-7', `--design=${DESIGN_PATH}`], fakeClient(item(['swarm/design', 'swarm/agent/claude-task-breakdown-1']), { files })), /only a "Task breakdown" item/);
  await assert.rejects(run('file-design', ['COU-7'], fakeClient(breakdown(), { files })), /--design=<path to tech-design\.md>/);
  await assert.rejects(run('file-design', ['COU-7', '--design=gone.md'], fakeClient(breakdown(), { files })), /gone\.md: can't read it/);
});
