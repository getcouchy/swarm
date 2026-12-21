// The protocol's documents, rendered from the settings (config.ts). An agent
// follows what PROTOCOL.md says and the tools enforce what the settings say,
// so the documents are written once as templates (templates/) and every name
// and number in them is filled in from the same settings the rules read.
//
// A template is Markdown with:
//   {{name}}                      a value from vars() below; an unknown name is an error
//   {{#if name}}…{{/if}}          kept when the value is set; {{#unless name}}…{{/unless}} when it isn't
//   {{note:slot}}                 this deployment's own words for that place: notes/<slot>.md beside the
//                                 settings file, or nothing. Alone on a line it is a paragraph, and the
//                                 line goes when there is no note; inside a sentence it is inlined.
// Blocks don't nest. And, from the roles in the settings and the functions' own templates
// (templates/functions/<name>.md, lib/functions/):
//   {{function:name}}             a function's section, from its template
//   {{steps:role}}                the role's steps as a numbered list, each function's section in full
//   {{brief:role}}                the same list, each step by its title and its number in the general tick
//   {{step:name}}                 a function's number among the general tick's steps; {{step:end}} the one after
//   {{step-range:a:b}}            "steps 1 to 3" from a's to b's, or "steps 1 and 2", or "step 1"
//   {{#if role.name}}…{{/if}}     kept when the settings have that role
//   {{#if step.name}}…{{/if}}     kept when the general role runs that function: guard a {{step:name}} the role may lack
//   {{#if role.name.focusFirst}}  kept when that role goes on to work outside focus once none in focus is left
//   {{roles}}                     the Roles table
//   {{role-phrases}}              what a prompt says for each role, for TICK.md
// A step's number is never written out: it comes from where its function is in the general role.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fill } from './branch-pattern.ts';
import { LABEL_NAMES, configPath, toolsRoot } from './config.ts';
import { FUNCTIONS } from './functions/index.ts';
import { DEFAULT_ROLE } from './roles/index.ts';
import type { LabelKey, RoleConfig, SwarmConfig } from './settings.ts';

/** A value a template can name: a string or number to fill in, true for a flag that is set, null for one that isn't. */
export type Value = string | number | boolean | null;
/** What a role directive is filled in from (roleParts). */
export type Parts = ReturnType<typeof roleParts>;

/** The documents that are rendered: templates/<name> to <name> at the root. */
export const DOCUMENTS = ['PROTOCOL.md', 'TICK.md', 'ARCHITECT.md'];

