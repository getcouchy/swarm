// node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseFor, branchOf, inBranch, intoProject, jobBase, keepProjects, mergesProject, projectBranch, pullRequestBody, pullRequestTitle } from '../lib/projects.ts';
import { config } from '../lib/config.ts';
import { issueBranch, issueJob, keepIssuePulls } from '../lib/issues.ts';
import { closingIssues, partOfIssues } from '../lib/rules.ts';
import { stillBlocks } from '../lib/trackers/index.ts';
import { BODY_END, fill, globOf, patternRegex, whyNotBranch, withHead } from '../lib/branch-pattern.ts';
import type { Untyped } from './untyped.ts';

const item = (n: number, stage: string, more: Untyped = {}): Untyped => ({
  number: `COU-${n}`, title: `Item ${n}`, state: 'open', stage, repo: 'getcouchy/couchy',
  project: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions', labels: [], ...more,
});

/** The project's own PR as the sweep last left it for these items, so there is nothing in it to bring up to date. */
const projectPull = (items: Untyped[], more: Untyped = {}): Untyped => ({
  number: 90, draft: true, head: { ref: 'project/P-COU-7/graph-functions-abc' }, base: { ref: 'main' },
  title: pullRequestTitle(items[0]), body: withHead('', pullRequestBody(items[0], items)), ...more,
});

/** A code host with branches as heads, what each is ahead and behind main by, and how many files it changes: one, unless told. */
function fakeHost({ branches = {} as Record<string, { ahead: number; behind: number; conflict?: boolean; files?: number }>, stage = true, mergeable = 'blocked', taken = false } = {}): Untyped {
  const calls: string[] = [];
  const made: Untyped[] = [];
  return {
    calls, made, repo: 'getcouchy/couchy',
    branchHead: async (b = 'main') => {
      if (b === 'main' || branches[b]) return `${b}-sha`;
      throw Object.assign(new Error('Not Found'), { status: 404 });
    },
    compare: async (_base: string, head: string) => ({ status: 'diverged', ahead_by: branches[head]!.ahead, behind_by: branches[head]!.behind, files: Array(branches[head]!.files ?? 1).fill({}) }),
    branches: async (prefix: string) => Object.keys(branches).filter((name) => name.startsWith(prefix)),
    createBranch: async (name: string, sha: string) => {
      branches[name] = { ahead: 0, behind: 0, files: 0 };
      if (taken) throw Object.assign(new Error('POST /git/refs: 422 {"message":"Reference already exists"}'), { status: 422 });
      calls.push(`branch ${name} from ${sha}`);
      return { ref: name };
    },
    pull: async (n: number) => ({ number: n, mergeable_state: mergeable }),
    mergeBranch: async (base: string, head: string) => { calls.push(`merge ${head} into ${base}`); return branches[base]!.conflict ? 'conflict' : 'merged'; },
    createPull: async (pr: Untyped) => { made.push(pr); calls.push(`pull ${pr.head}${pr.draft ? ' draft' : ''}`); return { number: 90, ...pr }; },
    editPull: async (n: number, patch: Untyped) => {
      if (n === 77) throw new Error('PATCH /pulls/77: 422 {"message":"Validation Failed"}');
      calls.push(`base #${n} ${patch.base}`);
      return { number: n };
    },
    markReady: async (n: number) => { calls.push(`ready #${n}`); },
    editIssue: async (n: number, patch: Untyped) => { calls.push(`edit #${n}`); made.push({ edited: n, ...patch }); },
    addLabel: async (n: number, name: string) => { calls.push(`label #${n} ${name}`); },
    hasStage: async () => stage,
  };
}

test('an item\'s work goes to its project\'s branch, and work in no project to main', () => {
  assert.equal(projectBranch(item(1, 'unstarted')), 'project/P-COU-7/graph-functions-abc');
  assert.equal(baseFor(item(1, 'unstarted')), 'project/P-COU-7/graph-functions-abc');
  assert.equal(baseFor(item(2, 'unstarted', { project: null, projectSlug: null })), 'main');
  assert.ok(intoProject({ base: { ref: 'project/P-COU-7/graph-functions-abc' } }) && !intoProject({ base: { ref: 'main' } }));
  assert.ok(mergesProject({ head: { ref: 'project/P-COU-7/graph-functions-abc' }, base: { ref: 'main' } }));
  assert.ok(!mergesProject({ head: { ref: 'claude/x' }, base: { ref: 'project/P-COU-7/graph-functions-abc' } }), 'an item\'s PR into the branch is not the project\'s');
});

