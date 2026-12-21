// node --test
// The contract every function (lib/functions/) is held to, and what the engine
// does with a role's functions, whatever they are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FUNCTIONS as REGISTRY, functionCommands as commandsOf } from '../lib/functions/index.ts';
import { ITEM_COMMANDS } from '../lib/breakdown.ts';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoles, rolesFrom } from '../lib/roles/index.ts';
import { nextAcross, next as nextIn, roleNamed, run, runnerOf } from './runner.ts';
import { run as tick } from '../lib/roles/tick.ts';
import { config, loadConfig } from '../lib/config.ts';
import { snapshot } from '../lib/snapshot.ts';
import { USAGE } from '../lib/commands.ts';
import { DESK } from '../lib/rules.ts';
import { STAGES } from '../lib/trackers/index.ts';
import type { Untyped } from './untyped.ts';
// The tests hand the functions fakes: a view with only the reads one makes, a ctx with only what it reads.
const FUNCTIONS: Record<string, Untyped> = REGISTRY;
const functionCommands = (fns?: Untyped[]) => commandsOf(fns);

const root = fileURLToPath(new URL('..', import.meta.url));

const ago = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
const L = (...names) => names.map((name) => ({ name }));
const issue = (number, labels = ['swarm/focus'], extra = {}) => ({ number, title: `Issue ${number}`, state: 'open', stage: 'unstarted', labels: L(...labels), created_at: ago(100), updated_at: ago(100), ...extra });
const pull = (number, labels, extra = {}) => ({ number, title: `PR ${number}`, labels: L(...labels), draft: false, body: '', head: { sha: `sha${number}`, ref: `b${number}` }, user: { login: 'owner' }, created_at: ago(1), ...extra });
const verdict = (v) => ({ body: `<!-- agent: grok verdict: ${v} -->`, state: 'COMMENTED', user: { login: 'owner', type: 'User' }, submitted_at: ago(0.5), trusted: true });

/** A repository that answers reads and refuses every write, unless `writes` lets it. */
function repo({ name = 'getcouchy/couchy', issues = [], pulls = [], qa = [], reviews = {}, checks = {}, writes = false }: Untyped = {}) {
  const log = [];
  const find = (n) => [...issues, ...qa, ...pulls].find((i) => i.number === n);
  const write = (what) => async (n, label) => {
    if (!writes) throw new Error(`${what} ${n}: a function wrote`);
    log.push(`${what} ${n} ${label ?? ''}`.trim());
    const i = find(n);
    if (what === 'add' && !i.labels.some((l) => l.name === label)) i.labels.push({ name: label });
    if (what === 'remove') i.labels = i.labels.filter((l) => l.name !== label);
  };
  return {
    log,
    repo: name,
    openPulls: async () => pulls,
    closedPulls: async () => [],
    openIssues: async (labels = []) => issues.filter((i) => i.state === 'open' && labels.every((l) => i.labels.some((x) => x.name === l))),
    inQA: async () => qa,
    subIssues: async () => [],
    requiredChecks: async () => [],
    checks: async (sha) => checks[sha] ?? [],
    reviews: async (n) => reviews[n] ?? [],
    commit: async () => ({ commit: { committer: { date: ago(1) } } }),
    blockers: async () => [],
    blocking: async () => [],
    comments: async () => [],
    events: async () => [],
    issue: async (n) => structuredClone(find(n)),
    addLabel: write('add'),
    removeLabel: write('remove'),
    setStage: write('stage'),
    comment: write('comment'),
    editComment: write('edit'),
    createReview: async (n) => {
      if (!writes) throw new Error(`review ${n}: a function wrote`);
      log.push(`review ${n}`);
    },
  };
}

