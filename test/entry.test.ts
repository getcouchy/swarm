// The scripts at the top are .ts files behind .mjs shims (docs/specs/2026-11-30-typescript.md,
// "The scripts move to .ts, through shims that come out"). Other repositories, the chart and
// old clones run the .mjs by path, so these hold each shim to its form and check that what
// runs through one is what runs without it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOf } from '../agent.ts';
import { isEntry } from '../lib/entry.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SCRIPTS = ['agent', 'bots', 'design', 'page', 'render', 'reviewed', 'sweep'];
const env = { PATH: process.env.PATH, SWARM_CONFIG: process.env.SWARM_CONFIG, AGENT_NO_SYNC: '1' };

test('every .mjs at the top is a shim of its .ts, and every .ts exports main', async () => {
  const shims = readdirSync(root).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual(shims, SCRIPTS);
  for (const name of SCRIPTS) {
    const shim = readFileSync(join(root, `${name}.mjs`), 'utf8');
    // The Node check comes before the import, and the import is dynamic: a static one would load first.
    assert.ok(shim.indexOf('process.features.typescript') < shim.indexOf(`await import('./${name}.ts')`), `${name}.mjs checks Node before it imports ${name}.ts`);
    assert.doesNotMatch(shim, /^import /m, `${name}.mjs has no static import`);
    assert.match(shim, /await main\(process\.argv\.slice\(2\), \{ self: new URL\(import\.meta\.url\) \}\);/);
    assert.equal(typeof (await import(`../${name}.ts`)).main, 'function', `${name}.ts exports main`);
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
  for (const name of SCRIPTS) {
    const source = readFileSync(join(root, `${name}.ts`), 'utf8');
    assert.match(source, /^if \(isEntry\(import\.meta\)\) await main\(/m, `${name}.ts runs main through isEntry`);
    assert.doesNotMatch(source, /if \(import\.meta\.main\)/, `${name}.ts doesn't read import.meta.main itself`);
  }
});

// bots.test.ts runs git-setup through bots.mjs and bots.ts: each writes the file it was run by.

test('a copy of the tools with no node_modules, as toolsFromMain() makes one, runs through its shim', () => {
  const copy = mkdtempSync(join(tmpdir(), 'swarm-tools-'));
  try {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const f of files) cpSync(join(root, f), join(copy, f), { recursive: true });
    const run = spawnSync(process.execPath, [join(copy, 'agent.mjs'), 'roles'], { cwd: copy, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).default, 'general');
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