test('the sweep makes a project\'s branch once work is ready, and opens its PR into main as a draft once the branch changes something', async () => {
  const backlog = fakeHost();
  assert.deepEqual(await keepProjects(backlog, { issues: [item(1, 'backlog')], pulls: [], label: 'swarm/pr' }), { lines: [], flags: [] });
  assert.deepEqual(backlog.calls, []);
  const branches: Untyped = {};
  const gh = fakeHost({ branches });
  const issues = [item(1, 'unstarted'), item(2, 'backlog')];
  const made = await keepProjects(gh, { issues, pulls: [], label: 'swarm/pr' });
  assert.deepEqual(made.lines, ['project/P-COU-7/graph-functions-abc: made from main for Graph functions.']);
  assert.deepEqual(gh.calls, ['branch project/P-COU-7/graph-functions-abc from main-sha'], 'the branch, which its items\' PRs go into, with no commit of its own; no PR yet');
  // main moves on and is merged in: commits, but no change of the project's.
  branches['project/P-COU-7/graph-functions-abc'] = { ahead: 3, behind: 2, files: 0 };
  gh.calls.length = 0;
  await keepProjects(gh, { issues, pulls: [], label: 'swarm/pr' });
  assert.deepEqual(gh.calls, ['merge main into project/P-COU-7/graph-functions-abc'], 'kept current, still with no PR');
  // The first work merges into it.
  branches['project/P-COU-7/graph-functions-abc'] = { ahead: 4, behind: 0, files: 2 };
  gh.calls.length = 0;
  const { lines } = await keepProjects(gh, { issues, pulls: [], label: 'swarm/pr' });
  assert.deepEqual(lines, ['project/P-COU-7/graph-functions-abc: opened draft #90 to merge Graph functions into main once its work is in.']);
  assert.deepEqual(gh.calls, ['pull project/P-COU-7/graph-functions-abc draft'], 'a draft runs no checks, and has no label for agents to review it');
  assert.deepEqual(gh.made.map((p: Untyped) => [p.title, p.base]), [['P-COU-7: Ship Graph functions', 'main']], 'its title starts with the project\'s identifier');
  // A title shows no link, so the body's first line, the settings' template, links to the project; the items follow.
  const linked = { projectUrl: 'https://linear.app/couchy/project/graph-functions-abc' };
  assert.match(pullRequestBody(item(1, 'unstarted', linked), [item(1, 'unstarted')]), /^Shipping Graph functions \[Graph functions\]\(https:\/\/linear\.app\/couchy\/project\/graph-functions-abc\)\n\n- \[ \] COU-1: Item 1\n/);
  assert.match(gh.made[0].body, /^Shipping Graph functions Graph functions\n/, 'no address: no empty link, the name alone');
  assert.equal(pullRequestTitle(item(1, 'unstarted', { projectIdentifier: null })), 'abc: Ship Graph functions', 'a tracker that gives no identifier: its short id, as in the branch');
  // The title is the settings' to word.
  const was = { ...config.projects.branching.pulls };
  config.projects.branching.pulls = { ...was, title: '[%{project.id}](%{project.url}): Ships %{project.name}', body: 'Merges %{project.id}.' };
  try {
    assert.equal(pullRequestTitle(item(1, 'unstarted', linked)), '[P-COU-7](https://linear.app/couchy/project/graph-functions-abc): Ships Graph functions');
    assert.match(pullRequestBody(item(1, 'unstarted'), [item(1, 'unstarted')]), /^Merges P-COU-7\.\n/, 'so is the body\'s first line');
  } finally {
    config.projects.branching.pulls = was;
  }
  const byHand = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 0, behind: 0, files: 0 } } });
  await keepProjects(byHand, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(byHand.calls, [], 'a branch made by hand gets its draft once something has merged into it');
});

test('projects.branching.pulls.labels go on the project\'s PR, a new one or one opened before they were set', async () => {
  const was = config.projects.branching.pulls.labels;
  config.projects.branching.pulls.labels = ['kind/project'];
  try {
    const fresh = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 1, behind: 0 } } });
    await keepProjects(fresh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
    assert.ok(fresh.calls.includes('label #90 kind/project'), 'a new draft');
    const older = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 1, behind: 0 } } });
    await keepProjects(older, { issues: [item(1, 'unstarted')], pulls: [projectPull([item(1, 'unstarted')])], label: 'swarm/pr' });
    assert.ok(older.calls.includes('label #90 kind/project'), 'a PR opened before');
    const labelled = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 1, behind: 0 } } });
    await keepProjects(labelled, { issues: [item(1, 'unstarted')], pulls: [projectPull([item(1, 'unstarted')], { labels: [{ name: 'kind/project' }] })], label: 'swarm/pr' });
    assert.ok(!labelled.calls.some((c: string) => c.startsWith('label')), 'one that has it: no request');
  } finally {
    config.projects.branching.pulls.labels = was;
  }
});

test('the sweep merges main into a project\'s branch as main moves on, and puts a conflict on the desk', async () => {
  const gh = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 2, behind: 3 } } });
  const draft = [projectPull([item(1, 'started')])];
  const kept = await keepProjects(gh, { issues: [item(1, 'started')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual(kept.lines, ['project/P-COU-7/graph-functions-abc: merged main into it.']);
  assert.deepEqual(gh.calls, ['merge main into project/P-COU-7/graph-functions-abc'], 'merged, never rebased, and the draft left a draft while work is still being built');
  const stuck = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 2, behind: 3, conflict: true } } });
  const flagged = await keepProjects(stuck, { issues: [item(1, 'started')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(flagged.flags.map((f) => f.key), ['projects:conflict:project/P-COU-7/graph-functions-abc']);
  assert.match(flagged.flags[0]!.line, /pushes that merge commit to it\. A pull request into it can't/, 'a squashed PR records no merge, so the desk says how it is resolved');
});

test('a project\'s PR that is ready keeps its head while it can merge as it is: main goes in only once it is behind or conflicts', async () => {
  const ready = [projectPull([item(1, 'code-complete')], { draft: false })] as Untyped;
  const kept = async (mergeable: string) => {
    const gh = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 4, behind: 3 } }, mergeable });
    await keepProjects(gh, { issues: [item(1, 'code-complete')], pulls: ready, label: 'swarm/pr' });
    return gh.calls;
  };
  assert.deepEqual(await kept('blocked'), [], 'its checks are running, or it waits for a review: a new head would start them again');
  assert.deepEqual(await kept('unknown'), [], 'GitHub hasn\'t worked it out yet: the next run asks again');
  assert.deepEqual(await kept('behind'), ['merge main into project/P-COU-7/graph-functions-abc'], 'main takes nothing out of date');
  assert.deepEqual(await kept('dirty'), ['merge main into project/P-COU-7/graph-functions-abc'], 'a conflict: the merge says so on the desk');
});

