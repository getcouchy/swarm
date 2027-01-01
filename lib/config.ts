// One deployment's settings, read once: which repositories the swarm works
// in, what its labels are called, how long a tick and a lock last, where the
// work items are. The rules (rules.ts) and every tool take their names and
// numbers from here, and the protocol's documents are rendered from the same
// values (scripts/render.ts), so what an agent reads and what the tools enforce can't
// drift apart.
//
// The file is JSON: SWARM_CONFIG when that is set, else swarm.config.json
// beside the tools. It is read from the tools' own directory, never from the
// checkout a tick works in: a pull request must not be able to change the
// rules that guard its own merge. With no file the protocol's own defaults
// apply and nothing names a repository: GITHUB_REPOSITORY and the tracker's
// variables must then say where the work is.
//
// What the environment still sets is each tick's own (AGENT_NAME, AGENT_ROLE,
// AGENT_CAN, the tick's times) and every credential. Where a variable and the
// file both give a value, the variable wins.

import { fill, globOf, patternRegex, whyNotBranch } from './branch-pattern.ts';
import { closingIssues } from './refs.ts';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABEL_NAMES } from './settings.ts';
import type { Defaults, LabelKey, RoleConfig, SwarmConfig } from './settings.ts';

/** The directory the tools are in: the parent of lib/. */
export const toolsRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export { LABEL_NAMES };
const PREFIXES = ['agent', 'needs'];
// A value for each field a template may have, to try a setting with.
const PROJECT = { 'project.id': 'P-ABC-2', 'project.name': 'A project', 'project.url': 'https://example.com/project/a-project-abc123' };
const ISSUE = { 'issue.id': 'ABC-1', 'issue.name': 'A title', 'issue.url': 'https://example.com/issue/ABC-1' };
const PROJECT_BRANCH = { 'project.id': 'P-ABC-2', 'project.slug': 'a-project-abc123' };
const ISSUE_BRANCH = { 'issue.id': 'ABC-1', 'issue.slug': 'a-title' };

export type { Defaults, LabelKey, RoleConfig, RoleSettings, Scope, Settings, SuppressionsSettings, SwarmConfig, SweepSettings, TickTimes } from './settings.ts';

