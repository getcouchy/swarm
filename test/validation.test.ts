// node --test
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { config, resolveConfig, toolsRoot } from '../lib/config.ts';
import { breakdownCommand } from '../lib/breakdown.ts';
import { checksIn, keepValidation, namedIn, readChecklist, requestFor, requestedSlug, specChecks } from '../lib/validation.ts';
import { linearClient } from '../lib/trackers/linear/client.ts';
import { whyNotClaimable } from '../lib/rules.ts';
import { renderDocument } from '../lib/render.ts';
import { next, run } from './runner.ts';
import type { Untyped } from './untyped.ts';

const was = structuredClone({ validation: config.projects.validation, direct: config.projects.branching.direct, pm: config.roles.pm });
before(() => {
  config.projects.validation.status = 'Validation';
  config.projects.branching.direct = ['P-COU-9'];
  config.roles.pm!.functions = ['breakdown', 'validation'];
});
after(() => {
  Object.assign(config.projects, { validation: was.validation });
  config.projects.branching.direct = was.direct;
  config.roles.pm = was.pm!;
});

const ME = 'claude-pm-1';
const LIST = [
  'People can share an album.', '', '**Before you start:** two accounts.', '', '## Checks', '',
  '- [x] Share an album. The other account sees it. (COU-1)',
  '- [ ] Take it back. The other account loses it. (COU-2)', '', '  It stayed there until I reloaded.', '',
  '- [ ] Share it from the phone. ([COU-3](https://linear.app/couchy/issue/COU-3/x))', '',
  '## Left out', '', '- COU-4: API only.',
].join('\n');

const item = (n: number, extra: Untyped = {}): Untyped => ({
  id: `i${n}`, key: `COU-${n}`, number: `COU-${n}`, title: `Item ${n}`, body: '', labels: [], stage: 'completed', state: 'closed', priority: 'none',
  repo: 'getcouchy/couchy', aliases: [], parent: null, project: 'p1', cycle: null, sprint: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', html_url: `u/COU-${n}`, ...extra,
});
const project = (extra: Untyped = {}): Untyped => ({
  id: 'p1', slug: 'abc123', identifier: 'P-COU-5', name: 'Shared albums', url: 'https://linear.app/couchy/project/shared-albums-abc123', status: 'In Progress', checklist: null, ...extra,
});
const doc = (body = LIST, updatedAt = 't1') => ({ id: 'd1', url: 'https://linear.app/couchy/document/d1', body, updatedAt });

/** A repository's client with one tracker behind it: projects, their items, and what is written, in `log`. */
function fake({ projects = [project()], items = [item(1), item(2)], repo = 'getcouchy/couchy' }: Untyped = {}): Untyped {
  const log: string[] = [];
  const find = (key: string) => items.find((i: Untyped) => i.key === key);
  return {
    repo, log, list: items, projectList: projects,
    items: { owns: (key: string) => key.startsWith('COU-') },
    projects: async (statuses: string[]) => projects.filter((p: Untyped) => statuses.includes(p.status)),
    project: async (slug: string) => projects.find((p: Untyped) => p.slug === slug) ?? null,
    everyItem: async () => items,
    shipped: async (id: string) => items.filter((i: Untyped) => i.project === id && ['completed', 'qa'].includes(i.stage)).map((i: Untyped) => ({ key: i.key, title: i.title })),
    saveChecklist: async (p: Untyped, body: string) => { log.push('save'); p.checklist = doc(body, 't2'); return { url: p.checklist.url }; },
    setProjectStatus: async (id: string, status: string) => { log.push(`status ${status}`); projects.find((p: Untyped) => p.id === id).status = status; },
    createIssue: async (title: string, body: string, labels: string[], opts: Untyped = {}) => {
      log.push(`create ${title}`);
      const made = item(100 + items.length, { title, body, labels: labels.map((name) => ({ name })), project: opts.project ?? null, sprint: opts.sprint ?? false, stage: opts.stage ?? 'backlog', state: 'open' });
      items.push(made);
      return made;
    },
    issue: async (key: string) => find(key) ?? null,
    openIssues: async () => items.filter((i: Untyped) => i.state === 'open' && i.repo === repo),
    openPulls: async () => [], blockers: async () => [], blocking: async () => [], subIssues: async () => [], inQA: async () => [], comments: async () => [], relate: async () => {},
    seen: find,
    comment: async (key: string, text: string) => { log.push(`comment ${key} ${text.split('\n')[0]}`); },
    setStage: async (key: string, stage: string) => { log.push(`stage ${key} ${stage}`); Object.assign(find(key), { stage, state: ['completed', 'cancelled', 'qa'].includes(stage) ? 'closed' : 'open' }); return stage; },
    addLabel: async (key: string, name: string) => { find(key).labels.push({ name }); },
    removeLabel: async (key: string, name: string) => { log.push(`remove ${key} ${name}`); find(key).labels = find(key).labels.filter((l: Untyped) => l.name !== name); },
  };
}
/** The request the sweep files for `p`, held by a pm tick. */
const request = (p = project(), labels = ['swarm/validation', `swarm/agent/${ME}`]) => item(50, { ...requestFor(p, 'it has no acceptance checklist yet'), project: null, stage: 'unstarted', state: 'open', labels: labels.map((name) => ({ name })) });
const done = (gh: Untyped, args: string[]): Promise<Untyped> => run('done', ['COU-50', '--as=validation', ...args], { clients: [gh], me: ME, role: 'pm' });