test('a project\'s draft held back only by work in Backlog goes on the desk, since no tick takes it', async () => {
  const branches = { 'project/P-COU-7/graph-functions-abc': { ahead: 4, behind: 0 } };
  const held = [item(1, 'code-complete'), item(2, 'backlog'), item(3, 'backlog')];
  const kept = await keepProjects(fakeHost({ branches }), { issues: held, pulls: [projectPull(held)], label: 'swarm/pr' });
  assert.deepEqual(kept.flags.map((f) => f.key), ['projects:backlog:project/P-COU-7/graph-functions-abc']);
  assert.match(kept.flags[0]!.line, /^#90 \(Graph functions\) waits only on COU-2, COU-3, in Backlog, which no tick takes: move each to Todo/);
  const building = [item(1, 'code-complete'), item(2, 'backlog'), item(3, 'unstarted')];
  const fine = await keepProjects(fakeHost({ branches }), { issues: building, pulls: [projectPull(building)], label: 'swarm/pr' });
  assert.deepEqual(fine.flags, [], 'work a tick will take is still coming: no flag');
  const done = [item(1, 'code-complete')];
  assert.deepEqual((await keepProjects(fakeHost({ branches }), { issues: done, pulls: [projectPull(done)], label: 'swarm/pr' })).flags, [], 'ready: no flag');
});

test('a branch an agent made a moment before the sweep could is not a failure', async () => {
  const gh = fakeHost({ taken: true });
  const { lines } = await keepProjects(gh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual([lines, gh.calls], [[], []]);
});

const BRANCH = 'project/P-COU-7/graph-functions-abc';

test('a project whose branch changes nothing is never opened or marked ready: its Code Complete work moves on, or is on the desk', async () => {
  const shipped = async (i: Untyped) => (i.number === 'COU-1' ? ['COU-1 is in Review.'] : null);
  const run = async (issues: Untyped[], pulls: Untyped[] = [], branches: Untyped = { [BRANCH]: { ahead: 2, behind: 0, files: 0 } }) => {
    const gh = fakeHost({ branches });
    const { lines, flags } = await keepProjects(gh, { issues, pulls, label: 'swarm/pr', moveOn: shipped });
    return { lines, flags: flags.map((f) => f.key), said: flags.map((f) => f.line), calls: gh.calls };
  };
  // Shipped before, and put back in Code Complete: moved on, with its branch still there or gone. No branch and no PR are made.
  for (const branches of [undefined, {}]) {
    const one = await run([item(1, 'code-complete')], [], branches);
    assert.deepEqual([one.lines, one.flags, one.calls], [['COU-1 is in Review.'], [], []]);
  }
  // Nothing shows that it shipped: it may be work that never merged, so it stays where it is and a person is told.
  const lost = await run([item(1, 'code-complete'), item(2, 'code-complete')]);
  assert.deepEqual([lost.lines, lost.flags, lost.calls], [['COU-1 is in Review.'], [`projects:unplaced:${BRANCH}`], []]);
  assert.match(lost.said[0]!, /^COU-2 \(Graph functions\): Code Complete, but `project\/P-COU-7\/graph-functions-abc` has no changes to ship/);
  // A PR is still coming into the branch: nothing is decided yet.
  const coming = await run([item(2, 'code-complete')], [{ number: 71, draft: false, head: { ref: 'x' }, base: { ref: BRANCH } }]);
  assert.deepEqual([coming.lines, coming.flags, coming.calls], [[], [], []]);
  // A draft from before, with nothing on it: kept while there is work to build, never marked ready while it is empty.
  const waiting = [item(3, 'unstarted')];
  assert.deepEqual((await run(waiting, [projectPull(waiting)])).calls, [], 'an empty draft that is open already keeps working');
  const stuck = [item(2, 'code-complete')];
  const kept = await run(stuck, [projectPull(stuck)]);
  assert.deepEqual([kept.flags, kept.calls], [[`projects:unplaced:${BRANCH}`], []]);
  // Changes on the branch: Code Complete work waits for it to merge, as ever.
  const real = await run([item(1, 'code-complete')], [], { [BRANCH]: { ahead: 2, behind: 0 } });
  assert.deepEqual(real.calls, [`pull ${BRANCH} draft`, 'ready #90', 'label #90 swarm/pr']);
});

test('what a branch changes is asked again once main is merged into it: a squashed merge of the branch counts as its own until then', async () => {
  const branches: Untyped = { [BRANCH]: { ahead: 5, behind: 1, files: 3 } };
  const gh = fakeHost({ branches });
  const merge = gh.mergeBranch;
  gh.mergeBranch = async (...args: Untyped[]) => { branches[BRANCH] = { ahead: 6, behind: 0, files: 0 }; return merge(...args); };
  await keepProjects(gh, { issues: [item(1, 'started')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(gh.calls, [`merge main into ${BRANCH}`]);
});

test('a project\'s open PR with nothing left to ship is on the desk, not closed; one that was closed is not opened again', async () => {
  const pull = projectPull([item(1, 'code-complete')], { draft: false, title: 'P-COU-7: Ship Graph functions' });
  const branches = { [BRANCH]: { ahead: 5, behind: 24, files: 0 } };
  for (const issues of [[], [item(1, 'code-complete')]]) { // its items finished already, or moved on by this run
    const gh = fakeHost({ branches });
    const { flags } = await keepProjects(gh, { issues, pulls: [pull], label: 'swarm/pr', moveOn: async () => [] });
    assert.deepEqual(flags.map((f) => [f.key, f.line]), [[`projects:spent:${BRANCH}`, '#90 (P-COU-7: Ship Graph functions) changes nothing in `main`, and its project has no open work here left to ship: close it.']]);
    assert.ok(!gh.calls.some((c: string) => /^(edit|ready|pull)/.test(c)), 'and it is left as it is');
  }
  const closed = fakeHost({ branches });
  await keepProjects(closed, { issues: [item(2, 'started')], pulls: [], label: 'swarm/pr' });
  assert.ok(!closed.calls.some((c: string) => c.startsWith('pull')), 'a person closed it, and nothing new has merged into the branch');
});

test('a project\'s open PR that has changes but no open work behind it is on the desk, for a person to merge or close', async () => {
  for (const draft of [true, false]) {
    const gh = fakeHost({ branches: { [BRANCH]: { ahead: 5, behind: 0, files: 4 } } });
    const { flags } = await keepProjects(gh, { issues: [], pulls: [projectPull([item(1, 'code-complete')], { draft, title: 'P-COU-7: Ship Graph functions' })], label: 'swarm/pr' });
    assert.deepEqual(flags.map((f) => [f.key, f.line]), [[`projects:orphan:${BRANCH}`, '#90 (P-COU-7: Ship Graph functions) has changes for `main`, but its project has no open work here, so the sweep does nothing more with it: merge it if they should ship, or close it.']]);
    assert.ok(!gh.calls.some((c: string) => /^(edit|ready|pull)/.test(c)), 'and it is left as it is');
  }
});

test('a project\'s PR whose branch went while the sweep ran is skipped, and what the sweep found for the others stays', async () => {
  const other = 'project/P-COU-8/other-def';
  const refusing = (status: number) => {
    const gh = fakeHost({ branches: { [BRANCH]: { ahead: 5, behind: 0, files: 0 } } });
    const { compare } = gh;
    gh.compare = async (base: string, head: string) => (head === other ? Promise.reject(Object.assign(new Error(`GET /compare: ${status}`), { status })) : compare(base, head));
    return keepProjects(gh, { issues: [], pulls: [projectPull([item(1, 'code-complete')], { number: 91, head: { ref: other } }), projectPull([item(1, 'code-complete')])], label: 'swarm/pr' });
  };
  assert.deepEqual((await refusing(404)).flags.map((f) => f.key), [`projects:spent:${BRANCH}`]);
  await assert.rejects(refusing(502), /502/, 'any other failure is still one');
});

test('where a run can\'t tell what shipped, Code Complete work is neither moved nor reported lost; a lost item\'s line says what to do', async () => {
  const run = (moveOn: null | (() => Promise<null>)) => keepProjects(fakeHost({}), { issues: [item(1, 'code-complete')], pulls: [], label: 'swarm/pr', moveOn });
  assert.deepEqual(await run(null), { lines: [], flags: [] });
  assert.match((await run(async () => null)).flags[0]!.line, /Find the work: move an item whose work is on `main`, or shipped from another repository, to Review \(Done if there is nothing to check\), and one whose work never merged back to Todo\.$/);
});

test('work in Backlog holding a project back is on the desk with no PR open yet, once the project has a branch', async () => {
  const gh = fakeHost({ branches: { [BRANCH]: { ahead: 0, behind: 0, files: 0 } } });
  const { flags } = await keepProjects(gh, { issues: [item(2, 'backlog')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(flags.map((f) => f.key), [`projects:backlog:${BRANCH}`]);
  assert.match(flags[0]!.line, /^`project\/P-COU-7\/graph-functions-abc` \(Graph functions\) waits only on COU-2, in Backlog, which no tick takes: move it to Todo/);
});

test('a project\'s PR tells Linear to leave alone the work item whose key its identifier holds, and no tool reads that as closing it', () => {
  const body = pullRequestBody(item(1, 'started'), [item(1, 'started')]);
  assert.match(body, /\n\nIgnore COU-7$/, 'on a line of its own, as linear.app/docs/github gives it');
  assert.deepEqual([closingIssues(body), partOfIssues(body)], [[], []]);
  assert.doesNotMatch(pullRequestBody(item(1, 'started', { projectIdentifier: null }), []), /Ignore/, 'an identifier that holds no key');
});

test('once every open item of a project is Code Complete, the sweep marks the project\'s draft ready for review, once', async () => {
  const gh = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 4, behind: 0 } } });
  const draft = [projectPull([item(1, 'code-complete'), item(2, 'unstarted')])];
  const notYet = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(2, 'unstarted')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual([notYet.lines, gh.calls], [[], []], 'an item still to do keeps it a draft');
  const ready = await keepProjects(gh, { issues: [item(1, 'code-complete'), item(3, 'code-complete')], pulls: draft, label: 'swarm/pr' });
  assert.deepEqual(ready.lines, ['project/P-COU-7/graph-functions-abc: #90 is ready to merge Graph functions into main.']);
  assert.deepEqual(gh.calls, ['edit #90', 'ready #90', 'label #90 swarm/pr'], 'agents review and merge it like any other');
  assert.match(gh.made[0].body, /- \[x\] COU-1: Item 1\n- \[x\] COU-3: Item 3/, 'its body lists what it merges now, ticked');
  gh.calls.length = 0;
  const open = [{ ...draft[0], draft: false }];
  const again = await keepProjects(gh, { issues: [item(1, 'code-complete')], pulls: open as Untyped, label: 'swarm/pr' });
  assert.deepEqual([again.lines, gh.calls], [[], ['edit #90']], 'ready, its body still follows its items, and it is not marked ready again');
  // A project branch with work on it and no PR yet (made by hand) gets its draft, and is marked ready at once if all is in.
  const late = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 2, behind: 0 } } });
  await keepProjects(late, { issues: [item(1, 'code-complete')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(late.calls, ['pull project/P-COU-7/graph-functions-abc draft', 'ready #90', 'label #90 swarm/pr']);
  // A draft is the sweep's own: renamed in the tracker, or with an item more, its title and body follow.
  const renamed = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 4, behind: 0 } } });
  const now = [item(1, 'code-complete', { projectName: 'Graph pieces' }), item(2, 'unstarted', { projectName: 'Graph pieces' })];
  await keepProjects(renamed, { issues: now, pulls: draft, label: 'swarm/pr' });
  assert.deepEqual(renamed.calls, ['edit #90']);
  assert.deepEqual([renamed.made[0].title, renamed.made[0].body], ['P-COU-7: Ship Graph pieces', withHead('', pullRequestBody(now[0], now))]);
  // An item ticks once it is Code Complete, and the draft's checklist follows it.
  assert.match(pullRequestBody(now[0], now), /\n- \[x\] COU-1: Item 1\n- \[ \] COU-2: Item 2\n/);
  renamed.calls.length = 0;
  const later = [now[0], { ...now[1], stage: 'code-complete' }];
  await keepProjects(renamed, { issues: later, pulls: [{ ...draft[0], title: pullRequestTitle(now[0]), body: pullRequestBody(now[0], now) }], label: 'swarm/pr' });
  assert.match(renamed.made.at(-1).body, /\n- \[x\] COU-1: Item 1\n- \[x\] COU-2: Item 2\n/);
  renamed.calls.length = 0;
  // What a reviewing bot adds below the sweep's own text is left, and is no reason to write the body again.
  renamed.calls.length = 0;
  const kept = withHead('', pullRequestBody(now[0], now));
  await keepProjects(renamed, { issues: now, pulls: [{ ...draft[0], title: pullRequestTitle(now[0]), body: `${kept}\n\nSummary by a bot` }], label: 'swarm/pr' });
  assert.deepEqual(renamed.calls, []);
  // One written before the mark keeps a bot's text below the sweep's, where the sweep's is unchanged.
  await keepProjects(renamed, { issues: now, pulls: [{ ...draft[0], title: pullRequestTitle(now[0]), body: `${pullRequestBody(now[0], now)}\n\n---\nSummary by a bot` }], label: 'swarm/pr' });
  assert.equal(renamed.made.at(-1).body, `${kept}\n\n---\nSummary by a bot`);
  // Ready, a template changed still applies on the next run, below the mark left as it is.
  renamed.calls.length = 0;
  const was = config.projects.branching.pulls;
  config.projects.branching.pulls = { ...was, title: '%{project.name} (%{project.id})', body: 'Ships %{project.id}.' };
  try {
    await keepProjects(renamed, { issues: now, pulls: [{ ...draft[0], draft: false, title: 'old', body: `${kept}\n\nSummary by a bot` }], label: 'swarm/pr' });
    assert.deepEqual(renamed.calls, ['edit #90']);
    assert.equal(renamed.made.at(-1).title, 'Graph pieces (P-COU-7)');
    assert.match(renamed.made.at(-1).body, /^Ships P-COU-7\.\n\n- \[x\] COU-1[^]*\n<!-- the swarm keeps[^]*-->\n\nSummary by a bot$/);
  } finally {
    config.projects.branching.pulls = was;
  }
});