// Something for every function to find.
const board = (extra?) => repo({
  issues: [issue(1), issue(2), issue(3), issue(5, ['swarm/focus', 'swarm/needs/design']),
    issue(6, ['swarm/task-breakdown'], { stage: 'backlog' }), issue(7, ['swarm/tech-design'], { stage: 'backlog' }),
    issue(11, ['swarm/validation'], { body: 'Project: [P-COU-5: Shared albums](https://linear.app/couchy/project/shared-albums-abc123)' })],
  pulls: [
    pull(20, ['swarm/pr'], { body: 'Closes #9' }),
    pull(21, ['swarm/pr'], { body: 'Closes #8' }),
    pull(22, ['swarm/pr'], { body: 'Closes #2' }),
    pull(23, ['swarm/pr'], { body: 'Part of #3', draft: true }),
    pull(24, ['swarm/pr', 'conflicts-with-main'], { body: 'Closes #10' }),
  ],
  // Merged work in Review: closed, and a ui-review's until it has a verdict.
  qa: [issue('COU-30', ['area/app'], { stage: 'qa', state: 'closed' }), issue('COU-31', ['area/app', 'qa-verdict/pass'], { stage: 'qa', state: 'closed' })],
  checks: { sha20: [{ name: 'check', conclusion: 'failure' }] },
  reviews: { 21: [verdict('ok')] },
  ...extra,
});
const ctx = (over = {}) => ({ me: 'codex', can: new Set(), wrote: new Set(), skip: new Set(), scope: 'all', ...over });

test('every function keeps the contract: it reads, offers what it found, and writes nothing', async () => {
  for (const fn of Object.values(FUNCTIONS)) {
    // What the SwarmFunction type can't say: how a name is spelt, and that a command's usage starts with its name.
    for (const name of [fn.name, ...fn.jobs, ...Object.keys(fn.commands ?? {})]) assert.match(name, /^[a-z][a-z0-9-]*$/, `${fn.name}: ${name} is lower-case letters, digits and hyphens`);
    for (const [name, c] of Object.entries<Untyped>(fn.commands ?? {})) assert.ok(c.usage.startsWith(`${name} `), `${fn.name}: the usage of ${name} starts with "${name} "`);
    assert.ok(existsSync(join(root, 'templates', 'functions', `${fn.name}.md`)), `${fn.name}: its section of the protocol, templates/functions/${fn.name}.md`);
    if (fn.holds) assert.ok(fn.holds.every((s) => STAGES.includes(s)), fn.name);
    const view = snapshot(board());
    const candidates = await fn.candidates(view, ctx());
    assert.ok(candidates.some((c) => c.why === null), `${fn.name} finds its work on the board`);
    const firstSkipped = candidates.findIndex((c) => c.why !== null);
    if (firstSkipped >= 0) assert.ok(candidates.slice(firstSkipped).every((c) => c.why !== null), `${fn.name}: what can be taken comes first`);
    for (const c of candidates) {
      assert.ok(typeof c.ref === 'number' || typeof c.ref === 'string', `${fn.name}: a ref`);
      assert.ok(c.why === null || (typeof c.why === 'string' && c.why), `${fn.name}: why is null or says`);
      if (c.why !== null) continue;
      if (fn.locks && !c.mine) assert.equal(c.lock, c.ref, `${fn.name}: a locking function names what to lock`);
      const job = await c.offer();
      assert.ok(fn.jobs.includes(job.job), `${fn.name} hands out ${job.job}`);
      // The engine copies the candidate's lock onto the job and says whether it claimed it: offers write neither.
      assert.ok(!('lock' in job) && !('claimed' in job), `${fn.name}: its offer leaves lock and claimed to the engine`);
      if (fn.locks) assert.ok(c.lock != null, `${fn.name}: its candidate names its lock`);
    }
    // What it says is overdue, it says from reading alone, each line keyed and placed.
    const late = await fn.overdue?.(view, { now: Date.now() + 1000 * 3_600_000, limits: { ready: 4, review: 4, uiReview: 12, fix: 2, hold: 24 }, released: new Set() }) ?? [];
    for (const o of late) assert.ok(o.section && o.line && /^[a-z-]+:/.test(o.key), `${fn.name}: ${JSON.stringify(o)}`);
  }
});