test('a checklist is read by its boxes: ticks, the owner\'s notes under them, and the items it names', () => {
  const checks = checksIn(LIST);
  assert.deepEqual(checks.map((c) => [c.ticked, c.note]), [[true, ''], [false, 'It stayed there until I reloaded.'], [false, '']]);
  assert.deepEqual([...namedIn(`${LIST}\nP-COU-77 is a project`)].sort(), ['COU-1', 'COU-2', 'COU-3', 'COU-4'], 'a project\'s identifier is no item');
  assert.equal(checksIn('* [X] A tick Linear wrote back\n+ [ ] Another').length, 2);
});

test('a request names its project by address, however the tracker writes the link back', () => {
  const { body } = requestFor(project(), 'why');
  assert.equal(requestedSlug(body), 'abc123');
  assert.equal(requestedSlug(body.replace(/\((.*?)\)/, '(<$1>)')), 'abc123');
  assert.equal(requestedSlug('Project: https://linear.app/couchy/project/shared-albums-abc123/overview'), 'abc123');
  assert.equal(requestedSlug('No project here'), null);
});

test('sweep: a project whose work has all shipped is asked about once, outside itself, in Todo', async () => {
  const gh = fake();
  const { lines } = await keepValidation(gh);
  const made = gh.list.at(-1);
  assert.deepEqual([made.title, made.stage, made.project, made.labels], ['Write the acceptance checklist for Shared albums', 'unstarted', null, [{ name: 'swarm/validation' }]]);
  assert.match(lines[0]!, /P-COU-5: Shared albums: asked for its acceptance checklist in COU-102 \(it has no acceptance checklist yet\)/);
  assert.match(whyNotClaimable(made, {})!, /waiting for swarm\/validation/, 'no builder takes it');
  gh.log.length = 0;
  assert.deepEqual([await keepValidation(gh), gh.log], [{ lines: [], flags: [] }, []], 'not twice');
});

test('sweep: open work in any repository holds the checklist back, and so does merged work nobody walked', async () => {
  const asks = async (over: Untyped, opts?: Untyped) => (await keepValidation(fake(over), opts)).lines.length;
  for (const stage of ['backlog', 'unstarted', 'started', 'code-complete', 'needs-human']) {
    assert.equal(await asks({ items: [item(1), item(2, { stage, state: 'open', repo: 'getcouchy/couchy-agent' })] }), 0, stage);
  }
  const review = (labels: string[]) => ({ items: [item(1, { stage: 'qa', labels: labels.map((name) => ({ name })) })] });
  assert.equal(await asks(review([]), { walked: true }), 0, 'no verdict yet');
  assert.equal(await asks(review(['qa-verdict/partial']), { walked: true }), 1, 'the owner needn\'t close each item first');
  assert.equal(await asks(review([])), 1, 'nothing walks merged work here');
  assert.equal(await asks({ items: [] }), 0, 'nothing shipped');
  assert.equal(await asks({ projects: [project({ status: 'Completed' })] }), 0);
  assert.equal(await asks({ projects: [project({ identifier: 'P-COU-9' })] }), 0, 'a queue that never finishes');
  assert.equal(await asks({ repo: 'getcouchy/couchy-agent' }), 0, 'only the home repository\'s sweep asks');
  config.projects.validation.status = null;
  assert.equal(await asks({}), 0, 'no validation stage');
  config.projects.validation.status = 'Validation';
});