test('without a Code Complete state the sweep keeps no project branches and says so on the desk', async () => {
  const gh = fakeHost({ stage: false });
  const { lines, flags } = await keepProjects(gh, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' });
  assert.deepEqual([lines, gh.calls, flags.map((f) => f.key)], [[], [], ['projects:no-state']]);
});

/** Run `fn` with projects shipped the old way (`projects.branching.strategy: none`), then put the setting back. */
async function withStrategyNone(fn: () => Promise<void>): Promise<void> {
  const was = config.projects.branching.strategy;
  config.projects.branching.strategy = 'none';
  try {
    await fn();
  } finally {
    config.projects.branching.strategy = was;
  }
}

test('projects.branching.strategy none: new work is built on main, and nothing is made or asked for a project with no branch', async () => {
  const blocker = item(1, 'code-complete');
  assert.equal(stillBlocks(blocker, item(2, 'unstarted')), false, 'on project branches, Code Complete in the same project unblocks');
  await withStrategyNone(async () => {
    assert.equal(baseFor(item(1, 'unstarted')), 'main');
    assert.deepEqual(await jobBase({}, item(1, 'unstarted')), {}, 'the job names no base: its PR goes into main');
    assert.equal(projectBranch(item(1, 'unstarted')), 'project/P-COU-7/graph-functions-abc', 'a branch from before is still known for what it is');
    assert.ok(intoProject({ base: { ref: 'project/P-COU-7/graph-functions-abc' } }) && mergesProject({ head: { ref: 'project/P-COU-7/graph-functions-abc' }, base: { ref: 'main' } }));
    assert.equal(stillBlocks(blocker, item(2, 'unstarted')), true, 'what waits starts from main, so it waits for the branch to merge');
    const gh = fakeHost();
    gh.branchHead = async () => { throw new Error('asked GitHub about a branch'); };
    assert.deepEqual(await keepProjects(gh, { issues: [item(1, 'unstarted'), item(2, 'started')], pulls: [], label: 'swarm/pr' }), { lines: [], flags: [] });
    assert.deepEqual(gh.calls, []);
    const noState = fakeHost({ stage: false });
    assert.deepEqual((await keepProjects(noState, { issues: [item(1, 'unstarted')], pulls: [], label: 'swarm/pr' })).flags, [], 'and no Code Complete state is nothing to say');
  });
  assert.equal(baseFor(item(1, 'unstarted')), 'project/P-COU-7/graph-functions-abc', 'switched back, the next job is built on the project\'s branch again');
});

test('projects.branching.strategy none: a branch with work on it is wound down, not stranded', async () => {
  const draft = projectPull([item(1, 'code-complete')]); // it lists what is on the branch
  const intoIt = { number: 71, draft: false, head: { ref: 'claude/cou-2' }, base: { ref: 'project/P-COU-7/graph-functions-abc' } };
  await withStrategyNone(async () => {
    // COU-1 merged into the branch before the switch; COU-2's PR into it is still open; COU-3 is new work, built on main.
    const issues = [item(1, 'code-complete'), item(2, 'started'), item(3, 'unstarted')];
    const waiting = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 3, behind: 2 } } });
    const kept = await keepProjects(waiting, { issues, pulls: [draft, intoIt] as Untyped, label: 'swarm/pr' });
    assert.deepEqual([kept.lines, waiting.calls], [['project/P-COU-7/graph-functions-abc: merged main into it.'], ['merge main into project/P-COU-7/graph-functions-abc']], 'kept current, and a draft while a PR into it is open');
    // That PR merged: nothing more is coming, so the branch merges, with what is on it. COU-3 doesn't hold it back.
    const drained = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 4, behind: 0 } } });
    const ready = await keepProjects(drained, { issues: [item(1, 'code-complete'), item(2, 'code-complete'), item(3, 'unstarted')], pulls: [draft] as Untyped, label: 'swarm/pr' });
    assert.deepEqual(ready.lines, ['project/P-COU-7/graph-functions-abc: #90 is ready to merge Graph functions into main.']);
    assert.deepEqual(drained.calls, ['edit #90', 'ready #90', 'label #90 swarm/pr']);
    assert.match(drained.made[0].body, /- \[x\] COU-1: Item 1\n- \[x\] COU-2: Item 2\n\nMerging/, 'its body lists what it merges, not the work now built on main');
    // Merged: its items are no longer Code Complete, and the project's other work is main's. Nothing is asked again.
    const after = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 5, behind: 1 } } });
    await keepProjects(after, { issues: [item(3, 'started')], pulls: [], label: 'swarm/pr' });
    assert.deepEqual(after.calls, []);
    // A PR that merges into the branch after it merged is on no PR into main: it gets a draft, and is marked ready at once.
    const late = fakeHost({ branches: { 'project/P-COU-7/graph-functions-abc': { ahead: 6, behind: 0 } } });
    await keepProjects(late, { issues: [item(4, 'code-complete'), item(3, 'started')], pulls: [], label: 'swarm/pr' });
    assert.deepEqual(late.calls, ['pull project/P-COU-7/graph-functions-abc draft', 'ready #90', 'label #90 swarm/pr']);
  });
});

