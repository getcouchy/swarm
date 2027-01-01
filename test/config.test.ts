// node --test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, LABEL_NAMES, configFile, loadConfig, resolveConfig, toolsRoot } from '../lib/config.ts';
import { DOCUMENTS, render, renderDocument, roleParts, vars } from '../lib/render.ts';
import { rolesFrom } from '../lib/roles/index.ts';

// The role a tick runs as, as agent.ts finds it: AGENT_ROLE's, under its name or one it had before; the default for none.
const roleOf = (asked?: string) => {
  const roles = rolesFrom();
  return asked ? roles.get(asked)?.name ?? null : roles.default.name;
};

const root = fileURLToPath(new URL('..', import.meta.url));
const acme = {
  name: 'Acme',
  toolsRepo: 'acme/swarm',
  repos: ['acme/app', 'acme/api'],
  baseBranch: 'trunk',
  labels: { namespace: 'bots/', names: { hold: 'wait' }, aliases: { 'on-hold': 'hold', 'bot/': 'agent' } },
  qa: { labels: ['ui'], skipLabels: [] },
  tick: { minutes: 30, ceiling: 60 },
  sweep: { claimMinutes: 120 },
  bots: { prefix: 'acme-', org: 'acme', env: 'ACME' },
  linear: { teams: { 'acme/app': 'APP', 'acme/api': 'API' }, states: { qa: 'QA', unstarted: 'Ready', started: 'In Dev', completed: 'Shipped' } },
};

test('config: with no file, the protocol\'s defaults and no repository', () => {
  const cfg = resolveConfig();
  assert.equal(cfg.label.needsHuman, 'swarm/needs-human');
  assert.equal(cfg.label.agent, 'swarm/agent/');
  assert.deepEqual(Object.keys(cfg.label), Object.keys(LABEL_NAMES));
  assert.deepEqual(cfg.linear.groups, { agent: 'swarm-agent', protocol: 'swarm', repo: 'repo' });
  assert.deepEqual(cfg.repos, []);
  assert.equal(cfg.bots.prefix, null, 'no bot counts as an agent until a prefix is set');
  assert.deepEqual(cfg.bots.allow, [], 'no extra bots are allowed by default');
  assert.deepEqual(cfg.bots.own, [], 'and no app is the swarm\'s own until one is named');
  assert.deepEqual(cfg.tick, { minutes: 20, ceiling: 45 });
  assert.equal(DEFAULTS.linear.groups.agent, null, 'resolving never changes the defaults');
});

test('config: a deployment renames the namespace and a label, and the rest follows', () => {
  const cfg = resolveConfig(acme);
  assert.equal(cfg.label.hold, 'bots/wait');
  assert.equal(cfg.label.needsHuman, 'bots/needs-human');
  assert.equal(cfg.label.agent, 'bots/agent/');
  assert.deepEqual(cfg.linear.groups, { agent: 'bots-agent', protocol: 'bots', repo: 'repo' });
  assert.equal(cfg.sweep.claimMinutes, 120);
  assert.equal(cfg.sweep.readyHours, 4, 'a setting left out keeps its default');
  assert.equal(cfg.linear.states.needsHuman, 'Needs Human');
  // The stages that follow Linear's types of state need no name, and take one.
  assert.deepEqual([resolveConfig().linear.states.started, cfg.linear.states.started, cfg.linear.states.cancelled], [null, 'In Dev', null]);
  assert.equal(resolveConfig({ linear: { states: { started: 'In Dev' } } }).linear.states.started, 'In Dev');
  // Projects ship the old way unless the settings say otherwise, and the switch is one word: the pattern has a default.
  assert.deepEqual(cfg.projects.branching, { strategy: 'none', pattern: 'project/%{project.id}/%{project.slug}', direct: [], pulls: { labels: [], title: '%{project.id}: Ship %{project.name}', body: 'Shipping %{project.name} [%{project.name}](%{project.url})' } });
  assert.deepEqual(cfg.issues.branching, { pattern: 'issue/%{issue.id}/%{issue.slug}', pulls: { labels: [], title: '%{issue.name}', body: 'Closes %{issue.id}.' } });
  assert.equal(resolveConfig({ issues: { branching: { pulls: { title: '%{issue.name} (part of %{project.id})', body: 'Closes [%{issue.id}](%{issue.url}).' } } } }).issues.branching.pulls.title, '%{issue.name} (part of %{project.id})', 'a title may name the project, and a body link the item');
  assert.deepEqual(resolveConfig({ projects: { branching: { strategy: 'project_branches' } } }).projects.branching, { strategy: 'project_branches', pattern: 'project/%{project.id}/%{project.slug}', direct: [], pulls: { labels: [], title: '%{project.id}: Ship %{project.name}', body: 'Shipping %{project.name} [%{project.name}](%{project.url})' } });
});