export const DEFAULTS: Defaults = {
  // What a page calls this swarm ("<name> needs you").
  name: 'Swarm',
  // The person the agents answer to, as the documents name them.
  owner: null,
  // owner/name of the repository these tools are cloned from, for the documents and messages.
  toolsRepo: null,
  // The repositories the swarm works in, the home repository first. GITHUB_REPOSITORY and AGENT_REPOS win.
  repos: [],
  // The repository designs and technical designs are written in, when there is one.
  designRepo: null,
  // The branch pull requests merge into.
  baseBranch: 'main',
  // How a project's work ships (projects.ts; PROTOCOL.md, "Project branches").
  projects: {
    branching: {
      // "project_branches": a work item in a project is built on the project's own
      // branch, and the project merges into baseBranch as one pull request. "none":
      // every pull request goes into baseBranch. Changing it is safe at any time:
      // it decides where work that starts from now on goes, and a project's
      // branch that has work on it is still merged either way.
      strategy: 'none',
      // The projects' branches, where %{project.id} is the project's identifier and %{project.slug} the end of
      // its address in the tracker, its name and then its short id (project/P-COU-45/wan-lora-pairs-f7a71afe93f7;
      // branch-pattern.ts). Each field stands for one path segment, so the ruleset that protects them is this
      // with a `*` for each (project/*/*). Read under either strategy, to know a project's branch when one is there.
      pattern: 'project/%{project.id}/%{project.slug}',
      // Projects whose work ships item by item, each pull request straight into baseBranch, as with the strategy
      // "none", though the rest are built on branches: an ongoing queue (bug intake) that never finishes, so one
      // pull request for all of it would hold every fix back. Each is the project's identifier (P-COU-64) or its
      // short id. A branch it has from before is wound down as under "none".
      direct: [],
      // The project's pull request into baseBranch: the labels it carries, and its title and the first line of its
      // body, where %{project.id}, %{project.name} and %{project.url} are the project's identifier, name and address
      // in the tracker. GitHub shows a title as plain text, so a link belongs in the body. The sweep keeps an open
      // project PR's title and the top of its body to these, so a change applies on its next run.
      pulls: {
        labels: [],
        title: '%{project.id}: Ship %{project.name}',
        body: 'Shipping %{project.name} [%{project.name}](%{project.url})',
      },
    },
    // The owner's pass over a finished project before it is complete (validation.ts; PROTOCOL.md, "Validating a
    // project"). `status` is the tracker's project status it waits in meanwhile; null turns the stage off. `active`
    // is the status it comes from and goes back to, and `checklist` the title of the project's document that
    // holds its acceptance checklist. The projects of `branching.direct` never finish, so they have none.
    validation: { status: null, active: 'In Progress', checklist: 'Acceptance checklist' },
  },
  // What a work item's branch and pull request are called. The agent makes both; its job gives them filled in.
  issues: {
    branching: {
      // %{issue.id} is the item's key and %{issue.slug} its title in lower case. It must name other branches
      // than projects.branching.pattern does.
      pattern: 'issue/%{issue.id}/%{issue.slug}',
      // The labels its pull request carries, its title and the first line of its body, where %{issue.id},
      // %{issue.name} and %{issue.url} are the item's key, title and address, and %{project.id}, %{project.name}
      // and %{project.url} its project's. In an item in no project, a part in brackets that names the project
      // is left out: "%{issue.name} (part of %{project.id})". The body must close the item ("Closes %{issue.id}"):
      // that is how the sweep knows which item a pull request is for. The sweep keeps the title and the top of the
      // body of each agents' PR that nobody holds to these, so a change applies on its next run.
      pulls: {
        labels: [],
        title: '%{issue.name}',
        body: 'Closes %{issue.id}.',
      },
    },
  },
  labels: {
    // Every label the protocol owns starts with this, so a person can tell them from the product's.
    namespace: 'swarm/',
    // Another name for one of LABEL_NAMES, after the namespace: { "hold": "wait" }.
    names: {},
    // The label CI puts on a pull request that conflicts with the base branch.
    conflict: 'conflicts-with-main',
    // Names labels had before, still read and renamed by the sweep: { "merge/hold": "hold", "agent/": "agent" }.
    aliases: {},
  },
  // The commit status jobs/reviewed.ts writes, which a branch rule can require.
  review: { status: 'reviewed' },
  // How auto-merge merges, and who keeps it right: `ticks` (a role runs the `auto-merge` function) or
  // `tools` (the sweep and jobs/reviewed.ts; no role runs it, and the GitHub App may merge). The roles must agree.
  merge: { method: 'squash', keptBy: 'ticks' },
  // Which work goes to the owner's QA when it merges: any with one of `labels`, or with none of `skipLabels`.
  qa: { labels: [], skipLabels: [] },
  // The ui-review function's verdict on a merged work item is a label in this group of the
  // tracker's: `qa-verdict/pass`, `/partial`, `/fail`, `/not-judged` (docs/specs/2026-11-30-ui-review-after-merge.md).
  uiReview: { verdicts: 'qa-verdict' },
  // A tick's limit and hard ceiling, in minutes. AGENT_TICK_MINUTES and AGENT_TICK_CEILING win.
  tick: { minutes: 20, ceiling: 45 },
  // When the sweep frees a lock (minutes) and reports what is overdue (hours).
  sweep: { claimMinutes: 90, readyHours: 4, reviewHours: 4, uiReviewHours: 12, fixHours: 2, holdHours: 24, heartbeatHours: 8 },
  // The lint suppressions file the sweep reports per rule (swarm_eslint_suppressions), read from the home
  // repository's base branch; the label that lets a pull request keep a suppressed file's count; and how
  // many days a rule's total stays flat, with such merges, before the desk says it stalls. No file, no report.
  suppressions: { file: null, escapeLabel: null, stallDays: 21 },
  // A GitHub App per agent (scripts/bots.ts makes them): apps are named <prefix><agent>, in `org`, and a sandbox's
  // variables start with `env` (SWARM_BOT_KEY). `allow` names additional trusted bot app slugs or `<prefix>*`
  // patterns (e.g. `orca-couchy-*`, `agent-calcifer-1`). With neither prefix nor allow set, no bot counts as an agent.
  // `own` names the swarm's own app (the one the chart's jobs run as), which is never an agent: list it when its
  // name has the prefix or matches `allow`. REVIEWED_CREATOR names it too, in a job that has it.
  bots: { prefix: null, allow: [], own: [], org: null, env: 'SWARM' },
  // The code host, where the pull requests are (lib/hosts/). CODE_HOST wins.
  host: 'github',
  // The work item provider (lib/trackers/). WORK_ITEMS wins.
  tracker: 'linear',
  linear: {
    // Which team holds each repository's work: { "owner/name": "KEY" }. LINEAR_TEAMS wins.
    teams: {},
    // Which of the team's states each of the swarm's stages is (trackers/types.ts, STAGES), by
    // the state's name. `qa`, `needsHuman` and `codeComplete` are states of their own.
    // LINEAR_QA_STATE, LINEAR_NEEDS_HUMAN_STATE and LINEAR_CODE_COMPLETE_STATE win. A team with
    // no code-complete state keeps today's blocking: the sweep moves nothing there.
    // The other five follow Linear's own types of state (Backlog, Unstarted, Started, Completed,
    // Canceled), whatever the team calls its states, and need no name: the swarm moves an item
    // to the first state of the type, in Linear's order. Name one here ("started": "In Dev")
    // where a team has several of a type and the first is the wrong one, or where the team calls
    // it something else: the documents call each stage by its name here, and one left out by the
    // name Linear gives a new team's (Backlog, Todo, In Progress, Done, Canceled).
    states: {
      qa: 'Review', needsHuman: 'Needs Human', codeComplete: 'Code Complete',
      backlog: null, unstarted: null, started: null, completed: null, cancelled: null,
    },
    // The label groups: the locks', the protocol's other labels', and the one that names a repository.
    // The first two default to the namespace: `swarm-agent` and `swarm`.
    groups: { agent: null, protocol: null, repo: 'repo' },
    // The workspace's name in its URLs (linear.app/<workspace>), for the documents.
    workspace: null,
  },
  // A JSON file of what moved work items used to be called, beside this file: { "OLD-12": "NEW-17" }.
  moved: null,
  // A directory of this deployment's own paragraphs for the documents, beside this file (scripts/render.ts).
  notes: 'notes',
  // The roles a tick runs as (AGENT_ROLE; PROTOCOL.md, "Roles"), each the functions it runs in order
  // (lib/functions/, run by lib/roles/). `general` is the role when AGENT_ROLE is unset. A file's
  // `roles` replaces these whole. A role's `scope` is `all`, `focus` for only the work in focus, or
  // `focus-first` for the work in focus and, when none of it can be taken, the work outside it;
  // `heartbeat: false` leaves it off the Agent desk; `tick` is its own { minutes, ceiling }, under
  // AGENT_TICK_MINUTES and AGENT_TICK_CEILING; `aliases` are names it had before, which still work.
  roles: {
    general: { functions: ['fix', 'resolve', 'auto-merge', 'review', 'resume', 'start'], aliases: ['all', 'regular'] },
    builder: { functions: ['fix', 'resolve', 'auto-merge', 'resume', 'start'], scope: 'focus-first', aliases: ['focus'] },
    pm: { functions: ['breakdown'], aliases: ['task-breakdown', 'shape', 'shaping'] },
    architect: { functions: ['tech-design'] },
  },
};