/** Run `fn` with `projects` shipping item by item (`projects.branching.direct`), then put the setting back. */
async function withDirect(projects: string[], fn: () => Promise<void>): Promise<void> {
  const was = config.projects.branching.direct;
  config.projects.branching.direct = projects;
  try {
    await fn();
  } finally {
    config.projects.branching.direct = was;
  }
}

test('projects.branching.direct: its work ships item by item into main, while other projects keep their branches', async () => {
  const other = (n: number, stage: string) => item(n, stage, { project: 'p2', projectSlug: 'def', projectIdentifier: 'P-COU-8', projectName: 'Bug intake' });
  for (const name of ['P-COU-8', 'def']) {
    await withDirect([name], async () => {
      assert.equal(baseFor(other(5, 'unstarted')), 'main', `named by ${name}`);
      assert.deepEqual(await jobBase({}, other(5, 'unstarted')), {}, 'the job names no base: its PR goes into main');
      assert.equal(baseFor(item(1, 'unstarted')), 'project/P-COU-7/graph-functions-abc', 'a project it doesn\'t name keeps its branch');
      assert.equal(stillBlocks(other(5, 'code-complete'), other(6, 'unstarted')), true, 'what waits starts from main, so it waits for the old branch to merge');
      assert.equal(stillBlocks(item(1, 'code-complete'), item(2, 'unstarted')), false);
    });
  }
  await withDirect(['P-COU-8'], async () => {
    // No branch for the direct project: nothing is made or asked for it, and a PR into main for its work stays there.
    const gh = fakeHost();
    const intoMain = { number: 72, draft: false, head: { ref: 'claude/cou-5' }, base: { ref: 'main' } };
    const kept = await keepProjects(gh, { issues: [other(5, 'started')], pulls: [intoMain] as Untyped, label: 'swarm/pr', moving: [{ pull: intoMain as Untyped, items: [other(5, 'started')] }] });
    assert.deepEqual([kept, gh.calls, intoMain.base.ref], [{ lines: [], flags: [] }, [], 'main']);
    // A branch it has from before, with fixes on it and nothing more coming in: its PR is marked ready, as under `none`.
    const draft = projectPull([other(3, 'code-complete')], { head: { ref: 'project/P-COU-8/bug-intake-def' } });
    const drained = fakeHost({ branches: { 'project/P-COU-8/bug-intake-def': { ahead: 2, behind: 0 } } });
    const ready = await keepProjects(drained, { issues: [other(3, 'code-complete'), other(5, 'unstarted')], pulls: [draft] as Untyped, label: 'swarm/pr' });
    assert.deepEqual(ready.lines, ['project/P-COU-8/bug-intake-def: #90 is ready to merge Bug intake into main.']);
    assert.deepEqual(drained.calls, ['ready #90', 'label #90 swarm/pr'], 'its body already lists what is on the branch, not the work now built on main: nothing to edit');
  });
});