const code = (s: string) => `\`${s}\``;
const PROJECT_BRANCH = { 'project.id': '<identifier>', 'project.slug': '<slug>' };
/** `a`, `b` and `c`, each as code. */
const listed = (items: string[], last = 'and') => {
  const all = items.map(code);
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} ${last} ${all.at(-1)}`;
};

/** Every value a template can name, from the settings. */
export function vars(cfg: SwarmConfig): Record<string, Value> {
  const home = cfg.repos[0] ?? null;
  const ns = cfg.labels.namespace;
  const teams = new Map<string, string[]>(); // team key -> its repositories, in the order listed
  for (const [repo, key] of Object.entries(cfg.linear.teams)) teams.set(key, [...(teams.get(key) ?? []), repo]);
  const key = (home && cfg.linear.teams[home]) || [...teams.keys()][0] || 'ABC';
  const aliases = Object.entries<string>(cfg.labels.aliases);
  const out = {
    name: cfg.name,
    owner: cfg.owner,
    // The tools' repository, as a name and as the address a sandbox clones.
    tools: cfg.toolsRepo ?? "the swarm's tools repository",
    'tools.url': cfg.toolsRepo ? `https://github.com/${cfg.toolsRepo}` : '<the address of the swarm\'s tools repository>',
    org: home ? home.split('/')[0]! : null,
    home: home ?? '<the home repository>',
    // A second repository, for the examples that name a pull request outside the home repository.
    other: cfg.repos[1] ?? 'owner/other',
    repos: cfg.repos.length ? listed(cfg.repos) : null,
    design: cfg.designRepo ?? 'the design repository (the settings name none: `designRepo`)',
    'design.name': cfg.designRepo ? cfg.designRepo.split('/')[1]! : 'the design repository',
    base: cfg.baseBranch,
    ns,
    status: cfg.review.status,
    conflict: cfg.labels.conflict,
    'merge.method': cfg.merge.method,
    // Set while the ticks keep auto-merge right (merge.keptBy, as automerge.ts reads it); else the sweep and jobs/reviewed.ts do.
    'merge.byTicks': cfg.merge.keptBy === 'ticks' ? true : null,
    'qa.labels': cfg.qa.labels.length ? listed(cfg.qa.labels, 'or') : null,
    'qa.skipLabels': cfg.qa.skipLabels.length ? listed(cfg.qa.skipLabels, 'and') : null,
    // The label group a ui-review's verdict on a merged work item goes in: `qa-verdict/pass`.
    'ui.verdicts': cfg.uiReview.verdicts,
    'tick.minutes': cfg.tick.minutes,
    'tick.ceiling': cfg.tick.ceiling,
    'claim.minutes': cfg.sweep.claimMinutes,
    // An agent's GitHub App is <bot><name>; its sandbox's variables start with <BOT>.
    bot: cfg.bots.prefix,
    BOT: cfg.bots.env,
    KEY: key,
    'g.agent': cfg.linear.groups.agent,
    'g.protocol': cfg.linear.groups.protocol,
    'g.repo': cfg.linear.groups.repo,
    'state.qa': cfg.linear.states.qa,
    'state.needsHuman': cfg.linear.states.needsHuman,
    'state.codeComplete': cfg.linear.states.codeComplete,
    // The stages that follow Linear's types of state: the state the settings name for each, else the name Linear gives
    // a new team's.
    'state.backlog': cfg.linear.states.backlog ?? 'Backlog',
    'state.unstarted': cfg.linear.states.unstarted ?? 'Todo',
    'state.started': cfg.linear.states.started ?? 'In Progress',
    'state.completed': cfg.linear.states.completed ?? 'Done',
    'state.cancelled': cfg.linear.states.cancelled ?? 'Canceled',
    // What a project's branch is called, where projects are built on branches of their own; else unset,
    // and `projectBranches.pattern` is what a branch left from when they were is called.
    projectBranches: cfg.projects.branching.strategy === 'project_branches' ? fill(cfg.projects.branching.pattern, PROJECT_BRANCH) : null,
    'projectBranches.pattern': fill(cfg.projects.branching.pattern, PROJECT_BRANCH),
    // The projects whose work ships item by item into the base branch, where the rest are built on branches.
    'projectBranches.direct': cfg.projects.branching.strategy === 'project_branches' && cfg.projects.branching.direct.length ? listed(cfg.projects.branching.direct) : null,
    // The project status that waits for the owner's pass (validation.ts), when there is one; the one before it; and the checklist's title.
    validation: cfg.projects.validation.status,
    'validation.active': cfg.projects.validation.active,
    'validation.checklist': cfg.projects.validation.checklist,
    // What a work item's branch is called.
    issueBranch: fill(cfg.issues.branching.pattern, { 'issue.id': '<key>', 'issue.slug': '<slug>' }),
    // The title of a project's pull request, as the settings write it.
    'projectBranches.title': cfg.projects.branching.pulls.title.replace(/%\{([\w.]+)\}/g, (_: string, field: string) => ({ 'project.id': '<identifier>', 'project.name': '<project>', 'project.url': '<url>' } as Record<string, string>)[field] ?? `<${field}>`),
    'linear.url': cfg.linear.workspace ? `https://linear.app/${cfg.linear.workspace}` : null,
    'linear.workspace': cfg.linear.workspace,
    // "The work for `a/b` and `a/c` is in team `ABC`.", a sentence for each team.
    teams: teams.size ? [...teams].map(([k, repos]) => `The work for ${listed(repos)} is in team ${code(k)}.`).join(' ') : null,
    // "`merge/hold` for `swarm/hold`, …": what labels were called before.
    aliases: aliases.length ? aliases.map(([old, k]) => `${code(old.endsWith('/') ? `${old}<name>` : old)} for ${code(old.endsWith('/') ? `${cfg.label[k as LabelKey]}<name>` : cfg.label[k as LabelKey])}`).join(', ') : null,
  };
  const values: Record<string, Value> = out;
  // Each role the settings have, for {{#if role.<name>}}.
  // And whether it goes on to work outside focus when none in focus is left, for {{#if role.<name>.focusFirst}}.
  for (const [name, r] of Object.entries(cfg.roles)) {
    values[`role.${name}`] = true;
    values[`role.${name}.focusFirst`] = r.scope === 'focus-first' ? true : null;
  }
  for (const f of cfg.roles[DEFAULT_ROLE]!.functions) values[`step.${f}`] = true;
  for (const k of Object.keys(LABEL_NAMES) as LabelKey[]) {
    values[`l.${k}`] = cfg.label[k]; // swarm/needs-human
    values[`c.${k}`] = cfg.label[k].slice(ns.length); // needs-human: what Linear calls it inside its group
  }
  return values;
}