const REPO = /^[\w.-]+\/[\w.-]+$/;
/** Settings as parsed, before check() has read them: the one shape this file can't know yet. */
type Raw = Record<string, any>;
const isObject = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `given` over `defaults`, key by key; a key the defaults don't have is a mistake, and named. */
function merge(defaults: Raw, given: unknown, path: string, open: string[] = []): Raw {
  if (given === undefined) return structuredClone(defaults);
  if (!isObject(given)) throw new Error(`${path || 'the file'} must be an object`);
  const out = structuredClone(defaults);
  for (const [key, value] of Object.entries(given)) {
    const at = path ? `${path}.${key}` : key;
    if (!(key in defaults)) throw new Error(`${at}: no such setting`);
    // Maps the deployment fills in (label names, teams, roles) take any key, and replace the default whole.
    if (open.includes(at)) out[key] = structuredClone(value);
    else if (isObject(defaults[key])) out[key] = merge(defaults[key], value, at, open);
    else out[key] = value;
  }
  return out;
}

const OPEN = ['labels.names', 'labels.aliases', 'linear.teams', 'roles'];
const NAME = /^[a-z][a-z0-9-]*$/;
const ROLE_KEYS = ['functions', 'scope', 'heartbeat', 'tick', 'aliases'];
export const SCOPES = ['all', 'focus', 'focus-first'];