test('sweep: a project in Validation is the owner\'s until it comes back or ships something its checklist lacks', async () => {
  const inValidation = (over: Untyped = {}) => project({ status: 'Validation', checklist: doc(), ...over });
  const items = () => [item(1), item(2), item(3), item(4)];
  const ready = await keepValidation(fake({ projects: [inValidation()], items: items() }));
  assert.deepEqual([ready.lines, ready.flags.map((f) => [f.section, f.key])], [[], [['Projects to validate', 'validation:abc123']]]);
  assert.match(ready.flags[0]!.line, /ready for your pass: \[1 of 3 checks ticked\]/);
  assert.match((await keepValidation(fake({ projects: [inValidation({ checklist: null })], items: items() }))).lines[0]!, /no acceptance checklist yet/, 'moved there by hand');
  assert.match((await keepValidation(fake({ projects: [inValidation({ status: 'In Progress' })], items: items() }))).lines[0]!, /back in In Progress/);
  assert.match((await keepValidation(fake({ projects: [inValidation()], items: [...items(), item(6)] }))).lines[0]!, /COU-6 shipped since/);
  const busy = await keepValidation(fake({ projects: [inValidation()], items: [...items(), item(6, { stage: 'started', state: 'open' })] }));
  assert.deepEqual([busy.lines, busy.flags.map((f) => f.key)], [[], ['validating:abc123']]);
  assert.match(busy.flags[0]!.line, /COU-6 has yet to ship/);
});

test('a pm tick is offered the request, after any breakdown, and reads the project with the owner\'s notes', async () => {
  const p = project({ checklist: doc() });
  const gh = fake({ projects: [p], items: [item(1), item(6), request(p, ['swarm/validation'])] });
  const opts = { me: ME, role: 'pm', doClaim: false };
  const job = await next(gh, opts);
  assert.deepEqual([job.job, job.function, job.kind, job.issue], ['task-breakdown', 'validation', 'validation', 'COU-50']);
  assert.equal((await next(gh, { ...opts, role: 'general' })).job, 'none');
  gh.list.push(item(60, { stage: 'backlog', state: 'open', labels: [{ name: 'swarm/task-breakdown' }], project: null }));
  assert.equal((await next(gh, opts)).issue, 'COU-60', 'work that others wait for comes first');
  const read: Untyped = await readChecklist(gh, gh.list[2]);
  assert.deepEqual(read.shipped, [{ key: 'COU-1', title: 'Item 1', named: true }, { key: 'COU-6', title: 'Item 6', named: false }]);
  assert.deepEqual(read.failed, [{ check: 'Take it back. The other account loses it. (COU-2)', note: 'It stayed there until I reloaded.' }]);
  assert.equal(read.checklist.seen, 't1');
});