test('config: a mistake is named, not ignored', () => {
  const bad = (given, re) => assert.throws(() => resolveConfig(given), re);
  bad({ lables: {} }, /lables: no such setting/);
  bad({ projects: { branching: { strategy: 'feature_branches' } } }, /projects\.branching\.strategy must be project_branches or none/);
  bad({ projects: { branching: { direct: 'P-COU-64' } } }, /projects\.branching\.direct must be a list/);
  bad({ projects: { branching: { direct: [''] } } }, /projects\.branching\.direct must be a list/);
  bad({ projects: { branching: { pattern: 'project/**/*' } } }, /projects\.branching\.pattern must name each branch: only lower-case/);
  bad({ projects: { branching: { pattern: 'project/%{project.name}/%{project.slug}' } } }, /projects\.branching\.pattern must name each branch: no such field as %\{project\.name\}/);
  bad({ projects: { branching: { pattern: '%{project.id}/%{project.slug}' } } }, /a folder of its own/);
  bad({ projects: { branching: { pattern: 'project/%{project.slug}/%{project.id}' } } }, /must end in %\{project\.slug\}/);
  bad({ issues: { branching: { pattern: 'issue/%{issue.slug}' } } }, /issues\.branching\.pattern must name each branch: %\{issue\.id\}/);
  bad({ issues: { branching: { pattern: 'project/%{issue.id}/%{issue.slug}' } } }, /issues\.branching\.pattern must name other branches than projects\.branching\.pattern/);
  bad({ issues: { branching: { pulls: { title: '%{issue.key}' } } } }, /issues\.branching\.pulls\.title: no such field as %\{issue\.key\}/);
  bad({ issues: { branching: { pulls: { body: 'For %{issue.id}.' } } } }, /issues\.branching\.pulls\.body must close its item/);
  bad({ issues: { branching: { pulls: { body: 'Closes %{issue.id} and ABC-9.' } } } }, /issues\.branching\.pulls\.body must close its item and nothing else/);
  bad({ issues: { branching: { bodyPrefix: 'Closes %{issue.id}.' } } }, /issues\.branching\.bodyPrefix: no such setting/);
  bad({ projectBranches: 'project/' }, /projectBranches: no such setting/);
  bad({ projects: { branching: { pulls: { title: '%{project.key}: Ship %{project.name}' } } } }, /projects\.branching\.pulls\.title: no such field as %\{project\.key\}/);
  bad({ projects: { branching: { pulls: { title: '' } } } }, /projects\.branching\.pulls\.title must be a string/);
  bad({ projects: { branching: { pulls: { body: 'Ships %{project.key}' } } } }, /projects\.branching\.pulls\.body: no such field as %\{project\.key\}/);
  bad({ projects: { branching: { pulls: { labels: 'project' } } } }, /projects\.branching\.pulls\.labels must be a list of label names/);
  bad({ branching: { strategy: 'none' } }, /branching: no such setting/);
  bad({ tick: { minuets: 5 } }, /tick\.minuets: no such setting/);
  bad({ linear: { states: { doing: 'In Dev' } } }, /linear\.states\.doing: no such setting/);
  bad({ linear: { states: { started: 'Review' } } }, /linear\.states names "Review" for two stages/);
  bad({ linear: { states: { started: 3 } } }, /linear\.states\.started must be a string/);
  bad({ labels: { namespace: 'Swarm' } }, /labels\.namespace/);
  bad({ labels: { names: { hodl: 'x' } } }, /labels\.names\.hodl: no such label/);
  bad({ labels: { names: { agent: 'bot' } } }, /prefix and must end with a slash/);
  bad({ labels: { names: { hold: 'qa' } } }, /two labels the name swarm\/qa/);
  bad({ labels: { aliases: { old: 'nothing' } } }, /no such label "nothing"/);
  bad({ repos: ['app'] }, /repos\[0\] must be owner\/name/);
  bad({ tick: { minutes: 50, ceiling: 45 } }, /tick\.ceiling/);
  bad({ bots: { prefix: 'Acme' } }, /bots\.prefix/);
  bad({ bots: { allow: 'orca-couchy-*' } }, /bots\.allow/);
  bad({ bots: { allow: ['*'] } }, /bots\.allow/);
  bad({ bots: { allow: ['Orca-*'] } }, /bots\.allow/);
  bad({ bots: { allow: ['agent-calcifer-1[bot]'] } }, /bots\.allow/);
  bad({ bots: { allow: [''] } }, /bots\.allow/);
  bad({ bots: { own: 'acme-swarm' } }, /bots\.own/);
  bad({ bots: { own: ['acme-swarm[bot]'] } }, /bots\.own/);
  bad({ bots: { own: ['acme-*'] } }, /bots\.own/);
  bad({ bots: { allow: ['acme-swarm'], own: ['acme-swarm'] } }, /bots\.own and bots\.allow both name "acme-swarm"/);
  assert.deepEqual(resolveConfig({ bots: { own: ['acme-swarm'] } }).bots.own, ['acme-swarm']);
  assert.deepEqual(resolveConfig({ bots: { allow: ['orca-couchy-*', 'agent-calcifer-1'] } }).bots.allow, ['orca-couchy-*', 'agent-calcifer-1']);
  bad({ merge: { method: 'yolo' } }, /merge\.method/);
});

