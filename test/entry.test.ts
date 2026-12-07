// Each script is a .ts that Node runs as it is: these check that each exports main, runs its
// command line only when it is the file Node was given, and runs from a copy of the tools.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOf } from '../agent.ts';
import { isEntry } from '../lib/entry.ts';
import { mendClone } from '../lib/preflight.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
// Who runs a script decides where it lives (README.md, "Who runs which script").
const SCRIPTS = ['agent.ts', 'identity.ts', 'design.ts', 'jobs/page.ts', 'jobs/reviewed.ts', 'jobs/sweep.ts', 'scripts/bots.ts', 'scripts/render.ts'];
const env = { PATH: process.env.PATH, SWARM_CONFIG: process.env.SWARM_CONFIG, AGENT_NO_SYNC: '1' };

test('every script exports main', async () => {
  for (const script of SCRIPTS) assert.equal(typeof (await import(`../${script}`)).main, 'function', `${script} exports main`);
});

test('agent.ts prints the roles, once', () => {
  const run = spawnSync(process.execPath, ['agent.ts', 'roles'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  // One JSON document: main ran once.
  assert.equal(JSON.parse(run.stdout).default, 'general');
});

test('the commands a job carries name the file the agent ran, from where it ran it', () => {
  const swarm = join(tmpdir(), 'work', 'swarm');
  assert.equal(entryOf(pathToFileURL(join(swarm, 'agent.ts')), { cwd: join(tmpdir(), 'work', 'couchy'), env: {} }), '../swarm/agent.ts');
  assert.equal(entryOf(pathToFileURL(join(swarm, 'agent.ts')), { cwd: swarm, env: {} }), 'agent.ts');
  // A copy run from origin/main is handed the original's path.
  assert.equal(entryOf(pathToFileURL('/tmp/swarm-tools-0123/agent.ts'), { cwd: swarm, env: { SWARM_ENTRY: '../swarm/agent.ts' } }), '../swarm/agent.ts');
});

test('a script runs its command line when it is the file Node was given, on a Node with no import.meta.main too', () => {
  const file = join(root, 'agent.ts');
  const url = pathToFileURL(file).href;
  // Node 22.18, and 24.2 onward: import.meta.main says, whatever the path.
  assert.equal(isEntry({ main: true, url }, ['node', join(root, 'elsewhere.ts')]), true);
  assert.equal(isEntry({ main: false, url }, ['node', file]), false, 'imported: by a test');
  // Node 23.6 to 24.1 run TypeScript with no import.meta.main: the path decides, so the script still runs.
  assert.equal(isEntry({ url }, ['node', file]), true);
  assert.equal(isEntry({ url }, ['node', join(root, 'no-such-file.ts')]), false);
  assert.equal(isEntry({ url }, ['node']), false);
  // Every script asks this way, never import.meta.main alone.
  for (const script of SCRIPTS) {
    const source = readFileSync(join(root, script), 'utf8');
    assert.match(source, /^if \(isEntry\(import\.meta\)\) await main\(/m, `${script} runs main through isEntry`);
    assert.doesNotMatch(source, /if \(import\.meta\.main\)/, `${script} doesn't read import.meta.main itself`);
  }
});

test('a copy of the tools with no node_modules, as toolsFromMain() makes one, runs its agent.ts', () => {
  const copy = mkdtempSync(join(tmpdir(), 'swarm-tools-'));
  try {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const f of files) cpSync(join(root, f), join(copy, f), { recursive: true });
    const run = spawnSync(process.execPath, [join(copy, 'agent.ts'), 'roles'], { cwd: copy, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).default, 'general');
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

/** A clone of a repository whose origin is one commit ahead of it, as a stale clone of the tools is. */
function staleClone() {
  const dir = mkdtempSync(join(tmpdir(), 'mend-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git(dir, 'init', '-q', '-b', 'main', 'origin');
  writeFileSync(join(dir, 'origin', 'agent.ts'), 'old\n');
  git(join(dir, 'origin'), 'add', '.');
  git(join(dir, 'origin'), 'commit', '-qm', 'old');
  git(dir, 'clone', '-q', 'origin', 'swarm');
  writeFileSync(join(dir, 'origin', 'agent.ts'), 'new\n');
  git(join(dir, 'origin'), 'add', '.');
  git(join(dir, 'origin'), 'commit', '-qm', 'new');
  return { clone: join(dir, 'swarm'), head: () => git(join(dir, 'swarm'), 'log', '-1', '--format=%s'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('origin/main\'s copy brings the stale clone it was handed off from forward, and leaves a dirty one as it is', () => {
  const clean = staleClone();
  try {
    assert.match(mendClone(join(clean.clone, 'agent.ts')), /brought .*swarm forward to origin\/main \(\w+ -> \w+\); its next command runs its own tools/);
    assert.equal(clean.head(), 'new');
    assert.match(mendClone(join(clean.clone, 'agent.ts')), /is at origin\/main/);
  } finally {
    clean.done();
  }
  const dirty = staleClone();
  try {
    writeFileSync(join(dirty.clone, 'agent.ts'), 'edited\n');
    assert.match(mendClone(join(dirty.clone, 'agent.ts')), /left .*swarm as it is \(uncommitted changes\); .*git -C .*swarm pull/);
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
    return mendClone(join(stale.clone, 'agent.ts'), git, { marks });
  };
  try {
    writeFileSync(join(stale.clone, 'agent.ts'), 'edited\n');
    assert.match(mend() ?? '', /left .*swarm as it is \(uncommitted changes\)/);
    assert.ok(ran.includes('fetch'), 'the first command asks origin');
    assert.equal(mend(), null, 'the next command of the tick says nothing');
    assert.ok(!ran.includes('fetch'), 'and fetches nothing');
    // The edit goes: the clone stands another way, so the copy asks again, and now it can move it.
    git('checkout', '--', 'agent.ts');
    assert.match(mend() ?? '', /brought .*swarm forward to origin\/main/);
    assert.equal(stale.head(), 'new');
    // With nowhere to keep a note, every command asks, as before.
    const again = staleClone();
    try {
      writeFileSync(join(again.clone, 'agent.ts'), 'edited\n');
      for (let i = 0; i < 2; i += 1) assert.match(mendClone(join(again.clone, 'agent.ts')) ?? '', /left .*swarm as it is/);
    } finally {
      again.done();
    }
  } finally {
    stale.done();
    rmSync(marks, { recursive: true, force: true });
  }
});
