// The scripts at the top are .ts files behind .mjs shims (docs/specs/2026-11-30-typescript.md,
// "The scripts move to .ts, through shims that come out"). Other repositories, the chart and
// old clones run the .mjs by path, so these hold each shim to its form and check that what
// runs through one is what runs without it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOf, viaOf } from '../agent.ts';
import { isEntry } from '../lib/entry.ts';
import { mendClone } from '../lib/preflight.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
// Each shim, and the .ts it runs now: who runs a script decides where it lives (README.md, "Who runs which script").
const SHIMS: Record<string, string[]> = {
  agent: ['agent.ts'], bots: ['identity.ts', 'scripts/bots.ts'], design: ['design.ts'],
  page: ['jobs/page.ts'], render: ['scripts/render.ts'], reviewed: ['jobs/reviewed.ts'], sweep: ['jobs/sweep.ts'],
};
const env = { PATH: process.env.PATH, SWARM_CONFIG: process.env.SWARM_CONFIG, AGENT_NO_SYNC: '1' };

test('every .mjs at the top is a shim of its .ts, and every .ts exports main', async () => {
  const shims = readdirSync(root).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual(shims, Object.keys(SHIMS).sort());
  for (const [name, targets] of Object.entries(SHIMS)) {
    const shim = readFileSync(join(root, `${name}.mjs`), 'utf8');
    // The Node check comes before the import, and the import is dynamic: a static one would load first.
    assert.ok(shim.indexOf('process.features.typescript') < shim.indexOf('await import('), `${name}.mjs checks Node before it imports`);
    assert.doesNotMatch(shim, /^import /m, `${name}.mjs has no static import`);
    assert.match(shim, /await main\(process\.argv\.slice\(2\), \{ self: new URL\(import\.meta\.url\) \}\);/);
    for (const target of targets) {
      assert.ok(shim.includes(`'${target}'`) || shim.includes(`'./${target}'`), `${name}.mjs runs ${target}`);
      assert.equal(typeof (await import(`../${target}`)).main, 'function', `${target} exports main`);
    }
  }
});

test('a shim says on stderr which .ts to run instead, and still runs it', () => {
  const run = spawnSync(process.execPath, ['design.mjs'], { cwd: root, env, encoding: 'utf8' });
  assert.match(run.stderr, /^design\.mjs: run design\.ts instead; this file goes away\.\n/);
  for (const [cmd, target] of [['create', 'scripts/bots.ts'], ['env', 'identity.ts']]) {
    const bots = spawnSync(process.execPath, ['bots.mjs', cmd, 'NOT A NAME'], { cwd: root, env, encoding: 'utf8' });
    assert.match(bots.stderr, new RegExp(`^bots\\.mjs: run ${target.replace('.', '\\.')} instead`), `bots.mjs ${cmd}`);
    assert.match(bots.stderr, /is not an agent name/, `bots.mjs ${cmd} ran ${target}`);
  }
});