test('config: SWARM_CONFIG names the file, and a file that is named but missing is an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-config-'));
  const file = join(dir, 'mine.json');
  writeFileSync(file, JSON.stringify(acme));
  assert.equal(configFile({ SWARM_CONFIG: file }), file);
  assert.equal(configFile({}, dir), null, 'no file beside the tools: the defaults');
  writeFileSync(join(dir, 'swarm.config.json'), '{}');
  assert.equal(configFile({}, dir), join(dir, 'swarm.config.json'));
  const cfg = loadConfig(file);
  assert.equal(cfg.dir, dir);
  assert.equal(cfg.label.hold, 'bots/wait');
  assert.throws(() => loadConfig(join(dir, 'gone.json')), /no such file/);
  writeFileSync(file, '{ not json');
  assert.throws(() => loadConfig(file), /mine\.json/);
});

test('config: the tools read another deployment\'s settings', () => {
  // The rules take their names at import, so another deployment is another process.
  const dir = mkdtempSync(join(tmpdir(), 'swarm-config-'));
  const file = join(dir, 'acme.json');
  writeFileSync(file, JSON.stringify(acme));
  const script = `
    const r = await import(${JSON.stringify(join(root, 'lib/rules.ts'))});
    const l = await import(${JSON.stringify(join(root, 'lib/trackers/linear/client.ts'))});
    const p = await import(${JSON.stringify(join(root, 'lib/preflight.ts'))});
    const pr = (labels) => ({ labels: labels.map((name) => ({ name })) });
    // What a checkout that was left alone is told, for each thing it can be.
    const left = { branch: 'codex/x', dirty: [] };
    const open = (labels) => [{ number: 50, title: 'PR', head: { ref: 'codex/x' }, ...pr(labels) }];
    const advice = [
      p.likelyWork(left, { me: 'codex', pulls: open(['bots/pr']) }),
      p.likelyWork(left, { me: 'codex', pulls: open(['bots/pr', 'bots/agent/grok']) }),
      p.likelyWork({ ...left, dirty: ['a.go'] }, { me: 'codex' }),
      p.likelyWork(left, { me: 'codex' }),
    ].map((w) => w.advice);
    console.log(JSON.stringify({
      hold: r.HOLD, lock: r.AGENT_PREFIX, base: r.BASE_BRANCH,
      holders: r.providers(pr(['bots/agent/codex', 'bot/claude', 'swarm/agent/grok'])),
      old: r.canonical('on-hold'),
      bot: [r.agentFromLogin('acme-codex[bot]'), r.agentFromLogin('couchy-codex[bot]'), r.agentFromLogin('orca-couchy-reviewer[bot]')],
      qa: [r.needsQA(pr(['ui'])), r.needsQA(pr([]))],
      place: l.linearPlace('bots/agent/codex'), name: l.protocolName({ name: 'needs-sim', parent: { name: 'bots' } }),
      teams: l.DEFAULT_TEAMS,
      advice: advice.map((a) => [/\\bmain\\b/.test(a), a.match(/(?:origin\\/|clean |never to )trunk/g)]),
    }));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, SWARM_CONFIG: file }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    hold: 'bots/wait', lock: 'bots/agent/', base: 'trunk',
    holders: ['claude', 'codex'], // the old prefix is read; another deployment's label is not a lock
    old: 'bots/wait',
    bot: ['codex', null, null],
    qa: [true, true], // no label skips QA here, so everything is walked
    place: { group: 'bots-agent', child: 'codex' }, name: 'bots/needs/sim',
    teams: 'acme/app=APP,acme/api=API',
    // Every way back to a clean checkout names this deployment's branch, never `main`.
    advice: [
      [false, ['clean trunk']],
      [false, ['origin/trunk']],
      [false, ['origin/trunk']],
      [false, ['never to trunk', 'clean trunk', 'origin/trunk']],
    ],
  });
});

test('config: bots.allow works on its own when bots.prefix is unset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-config-bots-'));
  const file = join(dir, 'orca.json');
  writeFileSync(file, JSON.stringify({ bots: { prefix: null, allow: ['orca-couchy-*', 'agent-calcifer-1'] } }));
  const script = `
    const r = await import(${JSON.stringify(join(root, 'lib/rules.ts'))});
    console.log(JSON.stringify([
      r.agentFromLogin('orca-couchy-reviewer[bot]'),
      r.agentFromLogin('agent-calcifer-1[bot]'),
      r.agentFromLogin('couchy-codex[bot]'),
      r.agentFromLogin('cubic-dev-ai[bot]'),
    ]));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, SWARM_CONFIG: file }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), ['orca-couchy-reviewer', 'agent-calcifer-1', null, null]);
});