/** A role's settings with its defaults filled in. Which functions exist is resolveRoles()'s to check (roles/index.ts). */
function checkRole(role: string, r: unknown, cfg: Raw, fail: (msg: string) => never, number: (v: unknown, at: string) => unknown): RoleConfig {
  const at = `roles.${role}`;
  if (!NAME.test(role)) fail(`${at}: a role's name is lower-case letters, digits and hyphens`);
  if (!isObject(r)) fail(`${at} must be an object`);
  for (const key of Object.keys(r)) if (!ROLE_KEYS.includes(key)) fail(`${at}.${key}: no such setting (${ROLE_KEYS.join(', ')})`);
  if (!Array.isArray(r.functions) || !r.functions.length || r.functions.some((f: unknown) => typeof f !== 'string' || !NAME.test(f))) fail(`${at}.functions must be a list of the functions it runs, in order`);
  const twice = r.functions.find((f: string, i: number) => r.functions.indexOf(f) !== i);
  if (twice) fail(`${at}.functions names ${twice} twice`);
  if (r.scope !== undefined && !SCOPES.includes(r.scope)) fail(`${at}.scope must be all, focus or focus-first`);
  if (r.heartbeat !== undefined && typeof r.heartbeat !== 'boolean') fail(`${at}.heartbeat must be true or false`);
  if (r.aliases !== undefined && (!Array.isArray(r.aliases) || r.aliases.some((a: unknown) => typeof a !== 'string' || !NAME.test(a)))) fail(`${at}.aliases must be a list of names`);
  if (r.tick !== undefined) {
    if (!isObject(r.tick)) fail(`${at}.tick must be { minutes, ceiling }`);
    for (const [key, value] of Object.entries(r.tick)) {
      if (!['minutes', 'ceiling'].includes(key)) fail(`${at}.tick.${key}: no such setting`);
      number(value, `${at}.tick.${key}`);
    }
    const t = { ...cfg.tick, ...r.tick };
    if (t.ceiling < t.minutes) fail(`${at}.tick: its ceiling must not be below its minutes`);
  }
  return { functions: [...r.functions], scope: r.scope ?? 'all', heartbeat: r.heartbeat ?? true, aliases: [...(r.aliases ?? [])], ...(r.tick ? { tick: { ...r.tick } } : {}) };
}