/** This deployment's note for a slot, trimmed; '' when it has none. */
export function noteReader(cfg: SwarmConfig): (slot: string) => string {
  const dir = configPath(cfg, 'notes');
  return (slot) => {
    const file = dir && join(dir, `${slot}.md`);
    return file && existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  };
}

const display = (role: string) => (role.length <= 2 ? role.toUpperCase() : role[0]!.toUpperCase() + role.slice(1));
const and = (items: string[], last = 'and') => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`);

/**
 * What the role directives fill in, for `cfg`: the functions' templates under
 * `root`, and the roles. `protocol` is PROTOCOL.md's template, whose headings
 * say which roles have a section of their own.
 */
export function roleParts(cfg: SwarmConfig, root = toolsRoot, protocol = '') {
  // The default role (general): the step numbers come from its order, and its section is "Your tick". The
  // roles aren't resolved here: a document is rendered from settings that may name what isn't checked yet.
  const main = { name: DEFAULT_ROLE, ...cfg.roles[DEFAULT_ROLE]! }; // config.ts refuses settings without one
  const general: string[] = main.functions;
  const fragment = (name: string) => {
    const file = join(root, 'templates', 'functions', `${name}.md`);
    if (!existsSync(file)) throw new Error(`{{function:${name}}}: no templates/functions/${name}.md`);
    return readFileSync(file, 'utf8').trim();
  };
  // A role the settings don't have lists no steps: its section goes with an {{#if role.<name>}} around it.
  // Only a name the settings hold themselves is a role, never one every object inherits (`constructor`).
  const role = (name: string): Pick<RoleConfig, 'functions' | 'aliases'> & { scope?: RoleConfig['scope'] } =>
    (Object.hasOwn(cfg.roles, name) ? cfg.roles[name] : undefined) ?? { functions: [], aliases: [] };
  const step = (name: string) => {
    if (name === 'end') return general.length + 1;
    const at = general.indexOf(name);
    if (at < 0) throw new Error(`{{step:${name}}}: ${name} is not one of the ${main.name} tick's steps (${general.join(', ')})`);
    return at + 1;
  };
  // A function's title: the bold words its section starts with, less a full stop.
  const title = (name: string) => /^\*\*(.+?)\.?\*\*/.exec(fragment(name))?.[1] ?? name;
  const indent = (text: string) => text.split('\n').map((l, i) => (i && l ? `   ${l}` : l)).join('\n');
  const section = (name: string) => (name === main.name ? 'Your tick' : `${display(name)} ticks`);
  const hasSection = (name: string) => name === main.name || protocol.includes(`\n## ${section(name)}\n`);
  const prompt = (name: string) => (name === main.name ? `"run your tick" or "run your ${name} tick"` : `"run your ${name} tick"`);
  const range = (a: string, b: string) => {
    const [from, to] = [step(a), step(b)];
    return from === to ? `step ${from}` : to === from + 1 ? `steps ${from} and ${to}` : `steps ${from} to ${to}`;
  };
  return {
    function: fragment,
    step,
    range,
    steps: (name: string) => role(name).functions.map((f, i) => `${i + 1}. ${indent(fragment(f))}`).join('\n'),
    brief: (name: string) => {
      const r = role(name);
      // The scope is said once per step, unless its title says it already.
      const said = r.scope === 'focus' ? ', for work in focus only' : r.scope === 'focus-first' ? ', for work in focus first' : '';
      const scoped = (f: string) => (said && !/\bin focus\b/.test(title(f)) ? said : '');
      return r.functions.map((f, i) => `${i + 1}. **${title(f)}**${general.includes(f) ? ` (step ${step(f)})` : ''}${scoped(f)}.`).join('\n');
    },
    roles: () => [
      '| Role | `AGENT_ROLE` | The prompt says | Does |',
      '| --- | --- | --- | --- |',
      ...Object.entries(cfg.roles).map(([name, r]) => {
        const names = (name === main.name ? `unset or ${code(name)}` : code(name)) + (r.aliases.length ? ` (once ${and(r.aliases.map(code), 'or')})` : '');
        const does = and(r.functions.map((f) => FUNCTIONS[f]?.summary ?? f)) + (r.scope === 'focus' ? ', only for work in focus' : r.scope === 'focus-first' ? ', for work in focus first' : '');
        return `| **${display(name)}** | ${names} | ${prompt(name)} | ${does}${hasSection(name) ? ` ("${section(name)}")` : ''} |`;
      }),
    ].join('\n'),
    phrases: () => and(Object.entries(cfg.roles).map(([name, r]) => {
      // A prompt that says a name the role had once means the role: "run your focus tick" is a builder's.
      const older = r.aliases.length ? `; once ${and(r.aliases.map(code), 'or')}` : '';
      if (name === main.name) return `${prompt(name)} (a ${name} tick${older})`;
      return `${prompt(name)} (${hasSection(name) ? `PROTOCOL.md, "${section(name)}"; ` : ''}set \`AGENT_ROLE=${name}\`${older})`;
    }), 'or'),
  };
}