test('config: the swarm\'s own app is no agent by bots.own, by REVIEWED_CREATOR, or both', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-config-own-'));
  const ask = (bots: object, env: Record<string, string> = {}) => {
    const file = join(dir, 'own.json');
    writeFileSync(file, JSON.stringify({ bots }));
    const script = `
      const r = await import(${JSON.stringify(join(root, 'lib/rules.ts'))});
      console.log(JSON.stringify({
        agents: ['acme-swarm[bot]', 'acme-reviewer[bot]', 'orca-acme-swarm[bot]', 'orca-acme-builder[bot]'].map((l) => r.agentFromLogin(l)),
        held: ['acme-swarm[bot]', 'acme-reviewer[bot]', 'other[bot]'].map((l) => r.reviewedStatus({ number: 1, labels: [], user: { login: l, type: 'Bot' } }, []).state),
        unlisted: r.ownAppUnlisted(),
      }));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { PATH: process.env.PATH, SWARM_CONFIG: file, ...env }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const bots = { prefix: 'acme-', allow: ['orca-acme-*'] };
  // Whose pull request waits for a review never depends on either name: a bot's does, the app's and a misnamed agent's too.
  const HELD = ['pending', 'pending', 'success'];
  // Neither names it: the prefix is all there is to go by, as before.
  assert.deepEqual(ask(bots), { agents: ['swarm', 'reviewer', 'orca-acme-swarm', 'orca-acme-builder'], held: HELD, unlisted: null });
  // The settings name it, by the prefix or by a pattern of `allow`, and every other app stays an agent's.
  assert.deepEqual(ask({ ...bots, own: ['acme-swarm'] }), { agents: [null, 'reviewer', 'orca-acme-swarm', 'orca-acme-builder'], held: HELD, unlisted: null });
  assert.deepEqual(ask({ ...bots, own: ['orca-acme-swarm'] }).agents, ['swarm', 'reviewer', null, 'orca-acme-builder']);
  // REVIEWED_CREATOR names it where the settings don't, with or without "[bot]", and the job is told what is missing.
  for (const creator of ['acme-swarm[bot]', 'Acme-Swarm[bot]', 'acme-swarm']) {
    const got = ask(bots, { REVIEWED_CREATOR: creator });
    assert.deepEqual(got.agents, [null, 'reviewer', 'orca-acme-swarm', 'orca-acme-builder'], creator);
    assert.match(got.unlisted, /REVIEWED_CREATOR is acme-swarm\[bot\], which the settings read as the agent "swarm": add "acme-swarm" to bots\.own/, creator);
  }
  // Both agree, or the variable names an app no rule reads as an agent's: nothing to say.
  assert.deepEqual(ask({ ...bots, own: ['acme-swarm'] }, { REVIEWED_CREATOR: 'acme-swarm[bot]' }), { agents: [null, 'reviewer', 'orca-acme-swarm', 'orca-acme-builder'], held: HELD, unlisted: null });
  assert.deepEqual(ask(bots, { REVIEWED_CREATOR: 'github-actions[bot]' }), { agents: ['swarm', 'reviewer', 'orca-acme-swarm', 'orca-acme-builder'], held: HELD, unlisted: null });
  // They differ: both are out. A variable that names an agent's app costs that agent its reviews here, and says so.
  const wrong = ask({ ...bots, own: ['acme-swarm'] }, { REVIEWED_CREATOR: 'acme-reviewer[bot]' });
  assert.deepEqual(wrong.agents, [null, null, 'orca-acme-swarm', 'orca-acme-builder']);
  assert.match(wrong.unlisted, /the agent "reviewer"/);
  assert.deepEqual(wrong.held, HELD, 'and frees no pull request: what the misnamed app opened still waits');
  assert.deepEqual(ask({ ...bots, own: ['acme-swarm', 'acme-reviewer'] }).held, HELD);
});

test('config: roles are the settings\', checked, and a file\'s replace the defaults whole', () => {
  const cfg = resolveConfig();
  assert.deepEqual(cfg.roles.builder, { functions: ['fix', 'resolve', 'auto-merge', 'resume', 'start'], scope: 'focus-first', heartbeat: true, aliases: ['focus'] });
  assert.deepEqual(cfg.roles.architect, { functions: ['tech-design'], scope: 'all', heartbeat: true, aliases: [] }, 'what a role leaves out is filled in');
  const given = { roles: { general: { functions: ['fix', 'review'] }, qa: { functions: ['review'], heartbeat: false, tick: { minutes: 10 } } } };
  const own = resolveConfig(given);
  assert.deepEqual(Object.keys(own.roles), ['general', 'qa']);
  assert.deepEqual(own.roles.qa, { functions: ['review'], scope: 'all', heartbeat: false, aliases: [], tick: { minutes: 10 } });
  assert.deepEqual(Object.keys(given.roles.qa), ['functions', 'heartbeat', 'tick'], 'the file\'s object is left as it was');
  const bad = (roles, re) => assert.throws(() => resolveConfig({ roles }), re);
  bad({ builder: { functions: ['start'] } }, /roles must have a `general` role/);
  bad({ general: { functions: [] } }, /roles\.general\.functions must be a list/);
  bad({ general: { functions: ['fix', 'fix'] } }, /roles\.general\.functions names fix twice/);
  bad({ general: { functions: ['fix'], scope: 'sprint' } }, /roles\.general\.scope must be all, focus or focus-first/);
  bad({ general: { functions: ['fix'], heartbeat: 'no' } }, /roles\.general\.heartbeat must be true or false/);
  bad({ general: { functions: ['fix'], focus: true } }, /roles\.general\.focus: no such setting/);
  bad({ general: { functions: ['fix'], tick: { minutes: 50 } } }, /roles\.general\.tick: its ceiling must not be below its minutes/);
  bad({ general: { functions: ['fix'], aliases: ['all'] }, builder: { functions: ['start'], aliases: ['all'] } }, /"all" names both general and builder/);
  bad({ general: { functions: ['fix'] }, Builder: { functions: ['start'] } }, /roles\.Builder: a role's name is lower-case/);
});

test('roles: general, builder, pm and architect, under the names they had before too', () => {
  assert.deepEqual(rolesFrom().all().map((r) => r.name), ['general', 'builder', 'pm', 'architect']);
  for (const [asked, role] of [[undefined, 'general'], ['', 'general'], ['all', 'general'], ['general', 'general'], ['focus', 'builder'], ['builder', 'builder'],
    ['task-breakdown', 'pm'], ['shape', 'pm'], ['pm', 'pm'], ['architect', 'architect']]) {
    assert.equal(roleOf(asked), role, String(asked));
  }
  assert.equal(roleOf('architekt'), null, 'a role that isn\'t one is not a general tick');
  const run = spawnSync(process.execPath, ['agent.ts', 'next', '--look'], { cwd: root, env: { PATH: process.env.PATH, AGENT_NAME: 'codex', AGENT_ROLE: 'architekt', AGENT_NO_SYNC: '1' }, encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /AGENT_ROLE=architekt: no such role.*general, builder, .*pm, architect/);
});

test('agent.ts roles prints the roles, with no name or token needed', () => {
  const run = spawnSync(process.execPath, ['agent.ts', 'roles'], { cwd: root, env: { PATH: process.env.PATH, SWARM_CONFIG: process.env.SWARM_CONFIG, AGENT_NO_SYNC: '1' }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.default, 'general');
  assert.deepEqual(out.roles.general.functions, ['fix', 'resolve', 'auto-merge', 'review', 'resume', 'start']);
  assert.deepEqual(out.functions, ['fix', 'resolve', 'auto-merge', 'review', 'resume', 'start', 'breakdown', 'tech-design'], 'what is in use, for a runner to check its ticks against');
});

test('render: values, blocks and notes', () => {
  const values = { a: 'one', none: null, empty: '' };
  const note = (slot) => ({ here: 'A note.', inline: ', as noted' }[slot] ?? '');
  assert.equal(render('x {{a}} y', values), 'x one y');
  assert.equal(render('x{{#if a}} has {{a}}{{/if}}{{#unless a}} lacks{{/unless}}.', values), 'x has one.');
  assert.equal(render('x{{#if none}} has{{/if}}{{#unless none}} lacks{{/unless}}.', values), 'x lacks.');
  assert.equal(render('top\n{{#if none}}\ngone\n{{/if}}\nbottom\n', values), 'top\nbottom\n');
  assert.equal(render('top\n{{#if a}}\nkept {{a}}\n{{/if}}\nbottom\n', values), 'top\nkept one\nbottom\n');
  assert.equal(render('p1\n\n{{note:here}}\n\np2\n', values, note), 'p1\n\nA note.\n\np2\n');
  assert.equal(render('p1\n\n{{note:nothing}}\n\np2\n', values, note), 'p1\n\np2\n', 'a slot with no note leaves no gap');
  assert.equal(render('checks{{note:inline}};', values, note), 'checks, as noted;');
  assert.equal(render('checks{{note:nothing}};', values, note), 'checks;');
  assert.throws(() => render('{{typo}}', values), /\{\{typo\}\}: no such value/);
  assert.throws(() => render('{{none}}', values), /not set in the settings/);
});

test('render: every document renders for the defaults and for another deployment, in its own names', () => {
  for (const doc of DOCUMENTS) {
    const plain = renderDocument(doc, resolveConfig());
    assert.doesNotMatch(plain, /\{\{|\}\}/, `${doc}: a token left over`);
    assert.doesNotMatch(plain, /couchy/i, `${doc}: the defaults name no deployment`);
    const theirs = renderDocument(doc, resolveConfig({ ...acme, notes: null }));
    assert.doesNotMatch(theirs, /\{\{|\}\}/, `${doc}: a token left over`);
    assert.doesNotMatch(theirs, /couchy|swarm\/(?!agent\.ts|identity\.ts|design\.ts|PROTOCOL\.md)|`swarm`|swarm-agent/i, `${doc}: another deployment's names`);
  }
  const theirs = renderDocument('PROTOCOL.md', resolveConfig({ ...acme, notes: null }));
  assert.match(theirs, /`bots\/wait` \| holds a PR's merge/);
  assert.match(theirs, /`bots\/agent\/<name>` \| that agent is working/);
  assert.match(theirs, /\(`AGENT_TICK_MINUTES`, 30 by default\)/);
  assert.match(theirs, /The work for `acme\/app` is in team `APP`\. The work for `acme\/api` is in team `API`\./);
  assert.match(theirs, /QA when it carries `bots\/qa`, `ui`; the settings\nname no label that skips it, so every item goes to QA\./);
  assert.match(theirs, /`on-hold` for `bots\/wait`, `bot\/<name>` for `bots\/agent\/<name>`/);
  assert.match(theirs, /`origin\/trunk`/);
  // The states are the team's own: the ones the settings name, and Linear's names for the rest.
  assert.match(theirs, /\| Ready \| ready for an agent to take \|/);
  assert.match(theirs, /The owner moves work from Backlog to Ready; that is the approval\. The tools\nmove it to In Dev when an agent claims it/);
  assert.match(theirs, /moves it to QA if it changes what people see and use, and to Shipped if not/);
  for (const doc of DOCUMENTS) assert.doesNotMatch(renderDocument(doc, resolveConfig({ ...acme, notes: null })), /\b(Todo|In Progress)\b|(?<!\*\*)\bDone\b/, `${doc}: a state by another team's name`);
  assert.match(theirs, /`features\/<slug>\/tech-design\.md` on `trunk`/);
  assert.match(renderDocument('ARCHITECT.md', resolveConfig({ ...acme, notes: null })), /\*\*The spec and its wireframes\*\*, on .*'s `trunk`\./);
  // The one `main` left is the tools' own repository's, which every command runs a copy of
  // (`conflicts-with-main` is a label's name, with a setting of its own).
  for (const doc of DOCUMENTS) {
    const lines = renderDocument(doc, resolveConfig({ ...acme, notes: null })).split('\n').filter((l) => /(?<![\w-])main\b/.test(l));
    assert.deepEqual(lines.filter((l) => !/`origin\/main`'s copy of the tools/.test(l)), [], `${doc}: \`main\` where the base branch goes`);
  }
  assert.match(theirs, /off after 120 minutes/);
  assert.deepEqual(Object.keys(vars(resolveConfig())).filter((k) => k.startsWith('l.')).length, Object.keys(LABEL_NAMES).length);
});

test('render: the documents in this repository are what its templates and settings render to', () => {
  // An agent reads PROTOCOL.md as committed; the tools read the settings. This is what keeps the two the same.
  const cfg = loadConfig(configFile({}, toolsRoot));
  for (const doc of DOCUMENTS) {
    assert.equal(readFileSync(join(root, doc), 'utf8'), renderDocument(doc, cfg), `${doc} is stale: run npm run docs`);
  }
});

test('render: the steps, their numbers and the Roles table come from the roles', () => {
  const cfg = resolveConfig({ roles: {
    general: { functions: ['fix', 'review', 'start'] },
    builder: { functions: ['fix', 'start'], scope: 'focus', aliases: ['focus'] },
    qa: { functions: ['review'] },
  } });
  const parts = roleParts(cfg, root, '\n## Builder ticks\n');
  const out = (t) => render(t, vars(cfg), () => '', parts);
  assert.equal(out('steps {{step:fix}} to {{step:start}}, then {{step:end}}'), 'steps 1 to 3, then 4', 'numbered where the general role puts them');
  assert.throws(() => out('{{step:auto-merge}}'), /auto-merge is not one of the general tick's steps \(fix, review, start\)/);
  const steps = out('{{steps:general}}');
  assert.match(steps, /^1\. \*\*Fix a pull request that needs it\.\*\*/);
  assert.match(steps, /\n2\. \*\*Review a pull request\.\*\*/);
  assert.match(steps, /\n3\. \*\*Start one new work item in focus\*\*/);
  assert.ok(!/\{\{/.test(steps), 'what a section says is filled in too');
  assert.equal(out('{{brief:builder}}'), '1. **Fix a pull request that needs it** (step 1), for work in focus only.\n2. **Start one new work item in focus** (step 3).');
  const table = out('{{roles}}').split('\n');
  assert.equal(table[2], '| **General** | unset or `general` | "run your tick" or "run your general tick" | fixes pull requests that need it, reviews and starts new work items ("Your tick") |');
  assert.equal(table[3], '| **Builder** | `builder` (once `focus`) | "run your builder tick" | fixes pull requests that need it and starts new work items, only for work in focus ("Builder ticks") |');
  assert.equal(table[4], '| **QA** | `qa` | "run your qa tick" | reviews |', 'a role with no section of its own names none');
  assert.equal(out('{{role-phrases}}'), '"run your tick" or "run your general tick" (a general tick), "run your builder tick" (PROTOCOL.md, "Builder ticks"; set `AGENT_ROLE=builder`; once `focus`) or "run your qa tick" (set `AGENT_ROLE=qa`)');
  assert.equal(out('{{step-range:fix:start}}, {{step-range:fix:review}}, {{step-range:start:start}}'), 'steps 1 to 3, steps 1 and 2, step 3');
  // A role the settings don't have lists no steps, and its section goes with it.
  assert.equal(out('{{brief:architect}}'), '');
  // A name every object inherits is no role either: a template's typo renders nothing, and throws nothing.
  assert.equal(out('{{steps:constructor}}{{brief:toString}}'), '');
  assert.equal(out('{{#if role.builder}}has a builder{{/if}}{{#if role.architect}}, and an architect{{/if}}'), 'has a builder');
  assert.throws(() => render('{{roles}}', vars(cfg)), /needs the roles/);
  // A role that goes on to work outside focus says so, and a document can ask whether it does.
  const first = resolveConfig({ roles: { general: { functions: ['fix', 'review', 'start'] }, builder: { functions: ['fix', 'start'], scope: 'focus-first' } } });
  const firstOut = (t) => render(t, vars(first), () => '', roleParts(first, root, '\n## Builder ticks\n'));
  assert.equal(firstOut('{{brief:builder}}'), '1. **Fix a pull request that needs it** (step 1), for work in focus first.\n2. **Start one new work item in focus** (step 3).');
  assert.match(firstOut('{{roles}}'), /fixes pull requests that need it and starts new work items, for work in focus first \("Builder ticks"\)/);
  const asks = '{{#if role.builder.focusFirst}}goes on{{/if}}{{#unless role.builder.focusFirst}}stops{{/unless}}{{#unless role.general.focusFirst}}; general does not{{/unless}}{{#unless role.architect.focusFirst}}, nor does a role there isn\'t{{/unless}}';
  assert.equal(firstOut(asks), 'goes on; general does not, nor does a role there isn\'t');
  assert.equal(out(asks), 'stops; general does not, nor does a role there isn\'t');
});

test('render: the protocol says what a builder does when nothing in focus is left, by its scope', () => {
  const withScope = (scope) => {
    const roles = structuredClone(DEFAULTS.roles);
    roles.builder.scope = scope;
    return renderDocument('PROTOCOL.md', resolveConfig({ ...acme, roles }), root);
  };
  const first = withScope('focus-first');
  assert.match(first, /\*\*When nothing in focus is left for it, a builder takes work outside focus\.\*\*/);
  assert.match(first, /A builder is the exception: with nothing in focus left for it\s+to do, it takes work outside focus/);
  assert.match(first, /A builder with nothing left to do in focus starts work\s+outside it too/);
  assert.match(first, /or until a builder with nothing left to do in focus\s+carries it on/);
  assert.ok(!/When none of them applies, it stops\.|\{\{/.test(first));
  const only = withScope('focus');
  assert.match(only, /Some scheduled tasks exist only to build what is in focus\. /);
  assert.match(only, /\nWhen none of them applies, it stops\.\n\nWhat sets a builder apart is that it reviews nothing, and fixes and merges only\nPRs in focus\. The other ticks do/);
  assert.ok(!/takes work outside focus|outside it too|carries it on \(see|\{\{/.test(only), 'nothing of the other scope, and nothing left unfilled');
});

test('render: who keeps auto-merge right follows the roles, and the steps renumber when it leaves them', () => {
  const roles = structuredClone(DEFAULTS.roles);
  for (const r of Object.values(roles)) r.functions = r.functions.filter((f) => f !== 'auto-merge');
  const cfg = resolveConfig({ ...acme, roles, merge: { keptBy: 'tools' } });
  const protocol = renderDocument('PROTOCOL.md', cfg, root);
  const tick = renderDocument('TICK.md', cfg, root);
  assert.ok(!/Keep auto-merge right|\{\{/.test(protocol), 'no tick step for it, and nothing left unfilled');
  assert.match(protocol, /No agent turns auto-merge on or off\. The sweep does/);
  assert.match(protocol, /\n5\. \*\*Start one new work item in focus\*\*/);
  assert.match(protocol, /Step 5 starts only work in focus/);
  assert.match(protocol, /Focus changes nothing before step 4: pull request\nwork still comes first/);
  assert.match(tick, /leave auto-merge alone/);
  const ticks = renderDocument('PROTOCOL.md', resolveConfig(acme), root);
  assert.match(ticks, /\n3\. \*\*Keep auto-merge right\.\*\*/);
  assert.ok(!/No agent turns auto-merge on or off/.test(ticks));
});

test('render: the UI parts of the documents come with a ui role, and only then', () => {
  const without = renderDocument('PROTOCOL.md', resolveConfig(acme), root);
  assert.ok(!/## UI ticks|ui-review|bots\/ui/.test(without));
  assert.match(without, / \| waiting on the owner's review; no agent takes it\. /);
  const roles = { ...structuredClone(DEFAULTS.roles), ui: { functions: ['ui-review'], tick: { minutes: 60, ceiling: 90 } } };
  const withUi = renderDocument('PROTOCOL.md', resolveConfig({ ...acme, uiReview: { verdicts: 'walked' }, roles }), root);
  assert.match(withUi, /\n## UI ticks\n\nA ui tick walks merged work in a browser\./);
  assert.match(withUi, /The four verdicts are the labels of\nLinear's `walked` label group/);
  assert.match(withUi, /only a ui tick takes it, to walk it in a browser first/);
  assert.match(withUi, /\| \*\*UI\*\* \| `ui` \| "run your ui tick" \| walks merged work in a browser \("UI ticks"\) \|/);
  assert.ok(!/swarm\/ui/.test(withUi), 'no pull request waits for a ui-review any more');
  assert.throws(() => resolveConfig({ uiReview: { verdicts: '' } }), /uiReview\.verdicts must be the name of a label group/);
  // The setting it had before the walk moved to merged work is refused by name, not read as nothing.
  assert.throws(() => resolveConfig({ uiReview: { labels: ['platform/web'] } }), /uiReview\.labels: no such setting/);
});

test('render: a deployment without a builder, or any role but general, still renders', () => {
  const cfg = resolveConfig({ ...acme, roles: { general: { functions: ['fix', 'auto-merge', 'review', 'resume', 'start'] }, qa: { functions: ['review'] } } });
  const protocol = renderDocument('PROTOCOL.md', cfg, root);
  assert.ok(!/## Builder ticks/.test(protocol) && /\| \*\*QA\*\* \| `qa` \|/.test(protocol));
});

test('config: who keeps auto-merge right is a setting, and the roles must agree with it', () => {
  assert.equal(resolveConfig().merge.keptBy, 'ticks');
  assert.throws(() => resolveConfig({ merge: { keptBy: 'sweep' } }), /merge\.keptBy must be ticks or tools/);
  for (const asked of ['regular', 'shaping']) assert.ok(roleOf(asked), `${asked}: a name a role had once`);
});