function check(cfg: Raw): void {
  const fail = (msg: string): never => { throw new Error(msg); };
  const string = (v: unknown, at: string, { nullable = false }: { nullable?: boolean } = {}) => (typeof v === 'string' && v) || (nullable && v === null) || fail(`${at} must be a string`);
  const number = (v: unknown, at: string) => (typeof v === 'number' && v > 0) || fail(`${at} must be a number above 0`);
  const repo = (v: unknown, at: string) => (typeof v === 'string' && REPO.test(v)) || fail(`${at} must be owner/name`);
  string(cfg.name, 'name');
  string(cfg.owner, 'owner', { nullable: true });
  if (cfg.toolsRepo !== null) repo(cfg.toolsRepo, 'toolsRepo');
  if (cfg.designRepo !== null) repo(cfg.designRepo, 'designRepo');
  if (!Array.isArray(cfg.repos)) fail('repos must be a list of owner/name');
  (cfg.repos as unknown[]).forEach((r, i) => repo(r, `repos[${i}]`));
  string(cfg.baseBranch, 'baseBranch');
  const branching = cfg.projects.branching;
  if (!['project_branches', 'none'].includes(branching.strategy)) fail('projects.branching.strategy must be project_branches or none');
  if (!Array.isArray(branching.direct) || branching.direct.some((p: unknown) => typeof p !== 'string' || !p)) fail('projects.branching.direct must be a list of project identifiers or short ids');
  const pulls = (at: string, given: Raw, fields: Record<string, string>) => {
    if (!Array.isArray(given.labels) || given.labels.some((l: unknown) => typeof l !== 'string' || !l)) fail(`${at}.labels must be a list of label names`);
    for (const key of ['title', 'body']) {
      string(given[key], `${at}.${key}`);
      const noField = [...(given[key] as string).matchAll(/%\{([^}]*)\}/g)].find((m) => !(m[1]! in fields));
      if (noField) fail(`${at}.${key}: no such field as ${noField[0]} (${Object.keys(fields).map((f) => `%{${f}}`).join(', ')})`);
    }
  };
  const branch = (at: string, setting: unknown, sample: Record<string, string>, needs: string) => {
    const why = typeof setting === 'string' ? whyNotBranch(setting, sample, needs) : 'a string';
    if (why) fail(`${at} must name each branch: ${why}`);
  };
  branch('projects.branching.pattern', branching.pattern, PROJECT_BRANCH, 'project.slug');
  // A branch is known as its project's by the short id its last segment ends in (projects.ts, inBranch).
  if (!branching.pattern.endsWith('%{project.slug}')) fail('projects.branching.pattern must end in %{project.slug}: a project\'s branch is known by the short id it ends in');
  pulls('projects.branching.pulls', branching.pulls, PROJECT);
  const validation = cfg.projects.validation;
  string(validation.status, 'projects.validation.status', { nullable: true });
  string(validation.active, 'projects.validation.active');
  string(validation.checklist, 'projects.validation.checklist');
  if (validation.status === validation.active) fail('projects.validation.status and projects.validation.active must be two statuses');
  const issues = cfg.issues.branching;
  branch('issues.branching.pattern', issues.pattern, ISSUE_BRANCH, 'issue.id');
  const projectBranch = patternRegex(globOf(branching.pattern));
  if (projectBranch.test(fill(issues.pattern, ISSUE_BRANCH)) || patternRegex(globOf(issues.pattern)).test(fill(branching.pattern, PROJECT_BRANCH))) fail('issues.branching.pattern must name other branches than projects.branching.pattern');
  pulls('issues.branching.pulls', issues.pulls, { ...ISSUE, ...PROJECT });
  const closes = closingIssues(fill(issues.pulls.body, { ...ISSUE, ...PROJECT }));
  if (closes.length !== 1 || closes[0] !== ISSUE['issue.id']) fail('issues.branching.pulls.body must close its item and nothing else ("Closes %{issue.id}"): the sweep knows a pull request\'s item by it');
  // A lower-case word and a slash: the Linear groups and the documents are built on it.
  if (!/^[a-z0-9][a-z0-9-]*\/$/.test(cfg.labels.namespace ?? '')) fail('labels.namespace must be lower-case letters, digits and hyphens, then a slash ("swarm/")');
  for (const [key, name] of Object.entries<string>(cfg.labels.names)) {
    if (!(key in LABEL_NAMES)) fail(`labels.names.${key}: no such label (${Object.keys(LABEL_NAMES).join(', ')})`);
    string(name, `labels.names.${key}`);
    if (PREFIXES.includes(key) !== name.endsWith('/')) fail(`labels.names.${key} ${PREFIXES.includes(key) ? 'is a prefix and must end with a slash' : 'must not end with a slash'}`);
  }
  for (const [old, key] of Object.entries<string>(cfg.labels.aliases)) {
    if (!(key in LABEL_NAMES)) fail(`labels.aliases["${old}"]: no such label "${key}" (${Object.keys(LABEL_NAMES).join(', ')})`);
    if (PREFIXES.includes(key) !== old.endsWith('/')) fail(`labels.aliases["${old}"]: ${PREFIXES.includes(key) ? `"${key}" is a prefix, so its old name must end with a slash` : 'only a prefix ends with a slash'}`);
  }
  const full = (Object.keys(LABEL_NAMES) as LabelKey[]).map((k) => cfg.labels.namespace + (cfg.labels.names[k] ?? LABEL_NAMES[k]));
  const twice = full.find((n, i) => full.indexOf(n) !== i);
  if (twice) fail(`labels.names gives two labels the name ${twice}`);
  string(cfg.labels.conflict, 'labels.conflict');
  string(cfg.review.status, 'review.status');
  if (!['squash', 'merge', 'rebase'].includes(cfg.merge.method)) fail('merge.method must be squash, merge or rebase');
  if (!['ticks', 'tools'].includes(cfg.merge.keptBy)) fail('merge.keptBy must be ticks or tools');
  for (const list of ['labels', 'skipLabels']) {
    if (!Array.isArray(cfg.qa[list]) || cfg.qa[list].some((l) => typeof l !== 'string')) fail(`qa.${list} must be a list of label names`);
  }
  if (typeof cfg.uiReview.verdicts !== 'string' || !/^[\w.-]+$/.test(cfg.uiReview.verdicts)) fail('uiReview.verdicts must be the name of a label group ("qa-verdict")');
  for (const key of Object.keys(cfg.tick)) number(cfg.tick[key], `tick.${key}`);
  if (cfg.tick.ceiling < cfg.tick.minutes) fail('tick.ceiling must not be below tick.minutes');
  for (const key of Object.keys(cfg.sweep)) number(cfg.sweep[key], `sweep.${key}`);
  string(cfg.suppressions.file, 'suppressions.file', { nullable: true });
  string(cfg.suppressions.escapeLabel, 'suppressions.escapeLabel', { nullable: true });
  number(cfg.suppressions.stallDays, 'suppressions.stallDays');
  if (cfg.bots.prefix !== null && !/^[a-z0-9][a-z0-9-]*-$/.test(cfg.bots.prefix)) fail('bots.prefix must be lower-case letters, digits and hyphens, ending with a hyphen ("acme-")');
  if (!Array.isArray(cfg.bots.allow) || cfg.bots.allow.some((b: unknown) => typeof b !== 'string' || !/^[a-z0-9][a-z0-9-]*\*?$/.test(b))) fail('bots.allow must be a list of lower-case bot app names or prefixes ending in * ("orca-couchy-*", "agent-calcifer-1")');
  if (!Array.isArray(cfg.bots.own) || cfg.bots.own.some((b: unknown) => typeof b !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(b))) fail('bots.own must be a list of lower-case app names, without "[bot]" ("acme-swarm")');
  const both = cfg.bots.own.find((b: string) => cfg.bots.allow.includes(b));
  if (both) fail(`bots.own and bots.allow both name "${both}": the swarm's own app is no agent`);
  string(cfg.bots.org, 'bots.org', { nullable: true });
  if (!/^[A-Z][A-Z0-9_]*$/.test(cfg.bots.env ?? '')) fail('bots.env must be upper-case letters, digits and underscores ("SWARM")');
  string(cfg.host, 'host');
  string(cfg.tracker, 'tracker');
  for (const [name, key] of Object.entries(cfg.linear.teams)) {
    repo(name, `linear.teams["${name}"]: its name`);
    string(key, `linear.teams["${name}"]`);
  }
  string(cfg.linear.states.qa, 'linear.states.qa');
  string(cfg.linear.states.needsHuman, 'linear.states.needsHuman');
  string(cfg.linear.states.codeComplete, 'linear.states.codeComplete');
  for (const stage of ['backlog', 'unstarted', 'started', 'completed', 'cancelled']) string(cfg.linear.states[stage], `linear.states.${stage}`, { nullable: true });
  const stateNames = Object.values<string | null>(cfg.linear.states).filter(Boolean);
  const stateTwice = stateNames.find((name, i) => stateNames.indexOf(name) !== i);
  if (stateTwice) fail(`linear.states names "${stateTwice}" for two stages`);
  string(cfg.linear.groups.agent, 'linear.groups.agent', { nullable: true });
  string(cfg.linear.groups.protocol, 'linear.groups.protocol', { nullable: true });
  string(cfg.linear.groups.repo, 'linear.groups.repo');
  string(cfg.linear.workspace, 'linear.workspace', { nullable: true });
  string(cfg.moved, 'moved', { nullable: true });
  string(cfg.notes, 'notes', { nullable: true });
  if (!isObject(cfg.roles) || !Object.hasOwn(cfg.roles, 'general')) fail('roles must have a `general` role: the one a tick runs as when AGENT_ROLE is unset');
  const named = new Map<string, string>(); // a role's name or alias -> the role
  for (const [role, r] of Object.entries(cfg.roles)) {
    cfg.roles[role] = checkRole(role, r, cfg, fail, number);
    for (const n of [role, ...cfg.roles[role].aliases]) {
      if (named.has(n)) fail(`roles: "${n}" names both ${named.get(n)} and ${role}`);
      named.set(n, role);
    }
  }
}