// `satisfies` checks a candidate's offer() against its job type only for the fields that type lists: an
// offer whose return type is inferred compiles with a misspelt field (`reviewOnyl: true`). So each offer
// says the job it returns, or calls a function of the same file that does (docs/specs/2026-11-30-typescript.md,
// "Functions"). A test, not a lint rule: npm test needs nothing installed.
test('every offer names the job type it returns, so a misspelt field fails to compile', () => {
  const dir = fileURLToPath(new URL('../lib/functions/', import.meta.url));
  let offers = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(join(dir, file), 'utf8');
    for (const m of src.matchAll(/\boffer: (?:async )?\(\)(: Promise<\w+>)? => (\w+)?/g)) {
      offers += 1;
      if (m[1]) continue;
      const callee = m[2];
      const typed = callee && new RegExp(String.raw`(?:function ${callee}|const ${callee} = async )\([^)]*\): Promise<\w+>`).test(src);
      assert.ok(typed, `${file}: "${m[0]}…" returns a job of no named type: write offer: async (): Promise<TheOffer> => …`);
    }
  }
  assert.ok(offers >= 8, `found only ${offers} offers: the pattern no longer matches how they are written`);
});

test("two functions can't both have a command", () => {
  const good = { name: 'ping', summary: 'pings', jobs: ['ping'], on: 'pull', locks: false, passable: true, candidates: async () => [] };
  assert.throws(() => functionCommands([{ ...good, commands: { x: {} } }, { ...good, name: 'pong', commands: { x: {} } }]), /agent\.ts x: both ping and pong have it/);
});

