// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseFor, intoProject, keepProjects, landsProject, projectBranch } from '../lib/projects.ts';
import { branchName, normalPattern, patternRegex, whyNotPattern } from '../lib/branch-pattern.ts';
import type { Untyped } from './untyped.ts';

const item = (n: number, stage: string, more: Untyped = {}): Untyped => ({
  number: `COU-${n}`, title: `Item ${n}`, state: 'open', stage, repo: 'getcouchy/couchy',
  project: 'p1', projectSlug: 'abc', projectName: 'Graph functions', labels: [], ...more,
});

/** A code host with branches as heads and what each is ahead and behind main by. */
function fakeHost({ branches = {} as Record<string, { ahead: number; behind: number; conflict?: boolean }>, stage = true } = {}): Untyped {
  const calls: string[] = [];
  const made: Untyped[] = [];
  return {
    calls, made, repo: 'getcouchy/couchy',
    branchHead: async (b = 'main') => {
      if (b === 'main' || branches[b]) return `${b}-sha`;
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
    compare: async (_base: string, head: string) => ({ status: 'diverged', ahead_by: branches[head]!.ahead, behind_by: branches[head]!.behind }),
    createBranch: async (name: string, sha: string) => { calls.push(`branch ${name} from ${sha}`); branches[name] = { ahead: 0, behind: 0 }; },
    mergeBranch: async (base: string, head: string) => { calls.push(`merge ${head} into ${base}`); return branches[base]!.conflict ? 'conflict' : 'merged'; },
    createPull: async (pr: Untyped) => { made.push(pr); return { number: 90, ...pr }; },
    addLabel: async (n: number, name: string) => { calls.push(`label #${n} ${name}`); },
    hasStage: async () => stage,
  };
}

test('an item\'s work goes to its project\'s branch, and work in no project to main', () => {
  assert.equal(projectBranch(item(1, 'unstarted')), 'project/abc');
  assert.equal(baseFor(item(1, 'unstarted')), 'project/abc');
  assert.equal(baseFor(item(2, 'unstarted', { project: null, projectSlug: null })), 'main');
  assert.ok(intoProject({ base: { ref: 'project/abc' } }) && !intoProject({ base: { ref: 'main' } }));
  assert.ok(landsProject({ head: { ref: 'project/abc' }, base: { ref: 'main' } }));
  assert.ok(!landsProject({ head: { ref: 'claude/x' }, base: { ref: 'project/abc' } }), 'an item\'s PR into the branch lands nothing');
});

test('the sweep makes a project\'s branch once work is ready, and none while it is all in Backlog', async () => {
  const backlog = fakeHost();
  assert.deepEqual(await keepProjects(backlog, { issues: [item(1, 'backlog')], pulls: [], label: 'swarm/pr' }), { lines: [], flags: [] });
  assert.deepEqual(backlog.calls, []);
  const gh = fakeHost();
  const { lines } = await keepProjects(gh, { issues: [item(1, 'unstarted'), item(2, 'backlog')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(lines, ['project/abc: made from main for Graph functions.']);
  assert.deepEqual(gh.calls, ['branch project/abc from main-sha']);
});

test('the sweep merges main into a project\'s branch as main moves on, and puts a conflict on the desk', async () => {
  const gh = fakeHost({ branches: { 'project/abc': { ahead: 2, behind: 3 } } });
  const kept = await keepProjects(gh, { issues: [item(1, 'started')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(kept.lines, ['project/abc: merged main into it.']);
  assert.deepEqual(gh.calls, ['merge main into project/abc'], 'merged, never rebased, and no PR while work is still being built');
  const stuck = fakeHost({ branches: { 'project/abc': { ahead: 2, behind: 3, conflict: true } } });
  const flagged = await keepProjects(stuck, { issues: [item(1, 'started')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(flagged.flags.map((f) => f.key), ['projects:conflict:project/abc']);
  assert.match(flagged.flags[0]!.line, /merge `main` into it by hand/);
});

test('once every open item of a project is Code Complete, the sweep opens the project\'s PR into main, once', async () => {
  const gh = fakeHost({ branches: { 'project/abc': { ahead: 4, behind: 0 } } });
  const notYet = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(2, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual([notYet.lines, gh.made], [[], []], 'an item still to do holds the project back');
  const ready = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(3, 'code-complete')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(ready.lines, ['project/abc: opened #90 to land Graph functions on main.']);
  assert.deepEqual(gh.made.map((p: Untyped) => [p.title, p.head, p.base]), [['Ship Graph functions', 'project/abc', 'main']]);
  assert.match(gh.made[0].body, /- COU-1: Item 1\n- COU-3: Item 3/);
  assert.deepEqual(gh.calls, ['label #90 swarm/pr'], 'agents review and merge it like any other');
  const open = [{ number: 90, head: { ref: 'project/abc' }, base: { ref: 'main' } }];
  const again = await keepProjects(gh, { issues: [item(1, 'code-complete')], pulls: open as Untyped, label: 'swarm/pr' });
  assert.deepEqual([again.lines, gh.made.length], [[], 1]);
});

test('without a Code Complete state the sweep keeps no project branches and says so on the desk', async () => {
  const gh = fakeHost({ stage: false });
  const { lines, flags } = await keepProjects(gh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual([lines, gh.calls, flags.map((f) => f.key)], [[], [], ['projects:no-state']]);
});

test('projectBranches is a branch pattern as GitHub\'s rulesets write it, and names each project\'s branch from it', () => {
  for (const p of ['project/**/*', 'project/*']) {
    assert.equal(whyNotPattern(p), null, p);
    assert.equal(branchName(p, '0d35f3da79c1'), 'project/0d35f3da79c1');
  }
  assert.equal(normalPattern('project/'), 'project/*', 'an older bare prefix still works');
  assert.equal(branchName('swarm/**/proj-*', 'abc'), 'swarm/proj-abc');
  const ruleset = patternRegex('project/**/*');
  assert.ok(['project/abc', 'project/a/b'].every((b) => ruleset.test(b)), '`**/` takes any number of segments, none included');
  assert.ok(!ruleset.test('projects/abc') && !ruleset.test('main'));
  assert.ok(!patternRegex('project/*').test('project/a/b'), '`*` stays within one segment');
  assert.match(whyNotPattern('project/**') ?? '', /whole segment/, 'it matches every branch below, but names none');
  assert.match(whyNotPattern('project/*/*') ?? '', /exactly one `\*`/);
  assert.match(whyNotPattern('project/?*') ?? '', /no `\?`/);
  assert.match(whyNotPattern('project/a**/*') ?? '', /whole segment/);
  assert.match(whyNotPattern('Project/*') ?? '', /lower-case/);
});