/** The role directives, when a template uses one with nothing to fill it from. */
const noParts = new Proxy({} as Parts, { get: (_, kind) => () => { throw new Error(`a {{${String(kind)}…}} directive needs the roles (lib/render.ts, roleParts)`); } });

/** `template` with its role directives, blocks, notes and values filled in. */
export function render(template: string, values: Record<string, Value>, note: (slot: string) => string = () => '', parts: Parts = noParts): string {
  const value = (name: string): Value => {
    if (!(name in values)) {
      if (/^(role|step)\./.test(name)) return null; // a role the settings don't have, or a step the general role doesn't
      throw new Error(`{{${name}}}: no such value (lib/render.ts, vars)`);
    }
    return values[name]!;
  };
  const keep = (kind: string, name: string) => (kind === 'if') === (value(name) !== null && value(name) !== '');
  return template
    // Sections first, so what they say is filled in like the rest.
    .replace(/\{\{function:([\w-]+)\}\}/g, (_, name: string) => parts.function(name))
    .replace(/\{\{steps:([\w-]+)\}\}/g, (_, role: string) => parts.steps(role))
    .replace(/\{\{brief:([\w-]+)\}\}/g, (_, role: string) => parts.brief(role))
    .replace(/\{\{roles\}\}/g, () => parts.roles())
    .replace(/\{\{role-phrases\}\}/g, () => parts.phrases())
    // A block whose markers have lines of their own takes those lines with it.
    .replace(/^\{\{#(if|unless) ([\w.]+)\}\}\n([\s\S]*?)^\{\{\/\1\}\}\n/gm, (_, kind: string, name: string, body: string) => (keep(kind, name) ? body : ''))
    .replace(/\{\{#(if|unless) ([\w.]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, kind: string, name: string, body: string) => (keep(kind, name) ? body : ''))
    // After the blocks: a step cited only where its function runs goes with the block that cites it.
    .replace(/\{\{step-range:([\w-]+):([\w-]+)\}\}/g, (_, a: string, b: string) => parts.range(a, b))
    .replace(/\{\{step:([\w-]+)\}\}/g, (_, name: string) => String(parts.step(name)))
    // A note alone on its line is a paragraph: with no note, the line and the blank one after it go.
    .replace(/^\{\{note:([\w-]+)\}\}\n(\n?)/gm, (_, slot: string, blank: string) => (note(slot) ? `${note(slot)}\n${blank}` : ''))
    .replace(/\{\{note:([\w-]+)\}\}/g, (_, slot: string) => note(slot))
    .replace(/\{\{([\w.]+)\}\}/g, (_, name: string) => {
      const v = value(name);
      if (v === null) throw new Error(`{{${name}}} is not set in the settings; put it inside {{#if ${name}}}`);
      return String(v);
    });
}

const banner = (name: string) => `<!-- Rendered from templates/${name} with the settings (swarm.config.json). Don't edit this file: change the template, or the settings, and run \`npm run docs\`. -->\n\n`;

/** One document, rendered for `cfg`, as it is written to the root. */
export function renderDocument(name: string, cfg: SwarmConfig, root = toolsRoot): string {
  const template = readFileSync(join(root, 'templates', name), 'utf8');
  try {
    const protocol = readFileSync(join(root, 'templates', 'PROTOCOL.md'), 'utf8');
    return banner(name) + render(template, vars(cfg), noteReader(cfg), roleParts(cfg, root, protocol));
  } catch (e) {
    throw new Error(`templates/${name}: ${(e as Error).message}`);
  }
}