test('every role names functions that exist, each once: these settings and the deployment\'s', () => {
  const roles = rolesFrom();
  // The deployment's roles, held to the deployment's own merge.keptBy, not these settings'.
  const deployment = loadConfig(join(root, 'swarm.config.json'));
  rolesFrom(deployment, {});
  const check = (settings, { file = null, keptBy = config.merge.keptBy }: Untyped = {}) => resolveRoles(settings, { file, keptBy, env: {} });
  for (const role of Object.keys(config.roles)) assert.ok(roles.get(role)!.functions.every(Boolean), role);
  assert.equal(roles.get('focus')!.scope, 'focus-first', 'under a name it had before');
  assert.equal(roles.get('architekt'), null, 'a role that isn\'t one');
  assert.equal(roles.default.name, 'general', 'the role when AGENT_ROLE is unset');
  assert.throws(() => check({ qa: { functions: ['ui-reveiw'] } }, { file: 'x.json' }), /x\.json: roles\.qa\.functions: no such function ui-reveiw \(there are fix, resolve, auto-merge/);
  // Who keeps auto-merge right must agree with the roles, both ways.
  const without = { general: { functions: ['fix', 'review', 'resume', 'start'] } };
  assert.throws(() => check(without, { file: 'x.json', keptBy: 'ticks' }), /merge\.keptBy is ticks, yet no role runs auto-merge/);
  assert.doesNotThrow(() => check(without, { keptBy: 'tools' }));
  assert.throws(() => check(config.roles, { file: 'x.json', keptBy: 'tools' }), /merge\.keptBy is tools, yet general, builder run auto-merge/);
  // A name that is no function never drops out of what is in use: what is left would decide who merges.
  assert.throws(() => check({ general: { functions: ['fix', 'automerge'] } }), /no such function automerge/);
  // The general role is the one a tick runs with AGENT_ROLE unset, so the settings must have one.
  assert.throws(() => check({ pm: { functions: ['breakdown', 'auto-merge'] } }), /no general role/);
  // A role can't put focus first among work that is neither in focus nor outside it.
  const walks = (scope) => ({ ...config.roles, qa: { functions: ['ui-review', 'start'], scope } });
  assert.throws(() => check(walks('focus-first'), { file: 'x.json' }), /x\.json: roles\.qa\.scope is focus-first, yet the work of ui-review is neither in focus nor outside it/);
  assert.doesNotThrow(() => check(walks('all')));
});

test('a role may have its own tick times, under the environment\'s', () => {
  assert.deepEqual(rolesFrom(config, {}).get('general')!.times, config.tick);
  config.roles.slow = { functions: ['tech-design'], scope: 'all', heartbeat: true, aliases: [], tick: { ceiling: 85 } };
  try {
    assert.deepEqual(rolesFrom(config, {}).get('slow')!.times, { ...config.tick, ceiling: 85 });
    // The environment's over both: AGENT_TICK_MINUTES and AGENT_TICK_CEILING, applied once, with the role.
    assert.deepEqual(rolesFrom(config, { AGENT_TICK_CEILING: '99', AGENT_TICK_MINUTES: '30' }).get('slow')!.times, { minutes: 30, ceiling: 99 });
  } finally {
    delete config.roles.slow;
  }
});

test('every role runs a whole tick through the loop: next, its jobs, and finish', async () => {
  for (const role of rolesFrom().all()) {
    // The board, with its requests as work items with keys, which a pm's and an architect's done read them by.
    const gh = board({
      writes: true,
      issues: [issue(1), issue(2), issue(3), issue(5, ['swarm/focus', 'swarm/needs/design']),
        issue('COU-6', ['swarm/task-breakdown'], { stage: 'backlog' }), issue('COU-7', ['swarm/tech-design'], { stage: 'backlog' })],
    });
    const worked = [];
    // An agent that works each job once, and judges that one it has worked already doesn't fit again.
    const lines = await tick(runnerOf({ clients: [gh], me: 'codex', role: role.name }), {
      fits: async (job: Untyped) => !worked.includes(`${job.job} ${job.lock ?? job.pull ?? job.issue}`),
      work: async (job: Untyped) => {
        worked.push(`${job.job} ${job.lock ?? job.pull ?? job.issue}`);
        if (worked.length > 30) throw new Error(`${role.name} never ends: ${worked.slice(-5).join(', ')}`);
        // What the job does, as far as the board shows it: auto-merge on, a hold's label on.
        const pr = (await gh.openPulls()).find((p) => p.number === job.pull);
        if (job.job === 'merge') pr.auto_merge = { merge_method: 'squash' };
        // What done takes, for a job whose function writes it: a review's verdict, a pm's or an architect's summary.
        const design = fileURLToPath(new URL('fixtures/design.md', import.meta.url));
        const done = { review: ['--verdict=ok', 'Meets its checks.'], 'task-breakdown': job.kind === 'tech-design' ? ['Wrote the design.', `--design=${design}`] : ['Broke it down.'] }[job.job] ?? [];
        return { done };
      },
    });
    assert.deepEqual([lines[0]!.cmd, lines.at(-1)!.cmd], ['next', 'finish'], role.name);
    assert.ok(lines.every((l) => l.role === role.name), `${role.name}: each line says its role`);
    const jobs = new Set(role.functions.flatMap((f) => f.jobs));
    assert.ok(worked.length && worked.every((w) => jobs.has(w.split(' ')[0])), `${role.name} works only its functions' jobs: ${worked.join(', ')}`);
    const held = [...await gh.openIssues(), ...await gh.openPulls()].filter((i) => i.labels.some((l) => l.name === 'swarm/agent/codex'));
    assert.deepEqual(held.map((i) => i.number), [], `${role.name}: every lock it took is off at the end`);
  }
});

test('a role runs its functions in order, and a builder what is in focus first', async () => {
  const roleJobs = async (role, over?) => (await nextIn(board(over), { me: 'codex', role, doClaim: false })).job;
  assert.equal(await roleJobs('general'), 'fix');
  assert.equal(await roleJobs('pm'), 'task-breakdown');
  assert.equal((await nextIn(board(), { me: 'codex', role: 'architect', doClaim: false })).kind, 'tech-design');
  // PR 20 closes #9, which isn't in focus: a builder leaves it, and its merge, to the others while it has work in focus.
  assert.equal(await roleJobs('builder'), 'implement');
  assert.equal((await nextIn(board(), { me: 'codex', role: 'builder', doClaim: false })).pull, 23);
});

test('a work item in a project is built on its project\'s branch: the job says which base its PR goes into', async () => {
  const inProject = issue(1, undefined, { project: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' });
  const job = await nextIn(repo({ issues: [inProject] }), { me: 'codex', role: 'general', doClaim: false });
  assert.deepEqual([job.job, job.issue, job.base], ['implement', 1, 'project/P-COU-7/graph-functions-abc']);
  const plain = await nextIn(repo({ issues: [issue(1)] }), { me: 'codex', role: 'general', doClaim: false });
  assert.equal(plain.base, undefined, 'work in no project goes into the base branch as before');
  // Picked back up from a lock a dead tick left, before any PR: the same base.
  const held = issue(1, ['swarm/focus', 'swarm/agent/codex'], { project: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' });
  const again = await nextIn(repo({ issues: [held] }), { me: 'codex', role: 'general', doClaim: false });
  assert.deepEqual([again.job, again.resumed, again.base], ['implement', true, 'project/P-COU-7/graph-functions-abc']);
  // A tracker with no Code Complete state has nowhere to put work merged into a project's branch: it is built on the base branch.
  const noState = await nextIn({ ...repo({ issues: [inProject] }), hasStage: async () => false }, { me: 'codex', role: 'general', doClaim: false });
  assert.deepEqual([noState.job, noState.base], ['implement', undefined]);
  // Projects shipped the old way (projects.branching.strategy: none): started or picked back up, the job names no base.
  config.projects.branching.strategy = 'none';
  try {
    const started = await nextIn(repo({ issues: [inProject] }), { me: 'codex', role: 'general', doClaim: false });
    const resumed = await nextIn(repo({ issues: [held] }), { me: 'codex', role: 'general', doClaim: false });
    assert.deepEqual([started.job, started.base, resumed.resumed, resumed.base], ['implement', undefined, true, undefined]);
  } finally {
    config.projects.branching.strategy = 'project_branches';
  }
});

test('resolve takes a PR whose only need is its conflict; fix takes one that needs more, and resolves the conflict while there', async () => {
  const conflict = ['swarm/pr', 'conflicts-with-main'];
  const view = snapshot(repo({
    pulls: [pull(30, conflict), pull(31, conflict), pull(32, [...conflict, 'swarm/hold'])],
    checks: { sha31: [{ name: 'check', conclusion: 'failure' }] },
  }));
  const offers = async (fn) => Promise.all((await FUNCTIONS[fn].candidates(view, ctx())).map((c) => c.offer()));
  assert.deepEqual((await offers('resolve')).map((j) => [j.job, j.pull, j.branch, j.reasons]), [['resolve', 30, 'b30', ['conflicts with main']]]);
  assert.deepEqual((await offers('fix')).map((j) => [j.pull, j.reasons]), [[31, ['conflicts with main', 'failed checks: check']]]);
});

test('a project\'s own PR is in focus through its items, and its fix goes into a PR of its own, not onto the project\'s branch', async () => {
  const done = issue(1, undefined, { stage: 'code-complete', project: 'p1', projectSlug: 'abc', projectIdentifier: 'P-COU-7', projectName: 'Graph functions' });
  const ship = pull(80, ['swarm/pr'], { title: 'Ship Graph functions', body: 'Merges the project.\n\n- 1: Issue 1', head: { sha: 'sha80', ref: 'project/P-COU-7/graph-functions-abc' }, base: { ref: 'main' } });
  const job = await nextIn(repo({ issues: [done], pulls: [ship], checks: { sha80: [{ name: 'web-smoke', conclusion: 'failure' }] } }), { me: 'codex', role: 'builder', doClaim: false });
  assert.deepEqual([job.job, job.pull, job.branch, job.reasons], ['fix', 80, 'project/P-COU-7/graph-functions-abc', ['failed checks: web-smoke']]);
  assert.match(job.how, /Fix this on a branch from it, in a pull request into it/);
  // Its conflict with main is resolved on the project's branch itself, by a merge commit pushed to it.
  const conflicted = { ...ship, labels: [{ name: 'swarm/pr' }, { name: 'conflicts-with-main' }] };
  const resolve = await nextIn(repo({ issues: [done], pulls: [conflicted] }), { me: 'grok', role: 'builder', doClaim: false });
  assert.deepEqual([resolve.job, resolve.pull, resolve.branch, resolve.reasons], ['resolve', 80, 'project/P-COU-7/graph-functions-abc', ['conflicts with main']]);
  assert.match(resolve.how, /push that merge commit to the project's branch itself/);
});

test('a focus-first role takes no request outside focus, not even one it holds, while work in focus is left', async () => {
  config.roles.shaper = { functions: ['breakdown', 'start'], scope: 'focus-first', heartbeat: true, aliases: [] };
  try {
    // #6 waits for task breakdown outside focus with codex's lock on it; #1 is ready in focus.
    const held = issue(6, ['swarm/task-breakdown', 'swarm/agent/codex'], { stage: 'backlog' });
    let job = await nextIn(repo({ issues: [issue(1), held] }), { me: 'codex', role: 'shaper', doClaim: false });
    assert.deepEqual([job.job, job.issue], ['implement', 1]);
    job = await nextIn(repo({ issues: [held] }), { me: 'codex', role: 'shaper', doClaim: false });
    assert.deepEqual([job.job, job.issue, job.resumed], ['task-breakdown', 6, true], 'with nothing in focus left, it picks it back up');
  } finally {
    delete config.roles.shaper;
  }
});

// A line's `ready`: the role's choice over these repositories, then ready() over what it reported it chose from.
async function readyCounts(clients: Untyped[], { role, me, except = null }: Untyped): Promise<Untyped> {
  const r = roleNamed(role);
  const opts = { me, can: new Set<string>(), wrote: new Map(), skip: new Set<string>() };
  let from: Untyped;
  await r.choose(clients.map((c) => snapshot(c)), { ...opts, doClaim: false, onChoice: (f) => { from = f; } });
  return r.ready(from.views, { ...opts, asked: from.asked, except });
}

test('what a builder chose from is counted in focus while any is left there, and beyond it only then', async () => {
  const outside = (n) => issue(n, []);
  const mixed = [repo({ issues: [issue(1), outside(40), outside(41)] })];
  assert.equal((await readyCounts(mixed, { me: 'codex', role: 'builder' })).start, 1, 'the one in focus: the rest was not on offer');
  const dry = () => [repo({ issues: [outside(40), outside(41)] })];
  assert.equal((await readyCounts(dry(), { me: 'codex', role: 'builder' })).start, 2);
  assert.equal((await readyCounts(dry(), { me: 'codex', role: 'builder', except: { repo: 'getcouchy/couchy', refs: [40] } })).start, 1, 'besides the job it was offered');
  assert.equal((await readyCounts(dry(), { me: 'codex', role: 'general' })).start, 0, 'a general tick starts nothing outside focus');
});

test('a new function and role need nothing of the engine', async () => {
  const ping = {
    name: 'ping', summary: 'pings', jobs: ['ping'], on: 'pull', locks: true, passable: true,
    candidates: async (view) => (await view.openPulls()).map((p) => ({ ref: p.number, why: p.draft ? 'a draft' : null, focus: null, lock: p.number, offer: async () => ({ job: 'ping', pull: p.number }) })),
    idle: () => 'nothing to ping',
  };
  FUNCTIONS.ping = ping;
  config.roles.pinger = { functions: ['ping'], scope: 'all', heartbeat: true, aliases: [] };
  try {
    const gh = repo({ pulls: [pull(30, ['swarm/pr'], { draft: true }), pull(31, ['swarm/pr'])], writes: true });
    const job = await nextIn(gh, { me: 'codex', role: 'pinger' });
    assert.deepEqual([job.job, job.pull, job.claimed], ['ping', 31, true]);
    assert.deepEqual(gh.log, ['add 31 swarm/agent/codex']);
    const none = await nextIn(repo({ pulls: [pull(30, ['swarm/pr'], { draft: true })] }), { me: 'codex', role: 'pinger' });
    assert.deepEqual(none, { job: 'none', why: 'nothing to ping', skipped: [{ issue: 30, why: 'a draft' }] });
  } finally {
    delete FUNCTIONS.ping;
    delete config.roles.pinger;
  }
});

test('across repositories: each function before the next, then weight, then the earlier repository', async () => {
  const ok = { 21: [verdict('ok')] };
  // The home repository has a PR to merge; the other one a PR to take auto-merge off.
  const home = () => repo({ pulls: [pull(21, ['swarm/pr'], { body: 'Closes #8' })], reviews: ok });
  const other = () => repo({ name: 'getcouchy/couchy-agent', pulls: [pull(21, ['swarm/pr', 'swarm/hold'], { body: 'Closes #8', auto_merge: {} })], reviews: ok });
  let job = await nextAcross([home(), other()], { me: 'codex', doClaim: false });
  assert.deepEqual([job.repo, job.job], ['getcouchy/couchy-agent', 'hold'], 'taking auto-merge off weighs more');
  // A fix anywhere comes before either.
  const red = repo({ name: 'o/r', pulls: [pull(5, ['swarm/pr'])], checks: { sha5: [{ name: 'check', conclusion: 'failure' }] } });
  job = await nextAcross([home(), other(), red], { me: 'codex', doClaim: false });
  assert.deepEqual([job.repo, job.job], ['o/r', 'fix']);
  // Equal weight: the earlier repository.
  job = await nextAcross([home(), repo({ name: 'o/r', pulls: [pull(21, ['swarm/pr'], { body: 'Closes #8' })], reviews: ok })], { me: 'codex', doClaim: false });
  assert.deepEqual([job.repo, job.job], ['getcouchy/couchy', 'merge']);
});

test("a line names the role and the function, and what each of the role's functions could take besides", async () => {
  const { out, event } = await run('next', ['--look'], { clients: [board()], me: 'codex', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.deepEqual([out.job, out.function, out.issue], ['task-breakdown', 'breakdown', 6], 'the agent reads it too');
  const line = await event();
  assert.deepEqual([line.role, line.job, line.function, line.number, line.ready], ['pm', 'task-breakdown', 'breakdown', 6, { breakdown: 0 }]);
  assert.equal('queue' in line, false, 'a role that starts no work item has no queue of them');
});

test('waiting offers what next --look would, and writes nothing: no heartbeat, no lock, and no name needed', async () => {
  const withDesk = () => board({ issues: [issue(90, [DESK]), issue(6, ['swarm/task-breakdown'], { stage: 'backlog' })], writes: true });
  const looked = withDesk();
  const look = await run('next', ['--look'], { clients: [looked], me: 'codex', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.match(looked.log.join('\n'), /^comment 90 .*agent-heartbeat: codex/s, 'next --look leaves its heartbeat');
  const quiet = withDesk();
  const { out, event } = await run('waiting', [], { clients: [quiet], me: '', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.deepEqual([out.job, out.function, out.issue], [look.out.job, look.out.function, 6]);
  assert.deepEqual(quiet.log, []);
  assert.equal(event, null);
  const idle = await run('waiting', [], { clients: [repo({ issues: [issue(90, [DESK])] })], me: '', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.equal(idle.out.job, 'none');
  assert.ok(idle.out.why);
});

test("candidates lists what each of the role's functions could act on, takeable or not, and writes nothing", async () => {
  const quiet = board({ writes: true });
  const { out, event } = await run('candidates', [], { clients: [quiet], me: '', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.equal(out.role, 'pm');
  const first = out.candidates.find((c) => c.why === null);
  assert.deepEqual([first.function, first.repo, first.ref, first.title], ['breakdown', 'getcouchy/couchy', 6, 'Issue 6'], 'the one waiting offers is listed first');
  assert.deepEqual(quiet.log, []);
  assert.equal(event, null);
});

test("a function's own commands: #58's file-design and return-design are breakdown's, and return-design hands on to tech-design", () => {
  const own = functionCommands();
  assert.deepEqual(Object.fromEntries(Object.entries(own).map(([name, c]) => [name, [c.function, c.handsTo ?? null]])), {
    'file-design': ['breakdown', null],
    'return-design': ['breakdown', 'tech-design'],
    checklist: ['validation', null],
  });
  for (const c of Object.values(own)) if (c.handsTo) assert.ok(FUNCTIONS[c.handsTo], `${c.function} hands on to ${c.handsTo}, which is a function`);
  const core = ['next', 'waiting', 'candidates', 'more', 'finish', 'claim', 'release', 'needs-human', 'hold', 'roles', ...ITEM_COMMANDS];
  assert.deepEqual(Object.keys(own).filter((name) => core.includes(name)), [], 'no function shadows a command every tick has');
  assert.match(USAGE, /\| file-design <key> --design=<tech-design\.md> \| return-design <key> "<the entries, and what each lacks>" \[--design-item=<key>\] \| checklist <key>$/);
});

test("return-design's line names its function, the lock it took off, and what it handed to the architect's", async () => {
  const repoName = 'getcouchy/couchy';
  const items = {
    'COU-7': { number: 'COU-7', key: 'COU-7', title: 'Task breakdown: notes', stage: 'unstarted', body: 'File the design. Technical design: COU-3.', labels: L('swarm/task-breakdown', 'swarm/agent/claude-pm-1') },
    'COU-3': { number: 'COU-3', key: 'COU-3', title: 'Technical design: notes', stage: 'qa', body: '', labels: L('swarm/tech-design') },
  };
  const log = [];
  const gh = {
    repo: repoName,
    openPulls: async () => [],
    issue: async (k) => structuredClone(items[k]),
    seen: (k) => items[k],
    comment: async (k) => { log.push(`comment ${k}`); },
    setStage: async (k, stage) => { log.push(`stage ${k} ${stage}`); items[k].stage = stage; return stage; },
    removeLabel: async (k, name) => { log.push(`remove ${k} ${name}`); },
  };
  const { out, event } = await run('return-design', ['COU-7', 'Entry 2 lacks Scope.'], { clients: [gh], me: 'claude-pm-1', can: new Set(), role: 'pm', ceiling: 45, minutes: 20, entry: 'agent.ts' });
  assert.deepEqual(out, { key: 'COU-7', returnedTo: 'COU-3', stage: 'started', released: ['COU-7'] });
  assert.deepEqual(log, ['comment COU-3', 'stage COU-3 unstarted', 'comment COU-7', 'stage COU-7 started', 'remove COU-7 swarm/agent/claude-pm-1']);
  const { v, at, rateLimitRemaining, ...line } = await event();
  assert.deepEqual(line, {
    cmd: 'return-design', role: 'pm', repo: repoName, number: 7, type: 'issue', key: 'COU-7', title: 'Task breakdown: notes', function: 'breakdown',
    released: [{ repo: repoName, number: 7, type: 'issue', key: 'COU-7' }],
    handedTo: { function: 'tech-design', repo: repoName, number: 3, type: 'issue', key: 'COU-3', title: 'Technical design: notes' },
  });
  // Handed on, it is the architect's: tech-design offers it from Todo, and no pm tick takes the parked item.
  const view = snapshot({ ...gh, openIssues: async () => Object.values(items).map((i) => ({ ...i, state: 'open', created_at: ago(9) })), subIssues: async () => [], blockers: async () => [], blocking: async () => [] });
  const architect = await FUNCTIONS['tech-design'].candidates(view, ctx({ me: 'claude-architect-1' }));
  assert.deepEqual(architect.filter((c) => c.why === null).map((c) => c.ref), ['COU-3']);
  const pm = await FUNCTIONS.breakdown.candidates(view, ctx({ me: 'claude-pm-2' }));
  assert.deepEqual(pm.map((c) => [c.ref, c.why]), [['COU-7', 'in started: task breakdown is for Backlog and Todo']]);
});

test('a role scoped to focus takes no pm or architect work outside it', async () => {
  const gh = repo({ issues: [issue(6, ['swarm/task-breakdown'], { stage: 'backlog' }), issue(9, ['swarm/task-breakdown', 'swarm/focus'], { stage: 'backlog' })] });
  const all = await FUNCTIONS.breakdown.candidates(snapshot(gh), ctx());
  assert.deepEqual(all.filter((c) => c.why === null).map((c) => c.ref), [9, 6]);
  const focus = await FUNCTIONS.breakdown.candidates(snapshot(gh), ctx({ scope: 'focus' }));
  assert.deepEqual(focus.filter((c) => c.why === null).map((c) => c.ref), [9]);
});

test('jobs/reviewed.ts stops on settings whose roles name a function there isn\'t, before it touches a PR', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-config-'));
  const file = join(dir, 'swarm.config.json');
  writeFileSync(file, JSON.stringify({ repos: ['o/r'], roles: { general: { functions: ['fix', 'automerge', 'review'] } } }));
  const run = spawnSync(process.execPath, ['jobs/reviewed.ts'], { cwd: root, env: { PATH: process.env.PATH, SWARM_CONFIG: file, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' }, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /roles\.general\.functions: no such function automerge/);
});