test('done --as=validation: the checklist goes on the project, the project to the owner, and the request is Done', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'checklist-')), 'c.md');
  const write = (body: string) => { writeFileSync(file, body); return `--body=${file}`; };
  const good = '- [ ] Share an album. The other account sees it. (COU-1, COU-2)';

  const gh = fake({ items: [item(1), item(2), request()] });
  await assert.rejects(done(gh, [write('- [ ] Share an album. (COU-1)')]), /leaves out COU-2 \("Item 2"\)/);
  await assert.rejects(done(gh, [write('COU-1 and COU-2 are API only.')]), /has no check/);
  assert.deepEqual(gh.log, [], 'nothing is written until it holds');
  const { out } = await done(gh, [write(good)]);
  assert.deepEqual([out.status, out.checks, gh.projectList[0].status, gh.projectList[0].checklist.body], ['Validation', 1, 'Validation', good]);
  assert.deepEqual(gh.log.slice(0, 5), ['save', 'status Validation', 'comment COU-50 P-COU-5: Shared albums is in Validation, with 1 check to walk, written from its work items: https://linear.app/couchy/document/d1', 'stage COU-50 completed', `remove COU-50 swarm/agent/${ME}`]);

  const nothing = fake({ items: [item(1), request()] });
  assert.equal((await done(nothing, [write('Nothing to check: COU-1 is CI only.')])).out.checks, 0);

  const later = (over: Untyped, items: Untyped[] = []) => fake({ projects: [project({ checklist: doc(), ...over })], items: [item(1), item(2), ...items, request()] });
  await assert.rejects(done(later({}), [write(good)]), /has changed since you read it, or you gave no --seen/);
  await assert.rejects(done(later({}), [write(good), '--seen=t0']), /has changed since you read it/);
  await assert.rejects(done(later({ status: 'Completed' }), [write(good), '--seen=t1']), /is Completed, neither In Progress nor Validation/);
  await assert.rejects(done(later({}, [item(6, { stage: 'unstarted', state: 'open' })]), [write(good), '--seen=t1']), /hasn't shipped: COU-6.*--filed=COU-6/);
  const stays = later({ status: 'Validation' });
  await done(stays, [write(good), '--seen=t1']);
  assert.ok(!stays.log.includes('status Validation'), 'it is there already');
});

test('done --spec: the spec\'s checks go on the project word for word, with only what is added at their ends', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'checklist-'));
  const write = (name: string, body: string) => { writeFileSync(join(dir, name), body); return join(dir, name); };
  const section = ['## Acceptance checklist', '', 'What the owner walks.', '', '- [ ] Share an album. The other account', '  sees it.', '- [ ] Take it back. The other account loses it.', ''];
  const spec = ['# Shared albums', '', '## Acceptance', '', '- [ ] A check of one item.', '', ...section, '### Not the end', '', '## Decisions', '', '- [ ] Not a check.'].join('\n');
  assert.deepEqual(specChecks(spec)!.map((c) => c.trim()), ['Share an album. The other account sees it.', 'Take it back. The other account loses it.']);
  assert.equal(specChecks('# Old spec\n\n## Acceptance\n\n- [ ] One item'), null);

  const gh = fake({ items: [item(1), item(2), request()] });
  const go = (body: string, given = spec) => done(gh, [`--body=${write('c.md', body)}`, `--spec=${write('spec.md', given)}`]);
  const both = (second: string) => `- [ ] Share an album. The other account sees it. (COU-1)\n- [ ] ${second} (COU-2)`;
  await assert.rejects(go('- [ ] Share an album. The other account sees it. (COU-1, COU-2)'), /leaves out or rewords a check of the spec: "Take it back\. The other account loses it\."/);
  await assert.rejects(go(both('Take it back, and it is gone.')), /Copy each word for word/);
  await assert.rejects(go(both('Take it back. The other account loses it.'), '# Old spec'), /no checks under "## Acceptance checklist".*leave --spec off/);
  assert.deepEqual(gh.log, []);
  await go(both('Take it back. The other account loses it. The build differs: it asks first.'));
  assert.match(gh.log.find((l: string) => l.startsWith('comment'))!, /with 2 checks to walk, from the spec:/);
});

test('a note becomes an approved work item in the project, and submit --filed ends the request', async () => {
  const gh = fake({ projects: [project({ checklist: doc() })], items: [item(1), request()] });
  const files: Untyped = { 'fix.md': '# Fix a shared album staying after it is taken back\n\nSeen in the pass.' };
  const go = (cmd: string, args: string[]) => breakdownCommand(cmd, args, { client: gh, me: ME, readFile: ((f: string) => files[f]) as Untyped });
  const made: Untyped = await go('create', ['COU-50', 'fix.md', '--labels=area/app']);
  const fix = gh.list.find((i: Untyped) => i.key === made.created);
  assert.deepEqual([fix.project, fix.stage, fix.sprint, fix.labels], ['p1', 'unstarted', true, [{ name: 'area/app' }]]);
  await assert.rejects(go('submit', ['COU-50', 'Filed one.']), /finish it with agent\.ts done COU-50 --as=validation/);
  await go('submit', ['COU-50', 'Filed one.', `--filed=${made.created}`]);
  assert.equal(gh.list[1].stage, 'completed');
  assert.equal(gh.projectList[0].status, 'In Progress');
  assert.deepEqual((await keepValidation(gh)).lines, [], 'the fix holds the checklist back');
  Object.assign(fix, { stage: 'completed', state: 'closed' });
  assert.equal((await keepValidation(gh)).lines.length, 1, 'and once it ships the sweep asks again');
});