test('agent.mjs and agent.ts both print the roles, once each', () => {
  for (const script of ['agent.mjs', 'agent.ts']) {
    const run = spawnSync(process.execPath, [script, 'roles'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    // One JSON document: main ran once, not by the shim and again by import.meta.main.
    assert.equal(JSON.parse(run.stdout).default, 'general');
  }
});

test('the commands a job carries name the file the agent ran, from where it ran it', () => {
  const swarm = join(tmpdir(), 'work', 'swarm');
  assert.equal(entryOf(pathToFileURL(join(swarm, 'agent.mjs')), { cwd: join(tmpdir(), 'work', 'couchy'), env: {} }), '../swarm/agent.mjs');
  assert.equal(entryOf(pathToFileURL(join(swarm, 'agent.ts')), { cwd: swarm, env: {} }), 'agent.ts');
  // A copy run from origin/main is handed the original's path.
  assert.equal(entryOf(pathToFileURL('/tmp/swarm-tools-0123/agent.mjs'), { cwd: swarm, env: { SWARM_ENTRY: '../swarm/agent.mjs' } }), '../swarm/agent.mjs');
});

test('a script runs its command line when it is the file Node was given, on a Node with no import.meta.main too', () => {
  const file = join(root, 'agent.ts');
  const url = pathToFileURL(file).href;
  // Node 22.18, and 24.2 onward: import.meta.main says, whatever the path.
  assert.equal(isEntry({ main: true, url }, ['node', join(root, 'elsewhere.ts')]), true);
  assert.equal(isEntry({ main: false, url }, ['node', file]), false, 'imported: by its shim, or a test');
  // Node 23.6 to 24.1 run TypeScript with no import.meta.main: the path decides, so the script still runs.
  assert.equal(isEntry({ url }, ['node', file]), true);
  assert.equal(isEntry({ url }, ['node', join(root, 'agent.mjs')]), false, 'the shim was run: it calls main itself');
  assert.equal(isEntry({ url }, ['node', join(root, 'no-such-file.ts')]), false);
  assert.equal(isEntry({ url }, ['node']), false);
  // Every script asks this way, never import.meta.main alone.
  for (const script of Object.values(SHIMS).flat()) {
    const source = readFileSync(join(root, script), 'utf8');
    assert.match(source, /^if \(isEntry\(import\.meta\)\) await main\(/m, `${script} runs main through isEntry`);
    assert.doesNotMatch(source, /if \(import\.meta\.main\)/, `${script} doesn't read import.meta.main itself`);
  }
});

// bots.test.ts runs git-setup through bots.mjs and identity.ts: either way the helper names identity.ts.

test('a command through the shim says so on its event line; one run directly does not', () => {
  const swarm = join(tmpdir(), 'work', 'swarm');
  const ran = (script: string, env = {}) => viaOf(entryOf(pathToFileURL(script), { cwd: join(tmpdir(), 'work', 'couchy'), env }));
  assert.equal(ran(join(swarm, 'agent.mjs')), 'agent.mjs');
  assert.equal(ran(join(swarm, 'agent.ts')), null);
  // A stale clone hands the command to origin/main's copy by its agent.ts: what the agent typed still decides.
  assert.equal(ran('/tmp/swarm-tools-0123/agent.ts', { SWARM_ENTRY: '../swarm/agent.mjs' }), 'agent.mjs');
  assert.equal(ran('/tmp/swarm-tools-0123/agent.ts', { SWARM_ENTRY: '../swarm/agent.ts' }), null);
  // An older clone hands it to the copy's shim, having been run by its own agent.ts or agent.mjs.
  assert.equal(ran('/tmp/swarm-tools-0123/agent.mjs', { SWARM_ENTRY: '../swarm/agent.mjs' }), 'agent.mjs');
  // agents.test.ts holds the line itself to the golden file, a line through the shim among them.
});

test('a copy of the tools with no node_modules, as toolsFromMain() makes one, runs: its agent.ts, and old clones\' way in, its shim', () => {
  const copy = mkdtempSync(join(tmpdir(), 'swarm-tools-'));
  try {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const f of files) cpSync(join(root, f), join(copy, f), { recursive: true });
    for (const script of ['agent.ts', 'agent.mjs']) {
      const run = spawnSync(process.execPath, [join(copy, script), 'roles'], { cwd: copy, env, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(JSON.parse(run.stdout).default, 'general', script);
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

/** A clone of a repository whose origin is one commit ahead of it, as an old clone of the tools is. */
function staleClone() {
  const dir = mkdtempSync(join(tmpdir(), 'mend-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(dir, 'init', '-q', '-b', 'main', 'origin');
  writeFileSync(join(dir, 'origin', 'agent.mjs'), 'old\n');
  git(join(dir, 'origin'), 'add', '.');
  git(join(dir, 'origin'), 'commit', '-qm', 'old');
  git(dir, 'clone', '-q', 'origin', 'swarm');
  writeFileSync(join(dir, 'origin', 'agent.ts'), 'new\n');
  git(join(dir, 'origin'), 'add', '.');
  git(join(dir, 'origin'), 'commit', '-qm', 'new');
  return { clone: join(dir, 'swarm'), head: () => git(join(dir, 'swarm'), 'log', '-1', '--format=%s'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('origin/main\'s copy brings the old clone it was handed off from forward, and leaves a dirty one as it is', () => {
  const clean = staleClone();
  try {
    assert.match(mendClone(join(clean.clone, 'agent.mjs')), /brought .*swarm forward to origin\/main \(\w+ -> \w+\); its next command runs its own tools/);
    assert.equal(clean.head(), 'new');
    assert.match(mendClone(join(clean.clone, 'agent.mjs')), /is at origin\/main/);
  } finally {
    clean.done();
  }
  const dirty = staleClone();
  try {
    writeFileSync(join(dirty.clone, 'agent.mjs'), 'edited\n');
    assert.match(mendClone(join(dirty.clone, 'agent.mjs')), /left .*swarm as it is \(uncommitted changes\); .*git -C .*swarm pull/);
    assert.equal(dirty.head(), 'old', 'not moved');
  } finally {
    dirty.done();
  }
});

test('a clone the copy has to leave alone is asked once: no second fetch and no second line while it stands the same', () => {
  const stale = staleClone();
  // The copy's own directory, where it notes how the clone stood.
  const marks = mkdtempSync(join(tmpdir(), 'mend-marks-'));
  const ran: string[] = [];
  const git = (...args: string[]) => {
    ran.push(args[0]!);
    return execFileSync('git', args, { cwd: stale.clone, encoding: 'utf8', stdio: 'pipe' }).trim();
  };
  const mend = () => {
    ran.length = 0;
    return mendClone(join(stale.clone, 'agent.mjs'), git, { marks });
  };
  try {
    writeFileSync(join(stale.clone, 'agent.mjs'), 'edited\n');
    assert.match(mend() ?? '', /left .*swarm as it is \(uncommitted changes\)/);
    assert.ok(ran.includes('fetch'), 'the first command asks origin');
    assert.equal(mend(), null, 'the next command of the tick says nothing');
    assert.ok(!ran.includes('fetch'), 'and fetches nothing');
    // The edit goes: the clone stands another way, so the copy asks again, and now it can move it.
    git('checkout', '--', 'agent.mjs');
    assert.match(mend() ?? '', /brought .*swarm forward to origin\/main/);
    assert.equal(stale.head(), 'new');
    // With nowhere to keep a note, every command asks, as before.
    const again = staleClone();
    try {
      writeFileSync(join(again.clone, 'agent.mjs'), 'edited\n');
      for (let i = 0; i < 2; i += 1) assert.match(mendClone(join(again.clone, 'agent.mjs')) ?? '', /left .*swarm as it is/);
    } finally {
      again.done();
    }
  } finally {
    stale.done();
    rmSync(marks, { recursive: true, force: true });
  }
});