/**
 * The settings in `given` (a parsed file) over the defaults, checked, with
 * what the rest of the code derives from them: `label` (every label's full
 * name, by LABEL_NAMES' keys), `linear.groups` filled in, and `file` and
 * `dir`: the file they came from and its directory, which relative paths
 * (`moved`, `notes`) are read from.
 */
export function resolveConfig(given: unknown = {}, { file = null }: { file?: string | null } = {}): SwarmConfig {
  let cfg: Raw;
  try {
    cfg = merge(DEFAULTS, given, '', OPEN);
    check(cfg);
  } catch (e) {
    throw new Error(`${file ?? 'swarm config'}: ${(e as Error).message}`);
  }
  const ns = cfg.labels.namespace;
  const stem = ns.slice(0, -1);
  cfg.label = Object.fromEntries((Object.keys(LABEL_NAMES) as LabelKey[]).map((k) => [k, ns + (cfg.labels.names[k] ?? LABEL_NAMES[k])]));
  cfg.linear.groups.agent ??= `${stem}-agent`;
  cfg.linear.groups.protocol ??= stem;
  cfg.file = file;
  cfg.dir = file ? dirname(file) : null;
  // check() has read every setting: from here they are what SwarmConfig says.
  return cfg as SwarmConfig;
}

/** Where the settings are: SWARM_CONFIG, else swarm.config.json beside the tools; null when there is neither. */
export function configFile(env: NodeJS.ProcessEnv = process.env, root: string = toolsRoot): string | null {
  if (env.SWARM_CONFIG) return isAbsolute(env.SWARM_CONFIG) ? env.SWARM_CONFIG : resolve(env.SWARM_CONFIG);
  const beside = join(root, 'swarm.config.json');
  return existsSync(beside) ? beside : null;
}

/** The settings in `file`, or the defaults for null. A file that is named and can't be read is an error, not the defaults. */
export function loadConfig(file: string | null): SwarmConfig {
  if (!file) return resolveConfig();
  let given: unknown;
  try {
    given = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    throw new Error(`${file}: ${err.code === 'ENOENT' ? 'no such file (SWARM_CONFIG names it)' : err.message}`);
  }
  return resolveConfig(given, { file });
}

/**
 * A path the settings give (`moved`, `notes`), from the directory their file
 * is in; null when it isn't set, or is relative with no file to be relative to.
 */
export function configPath(cfg: SwarmConfig, name: 'moved' | 'notes'): string | null {
  if (!cfg[name]) return null;
  if (isAbsolute(cfg[name])) return cfg[name];
  return cfg.dir ? join(cfg.dir, cfg[name]) : null;
}

/** This run's settings. */
export const config = loadConfig(configFile());
