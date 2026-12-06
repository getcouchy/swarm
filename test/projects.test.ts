// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseFor, intoProject, jobBase, keepProjects, mergesProject, projectBranch } from '../lib/projects.ts';
import { config } from '../lib/config.ts';
import { stillBlocks } from '../lib/trackers/index.ts';
import { branchName, normalPattern, patternRegex, whyNotPattern } from '../lib/branch-pattern.ts';
import type { Untyped } from './untyped.ts';

const item = (n: number, stage: string, more: Untyped = {}): Untyped => ({
  number: `COU-${n}`, title: `Item ${n}`, state: 'open', stage, repo: 'getcouchy/couchy',
  project: 'p1', projectSlug: 'abc', projectName: 'Graph functions', labels: [], ...more,
});

/** A code host with branches as heads and what each is ahead and behind main by. */
function fakeHost({ branches = {} as Record<string, { ahead: number; behind: number; conflict?: boolean }>, stage = true, mergeable = 'blocked', taken = false } = {}): Untyped {
  const calls: string[] = [];
  const made: Untyped[] = [];
  return {
    calls, made, repo: 'getcouchy/couchy',
    branchHead: async (b = 'main') => {
      if (b === 'main' || branches[b]) return `${b}-sha`;
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
    compare: async (_base: string, head: string) => ({ status: 'diverged', ahead_by: branches[head]!.ahead, behind_by: branches[head]!.behind }),
    createBranch: async (name: string, sha: string) => {
      branches[name] = { ahead: 1, behind: 0 };
      if (taken) throw Object.assign(new Error('POST /git/refs: 422 {"message":"Reference already exists"}'), { status: 422 });
      calls.push(`branch ${name} from ${sha}`);
    },
    pull: async (n: number) => ({ number: n, mergeable_state: mergeable }),
    mergeBranch: async (base: string, head: string) => { calls.push(`merge ${head} into ${base}`); return branches[base]!.conflict ? 'conflict' : 'merged'; },
    createPull: async (pr: Untyped) => { made.push(pr); calls.push(`pull ${pr.head}${pr.draft ? ' draft' : ''}`); return { number: 90, ...pr }; },
    createCommit: async (parent: string, message: string) => { calls.push(`commit on ${parent}: ${message}`); return 'start-sha'; },
    markReady: async (n: number) => { calls.push(`ready #${n}`); },
    editIssue: async (n: number, patch: Untyped) => { calls.push(`edit #${n}`); made.push({ edited: n, ...patch }); },
    addLabel: async (n: number, name: string) => { calls.push(`label #${n} ${name}`); },
    hasStage: async () => stage,
  };
}

test('an item\'s work goes to its project\'s branch, and work in no project to main', () => {
  assert.equal(projectBranch(item(1, 'unstarted')), 'project/abc');
  assert.equal(baseFor(item(1, 'unstarted')), 'project/abc');
  assert.equal(baseFor(item(2, 'unstarted', { project: null, projectSlug: null })), 'main');
  assert.ok(intoProject({ base: { ref: 'project/abc' } }) && !intoProject({ base: { ref: 'main' } }));
  assert.ok(mergesProject({ head: { ref: 'project/abc' }, base: { ref: 'main' } }));
  assert.ok(!mergesProject({ head: { ref: 'claude/x' }, base: { ref: 'project/abc' } }), 'an item\'s PR into the branch is not the project\'s');
});

test('the sweep makes a project\'s branch once work is ready, with its PR into main as a draft, and none while it is all in Backlog', async () => {
  const backlog = fakeHost();
  assert.deepEqual(await keepProjects(backlog, { issues: [item(1, 'backlog')], pulls: [], label: 'swarm/pr' }), { lines: [], flags: [] });
  assert.deepEqual(backlog.calls, []);
  const gh = fakeHost();
  const { lines } = await keepProjects(gh, { issues: [item(1, 'unstarted'), item(2, 'backlog')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(lines, ['project/abc: made from main for Graph functions.', 'project/abc: opened draft #90 to merge Graph functions into main once its work is in.']);
  assert.deepEqual(gh.calls, [
    'commit on main-sha: Start Graph functions', // GitHub opens no PR for a branch with nothing on it
    'branch project/abc from start-sha',
    'pull project/abc draft',
  ], 'a draft runs no checks, and has no label for agents to review it');
  assert.deepEqual(gh.made.map((p: Untyped) => [p.title, p.base]), [['Ship Graph functions', 'main']]);
  const byHand = fakeHost({ branches: { 'project/abc': { ahead: 0, behind: 0 } } });
  await keepProjects(byHand, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(byHand.calls, [], 'a branch made by hand gets its draft once something has merged into it');
});

test('the sweep merges main into a project\'s branch as main moves on, and puts a conflict on the desk', async () => {
  const gh = fakeHost({ branches: { 'project/abc': { ahead: 2, behind: 3 } } });
  const draft = [{ number: 90, draft: true, head: { ref: 'project/abc' }, base: { ref: 'main' } }] as Untyped;
  const kept = await keepProjects(gh, { issues: [item(1, 'started')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual(kept.lines, ['project/abc: merged main into it.']);
  assert.deepEqual(gh.calls, ['merge main into project/abc'], 'merged, never rebased, and the draft left a draft while work is still being built');
  const stuck = fakeHost({ branches: { 'project/abc': { ahead: 2, behind: 3, conflict: true } } });
  const flagged = await keepProjects(stuck, { issues: [item(1, 'started')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(flagged.flags.map((f) => f.key), ['projects:conflict:project/abc']);
  assert.match(flagged.flags[0]!.line, /pushes that merge commit itself\. A pull request into it can't/, 'a squashed PR records no merge, so the desk says who resolves it and how');
});

test('a project\'s PR that is ready keeps its head while it can merge as it is: main goes in only once it is behind or conflicts', async () => {
  const ready = [{ number: 90, draft: false, head: { ref: 'project/abc' }, base: { ref: 'main' } }] as Untyped;
  const kept = async (mergeable: string) => {
    const gh = fakeHost({ branches: { 'project/abc': { ahead: 4, behind: 3 } }, mergeable });
    await keepProjects(gh, { issues: [item(1, 'code-complete')], pulls: ready, label: 'swarm/pr' });
    return gh.calls;
  };
  assert.deepEqual(await kept('blocked'), [], 'its checks are running, or it waits for a review: a new head would start them again');
  assert.deepEqual(await kept('unknown'), [], 'GitHub hasn\'t worked it out yet: the next run asks again');
  assert.deepEqual(await kept('behind'), ['merge main into project/abc'], 'main takes nothing out of date');
  assert.deepEqual(await kept('dirty'), ['merge main into project/abc'], 'a conflict: the merge says so on the desk');
});

test('a branch an agent made a moment before the sweep could is not a failure', async () => {
  const gh = fakeHost({ taken: true });
  const { lines } = await keepProjects(gh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(lines, ['project/abc: opened draft #90 to merge Graph functions into main once its work is in.']);
});

test('once every open item of a project is Code Complete, the sweep marks the project\'s draft ready for review, once', async () => {
  const gh = fakeHost({ branches: { 'project/abc': { ahead: 4, behind: 0 } } });
  const draft = [{ number: 90, draft: true, head: { ref: 'project/abc' }, base: { ref: 'main' } }] as Untyped;
  const notYet = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(2, 'unstarted')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual([notYet.lines, gh.calls], [[], []], 'an item still to do keeps it a draft');
  const ready = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(3, 'code-complete')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual(ready.lines, ['project/abc: #90 is ready to merge Graph functions into main.']);
  assert.deepEqual(gh.calls, ['edit #90', 'ready #90', 'label #90 swarm/pr'], 'agents review and merge it like any other');
  assert.match(gh.made[0].body, /- COU-1: Item 1\n- COU-3: Item 3/, 'its body lists what it merges now');
  gh.calls.length = 0;
  const open = [{ ...draft[0], draft: false }];
  const again = await keepProjects(gh, { issues: [item(1, 'code-complete')], pulls: open as Untyped, label: 'swarm/pr' });
  assert.deepEqual([again.lines, gh.calls], [[], []]);
  // A project branch with work on it and no PR yet (made by hand) gets its draft, and is marked ready at once if all is in.
  const late = fakeHost({ branches: { 'project/abc': { ahead: 2, behind: 0 } } });
  await keepProjects(late, { issues: [item(1, 'code-complete')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(late.calls, ['pull project/abc draft', 'edit #90', 'ready #90', 'label #90 swarm/pr']);
});

test('without a Code Complete state the sweep keeps no project branches and says so on the desk', async () => {
  const gh = fakeHost({ stage: false });
  const { lines, flags } = await keepProjects(gh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual([lines, gh.calls, flags.map((f) => f.key)], [[], [], ['projects:no-state']]);
});

/** Run `fn` with projects shipped the old way (`branching.strategy: none`), then put the setting back. */
async function withStrategyNone(fn: () => Promise<void>): Promise<void> {
  const was = config.branching.strategy;
  config.branching.strategy = 'none';
  try {
    await fn();
  } finally {
    config.branching.strategy = was;
  }
}

test('branching.strategy none: new work is built on main, and nothing is made or asked for a project with no branch', async () => {
  const blocker = item(1, 'code-complete');
  assert.equal(stillBlocks(blocker, item(2, 'unstarted')), false, 'on project branches, Code Complete in the same project unblocks');
  await withStrategyNone(async () => {
    assert.equal(baseFor(item(1, 'unstarted')), 'main');
    assert.deepEqual(await jobBase({}, item(1, 'unstarted')), {}, 'the job names no base: its PR goes into main');
    assert.equal(projectBranch(item(1, 'unstarted')), 'project/abc', 'a branch from before is still known for what it is');
    assert.ok(intoProject({ base: { ref: 'project/abc' } }) && mergesProject({ head: { ref: 'project/abc' }, base: { ref: 'main' } }));
    assert.equal(stillBlocks(blocker, item(2, 'unstarted')), true, 'what waits starts from main, so it waits for the branch to merge');
    const gh = fakeHost();
    gh.branchHead = async () => { throw new Error('asked GitHub about a branch'); };
    assert.deepEqual(await keepProjects(gh, { issues: [item(1, 'unstarted'), item(2, 'started')], pulls: [], label: 'swarm/pr' }), { lines: [], flags: [] });
    assert.deepEqual(gh.calls, []);
    const noState = fakeHost({ stage: false });
    assert.deepEqual((await keepProjects(noState, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' })).flags, [], 'and no Code Complete state is nothing to say');
  });
  assert.equal(baseFor(item(1, 'unstarted')), 'project/abc', 'switched back, the next job is built on the project\'s branch again');
});

test('branching.strategy none: a branch with work on it is wound down, not stranded', async () => {
  const draft = { number: 90, draft: true, head: { ref: 'project/abc' }, base: { ref: 'main' } };
  const intoIt = { number: 71, draft: false, head: { ref: 'claude/cou-2' }, base: { ref: 'project/abc' } };
  await withStrategyNone(async () => {
    // COU-1 merged into the branch before the switch; COU-2's PR into it is still open; COU-3 is new work, built on main.
    const issues = [item(1, 'code-complete'), item(2, 'started'), item(3, 'unstarted')];
    const waiting = fakeHost({ branches: { 'project/abc': { ahead: 3, behind: 2 } } });
    const kept = await keepProjects(waiting, { issues, pulls: [draft, intoIt] as Untyped, label: 'swarm/pr' });
    assert.deepEqual([kept.lines, waiting.calls], [['project/abc: merged main into it.'], ['merge main into project/abc']], 'kept current, and a draft while a PR into it is open');
    // That PR merged: nothing more is coming, so the branch merges, with what is on it. COU-3 doesn't hold it back.
    const drained = fakeHost({ branches: { 'project/abc': { ahead: 4, behind: 0 } } });
    const ready = await keepProjects(drained, { issues: [item(1, 'code-complete'), item(2, 'code-complete'), item(3, 'unstarted')], pulls: [draft] as Untyped, label: 'swarm/pr' });
    assert.deepEqual(ready.lines, ['project/abc: #90 is ready to merge Graph functions into main.']);
    assert.deepEqual(drained.calls, ['edit #90', 'ready #90', 'label #90 swarm/pr']);
    assert.match(drained.made[0].body, /- COU-1: Item 1\n- COU-2: Item 2\n\nMerging/, 'its body lists what it merges, not the work now built on main');
    // Merged: its items are no longer Code Complete, and the project's other work is main's. Nothing is asked again.
    const after = fakeHost({ branches: { 'project/abc': { ahead: 5, behind: 1 } } });
    await keepProjects(after, { issues: [item(3, 'started')], pulls: [], label: 'swarm/pr' });
    assert.deepEqual(after.calls, []);
    // A PR that merges into the branch after it merged is on no PR into main: it gets a draft, and is marked ready at once.
    const late = fakeHost({ branches: { 'project/abc': { ahead: 6, behind: 0 } } });
    await keepProjects(late, { issues: [item(4, 'code-complete'), item(3, 'started')], pulls: [], label: 'swarm/pr' });
    assert.deepEqual(late.calls, ['pull project/abc draft', 'edit #90', 'ready #90', 'label #90 swarm/pr']);
  });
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