test('Linear: projects with their checklist, what shipped, and the two writes', async () => {
  const asked: { query: string; variables: Untyped }[] = [];
  const page = (nodes: Untyped[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const node = { id: 'p1', slugId: 'abc123', identifier: 'P-COU-5', name: 'Shared albums', url: 'u', status: { name: 'Validation' }, documents: { nodes: [{ id: 'd1', url: 'du', content: null, updatedAt: 't1' }] } };
  const answers: Untyped = {
    projects: page([node]), issues: page([{ identifier: 'COU-1', title: 'One' }]), projectStatuses: page([{ id: 's1', name: 'In Progress' }, { id: 's2', name: 'Validation' }]),
    documentUpdate: { document: { url: 'du' } }, documentCreate: { document: { url: 'new' } }, projectUpdate: { success: true },
  };
  const fetchImpl: Untyped = async (_url: string, { body }: Untyped) => {
    const sent = JSON.parse(body);
    asked.push(sent);
    const field = /\{\s*(\w+)/.exec(sent.query)![1]!;
    return { ok: true, status: 200, json: async () => ({ data: { [field]: answers[field] } }), headers: { get: () => null } };
  };
  const linear = (more = {}) => linearClient({ auth: { get: async () => 'k' }, team: 'COU', repo: 'getcouchy/couchy', map: {}, fetchImpl, log: () => {}, ...more });
  const p = linear();
  const [one] = await p.projects!(['In Progress', 'Validation']);
  assert.deepEqual(one, { id: 'p1', slug: 'abc123', identifier: 'P-COU-5', name: 'Shared albums', url: 'u', status: 'Validation', checklist: { id: 'd1', url: 'du', body: '', updatedAt: 't1' } });
  assert.deepEqual(asked[0]!.variables, { filter: { accessibleTeams: { some: { key: { eq: 'COU' } } }, status: { name: { in: ['In Progress', 'Validation'] } } }, title: 'Acceptance checklist', after: null });
  assert.equal((await p.project!('abc123'))!.slug, 'abc123');
  assert.deepEqual(await p.shipped!('p1'), [{ key: 'COU-1', title: 'One' }]);
  assert.equal((await p.saveChecklist!(one!, 'new'))!.url, 'du');
  assert.equal((await p.saveChecklist!({ ...one!, checklist: null }, 'new'))!.url, 'new');
  assert.deepEqual(asked.at(-1)!.variables, { input: { projectId: 'p1', title: 'Acceptance checklist', content: 'new' } });
  await p.setProjectStatus!('p1', 'Validation');
  assert.deepEqual(asked.at(-1)!.variables, { id: 'p1', input: { statusId: 's2' } });
  await assert.rejects(p.setProjectStatus!('p1', 'Validated'), /no project status "Validated" \(In Progress, Validation\)/);
  const dry = linear({ dryRun: true });
  asked.length = 0;
  assert.equal(await dry.saveChecklist!(one!, 'x'), null);
  assert.equal(asked.length, 0, 'a dry run writes nothing');
});

test('settings: the stage is off by default, and the protocol has its section only where it is on', () => {
  assert.equal(resolveConfig({}).projects.validation.status, null);
  assert.throws(() => resolveConfig({ projects: { validation: { status: 'In Progress' } } }), /must be two statuses/);
  const roles: Untyped = { general: { functions: ['fix', 'resolve', 'resume', 'start'] }, pm: { functions: ['breakdown', 'validation'] } };
  const render = (validation: Untyped) => renderDocument('PROTOCOL.md', resolveConfig({ merge: { keptBy: 'tools' }, roles, projects: { validation } }), toolsRoot);
  assert.ok(!/Validating a project|swarm\/validation/.test(render({})));
  const on = render({ status: 'Final check', active: 'Building', checklist: 'Walk me' });
  assert.match(on, /## Validating a project[\s\S]*\| Building \|[\s\S]*\| Final check \|[\s\S]*"Walk me"/);
});