test('a pull request open into main for a project\'s work has its base changed to the project\'s branch', async () => {
  const branch = 'project/P-COU-7/graph-functions-abc';
  const open = (n: number, more: Untyped = {}): Untyped => ({ number: n, draft: false, head: { ref: `claude/pr-${n}` }, base: { ref: 'main' }, ...more });
  const inProject = item(1, 'started');
  const outside = item(9, 'started', { project: null, projectSlug: null });
  const other = item(8, 'started', { project: 'p2', projectSlug: 'xyz', projectIdentifier: 'P-COU-8', projectName: 'Other' });
  const pulls = [open(70), open(71), open(72), open(73, { base: { ref: 'release' } }), open(77)];
  const moving = [
    { pull: pulls[0], items: [inProject] },
    { pull: pulls[1], items: [inProject, outside] }, // also closes work outside the project: main's
    { pull: pulls[2], items: [] }, // closes nothing the tracker has open
    { pull: pulls[3], items: [inProject] }, // into another branch already: somebody meant that
    { pull: pulls[4], items: [inProject] }, // GitHub refuses it
  ];
  // The project has no branch yet: it is made, and the PR goes into it in the same run.
  const gh = fakeHost();
  const { lines, flags } = await keepProjects(gh, { issues: [inProject, outside, other], pulls, label: 'swarm/pr', moving });
  assert.deepEqual(gh.calls.filter((c) => c.startsWith('base ')), [`base #70 ${branch}`]);
  assert.ok(lines.includes(`#70: its base is now ${branch}, not main: it is work of Graph functions.`));
  assert.deepEqual(pulls.map((p) => p.base.ref), [branch, 'main', 'main', 'release', 'main'], 'the rest of the run reads the PR where it now goes');
  assert.deepEqual(flags.map((f) => f.key), ['projects:base:77']);
  assert.match(flags[0].line, /#77 is work of Graph functions but goes into `main`, and its base could not be changed/);
  // Done: the next run finds it in the branch and asks nothing.
  const next = fakeHost({ branches: { [branch]: { ahead: 1, behind: 0 } } });
  await keepProjects(next, { issues: [inProject], pulls: [pulls[0], projectPull([inProject])], label: 'swarm/pr', moving: [moving[0]] });
  assert.deepEqual(next.calls, []);
  // Projects shipped the old way: a PR into main stays there.
  await withStrategyNone(async () => {
    const off = fakeHost({ branches: { [branch]: { ahead: 1, behind: 0 } } });
    const pull = open(74);
    await keepProjects(off, { issues: [item(1, 'code-complete')], pulls: [pull, { number: 90, draft: true, head: { ref: branch }, base: { ref: 'main' } }], label: 'swarm/pr', moving: [{ pull, items: [inProject] }] });
    assert.deepEqual(off.calls.filter((c) => c.startsWith('base ')), []);
  });
});

test('a branch template names each branch, and with a `*` for each field is the ruleset pattern that matches them', () => {
  const sample = { 'project.id': 'P-ABC-1', 'project.slug': 'a-name-abc123' };
  assert.equal(whyNotBranch('project/%{project.id}/%{project.slug}', sample, 'project.slug'), null);
  assert.equal(fill('project/%{project.id}/%{project.slug}', { 'project.id': 'P-COU-45', 'project.slug': 'wan-lora-pairs-f7a71afe93f7' }), 'project/P-COU-45/wan-lora-pairs-f7a71afe93f7');
  assert.equal(globOf('swarm/%{project.id}/proj-%{project.slug}'), 'swarm/*/proj-*');
  assert.equal(globOf('p/%{project.id}%{project.slug}'), 'p/*', 'fields side by side are one `*`');
  const ruleset = patternRegex(globOf('project/%{project.id}/%{project.slug}'));
  assert.ok(ruleset.test('project/P-COU-45/wan-lora-pairs-f7a71afe93f7'));
  assert.ok(!ruleset.test('project/abc') && !ruleset.test('project/a/b/c') && !ruleset.test('main'), 'each field is one segment');
  assert.ok(patternRegex('project/**/*').test('project/a/b/c'), '`**/` takes any number of segments');
  assert.match(whyNotBranch('project/%{project.id}', sample, 'project.slug') ?? '', /%\{project\.slug\}/);
  assert.match(whyNotBranch('project/*/%{project.slug}', sample, 'project.slug') ?? '', /lower-case/, 'no wildcards: the swarm names each branch');
  assert.match(whyNotBranch('Project/%{project.slug}', sample, 'project.slug') ?? '', /lower-case/);
  assert.match(whyNotBranch('%{project.slug}', sample, 'project.slug') ?? '', /a folder of its own/, 'else it is every branch with one segment, main among them');
});

test('a project\'s branch is named from its identifier and the end of its address, and known by its short id once the project is renamed', async () => {
  const wan = { project: 'p9', projectSlug: 'f7a71afe93f7', projectIdentifier: 'P-COU-45', projectName: 'Wan LoRA pairs: pick once, one row per LoRA', projectUrl: 'https://linear.app/couchy/project/wan-lora-pairs-pick-once-one-row-per-lora-f7a71afe93f7' };
  const branch = 'project/P-COU-45/wan-lora-pairs-pick-once-one-row-per-lora-f7a71afe93f7';
  assert.equal(projectBranch(wan), branch);
  assert.equal(projectBranch({ ...wan, projectUrl: `${wan.projectUrl}/overview` }), branch, 'the address of one of its tabs');
  assert.equal(projectBranch({ ...wan, projectUrl: null }), branch, 'no address: the same from its name');
  assert.equal(projectBranch({ ...wan, projectIdentifier: null, projectUrl: null, projectName: null }), 'project/f7a71afe93f7/f7a71afe93f7', 'a tracker that gives neither');
  // Renamed in the tracker: the name it would be given now is another, but the branch it has is still its own.
  const renamed = { ...wan, projectName: 'LoRA rows', projectUrl: 'https://linear.app/couchy/project/lora-rows-f7a71afe93f7' };
  assert.equal(projectBranch(renamed), 'project/P-COU-45/lora-rows-f7a71afe93f7');
  assert.ok(inBranch(renamed, branch) && !inBranch(item(1, 'unstarted'), branch) && !inBranch(renamed, 'claude/x-f7a71afe93f7'));
  const own = { head: { ref: branch }, base: { ref: 'main' } };
  const into = { head: { ref: 'claude/x' }, base: { ref: branch } };
  assert.equal(branchOf(renamed, [own]), branch, 'the branch its own PR merges');
  assert.equal(branchOf(renamed, [into]), branch, 'the branch an item\'s PR goes into');
  assert.equal(branchOf(renamed, []), 'project/P-COU-45/lora-rows-f7a71afe93f7', 'no branch yet: named as the project is now');
  assert.deepEqual(await jobBase({ openPulls: async () => [own] }, renamed), { base: branch }, 'new work starts from the branch that is there');
  // Before anything has merged no PR shows the branch, so the host is asked for it: work of one project must not go into two.
  const early = fakeHost({ branches: { [branch]: { ahead: 0, behind: 0, files: 0 }, 'project/P-COU-45/other-abc': { ahead: 0, behind: 0 } } });
  assert.deepEqual(await jobBase({ ...early, openPulls: async () => [] }, renamed), { base: branch });
  await keepProjects(early, { issues: [item(1, 'unstarted', renamed)], pulls: [], label: 'swarm/pr' });
  assert.deepEqual(early.calls, [], 'no second branch');
  // The sweep keeps that branch, and makes no second one under the new name.
  const gh = fakeHost({ branches: { [branch]: { ahead: 2, behind: 0 } } });
  const draft = { number: 90, draft: true, ...own };
  const { lines } = await keepProjects(gh, { issues: [item(1, 'code-complete', renamed)], pulls: [draft] as Untyped, label: 'swarm/pr' });
  assert.deepEqual(gh.calls, ['edit #90', 'ready #90', 'label #90 swarm/pr']);
  assert.deepEqual(lines, [`${branch}: #90 is ready to merge LoRA rows into main.`]);
});

test('issues.branching names an item\'s branch and fills in its PR, the project\'s fields included', () => {
  const inProject = item(12, 'unstarted', { title: 'Add the thing!', html_url: 'https://linear.app/couchy/issue/COU-12/add-the-thing' });
  assert.deepEqual(issueJob(inProject), { branch: 'issue/COU-12/add-the-thing', pr: { title: 'Add the thing!', body: `Closes COU-12.\n${BODY_END}`, labels: [] } });
  assert.equal(issueBranch(item(13, 'unstarted', { title: '???' })), 'issue/COU-13/cou-13', 'a title with nothing to slug: the key');
  const was = config.issues.branching.pulls;
  config.issues.branching.pulls = { labels: ['kind/item'], title: '%{issue.name} (part of %{project.id})', body: 'Closes [%{issue.id}](%{issue.url}) of [%{project.name}](%{project.url}).' };
  try {
    assert.deepEqual(issueJob(inProject).pr, { title: 'Add the thing! (part of P-COU-7)', body: `Closes [COU-12](https://linear.app/couchy/issue/COU-12/add-the-thing) of Graph functions.\n${BODY_END}`, labels: ['kind/item'] });
    const alone = item(14, 'unstarted', { project: null, projectSlug: null, projectIdentifier: null, projectName: null });
    assert.equal(issueJob(alone).pr.title, 'Item 14', 'in no project, the part in brackets that names it is left out');
  } finally {
    config.issues.branching.pulls = was;
  }
});

test('the sweep keeps an agents\' PR\'s title and the top of its body to issues.branching.pulls, and leaves the rest', async () => {
  const edits: Untyped[] = [];
  const gh = { editIssue: async (n: number, patch: Untyped) => { edits.push({ n, ...patch }); } };
  const it = item(12, 'started', { title: 'Add the thing' });
  const pull = (body: string, more: Untyped = {}): Untyped => ({ number: 7, title: 'Add the thing', body, head: { ref: 'issue/COU-12/add-the-thing' }, base: { ref: 'main' }, ...more });
  const current = `Closes COU-12.\n${BODY_END}\n\nDid the thing.`;
  assert.deepEqual(await keepIssuePulls(gh, [{ pull: pull(current), items: [it] }]), [], 'as the settings have it: no request');
  const was = config.issues.branching.pulls;
  config.issues.branching.pulls = { ...was, title: '%{issue.name} (part of %{project.id})', body: 'Closes %{issue.id}, in %{project.name}.' };
  try {
    const lines = await keepIssuePulls(gh, [{ pull: pull(current), items: [it] }]);
    assert.deepEqual(lines, ['#7: its title and the top of its body follow issues.branching.pulls for COU-12.']);
    assert.deepEqual(edits.at(-1), { n: 7, title: 'Add the thing (part of P-COU-7)', body: `Closes COU-12, in Graph functions.\n${BODY_END}\n\nDid the thing.` }, 'a template changed applies; the agent\'s text below is kept');
    // A body from before the mark: a first line that only closes the item was the old top; anything else stays below the new one.
    await keepIssuePulls(gh, [{ pull: pull('Closes COU-12\n\nDid the thing.'), items: [it] }]);
    assert.equal(edits.at(-1).body, `Closes COU-12, in Graph functions.\n${BODY_END}\n\nDid the thing.`);
    await keepIssuePulls(gh, [{ pull: pull('## Summary\nCloses COU-12'), items: [it] }]);
    assert.equal(edits.at(-1).body, `Closes COU-12, in Graph functions.\n${BODY_END}\n\n## Summary\nCloses COU-12`);
    await keepIssuePulls(gh, [{ pull: pull('Closes COU-12 (part of COU-11)'), items: [it] }]);
    assert.match(edits.at(-1).body, /\n\nCloses COU-12 \(part of COU-11\)$/, 'a part keeps saying what it is part of');
    // Not one that closes no item, or several, or a project's own PR.
    const before = edits.length;
    await keepIssuePulls(gh, [
      { pull: pull('Part of COU-12'), items: [it] },
      { pull: pull('Closes COU-12, COU-13'), items: [it, item(13, 'started')] },
      { pull: pull('Closes COU-12', { head: { ref: 'project/P-COU-7/graph-functions-abc' }, base: { ref: 'main' } }), items: [it] },
    ]);
    assert.equal(edits.length, before);
  } finally {
    config.issues.branching.pulls = was;
  }
});
