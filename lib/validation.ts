// The owner's pass over a finished project (PROTOCOL.md, "Validating a
// project"): once every work item of a project has shipped, the swarm puts its
// acceptance checklist, which its spec lists, in a document of the project's in the tracker, and moves the
// project to the settings' `projects.validation.status`. The owner walks the
// list once and marks the project complete; no tool ever does that.
//
// The sweep (keepValidation) sees when a checklist is due and files a work item
// that asks for it, labelled `swarm/validation`, outside the project: an open item
// inside would hold the project back. A pm tick takes it (functions/validation.ts).
// A checklist is due when a project's work has all shipped and
//
// - it has no checklist yet, whichever of the two statuses it is in;
// - it is back in `projects.validation.active`: the owner's pass found something, or
//   more work was approved, and that has shipped now;
// - or its checklist doesn't name every item that shipped.
//
// So the checklist names each item it covers by key, and nothing else has to be
// remembered from one run to the next.

import { config } from './config.ts';
import { shipsDirect } from './projects.ts';
import { AGENT_PREFIX, VALIDATION, handsOff, providers, requestKind, waitsForUiReview } from './rules.ts';
import { FunctionUsage } from './functions/usage.ts';
import type { CommandOutput } from './args.ts';
import type { Client, ClientReads } from './client.ts';
import type { Key } from './refs.ts';
import type { WorkItems } from './trackers/index.ts';
import type { ProjectState, WorkItem } from './trackers/types.ts';

/** One criterion of a checklist: its line, whether the owner ticked it, and what the owner wrote under it. */
export interface Check { text: string; ticked: boolean; note: string }

const BOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const NOTHING = /^\s*(?:[-*+]\s+)?nothing to check:/im;

/**
 * The criteria of a checklist. A criterion is one line, so whatever stands
 * under it, up to the next one or the next heading, is the owner's note.
 */
export function checksIn(body: string): Check[] {
  const checks: Check[] = [];
  let at: Check | null = null;
  for (const line of body.split('\n')) {
    const box = BOX.exec(line);
    if (box) checks.push(at = { text: box[2]!.trim(), ticked: box[1] !== ' ', note: '' });
    else if (/^#{1,6}\s/.test(line)) at = null;
    else if (at && line.trim()) at.note = [at.note, line.trim()].filter(Boolean).join('\n');
  }
  return checks;
}

/**
 * The checks a feature's spec lists for the owner's pass, in the section titled as
 * the checklist is; null where the spec has none. A line under a check carries it on: a spec holds no notes.
 */
export function specChecks(spec: string): string[] | null {
  const lines = spec.split('\n');
  const title = config.projects.validation.checklist.toLowerCase();
  const from = lines.findIndex((l) => /^##\s/.test(l) && l.slice(2).trim().toLowerCase() === title);
  if (from < 0) return null;
  const to = lines.findIndex((l, i) => i > from && /^##?\s/.test(l));
  return checksIn(lines.slice(from + 1, to < 0 ? undefined : to).join('\n')).map((c) => `${c.text} ${c.note}`);
}
const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The work items a checklist names, by key. A project's identifier (`P-ABC-4`) is not one. */
export const namedIn = (body: string): Set<Key> => new Set([...body.matchAll(/(?<![\w-])[A-Z][A-Z0-9]*-\d+\b/g)].map((m) => m[0] as Key));

const label = (p: Pick<ProjectState, 'identifier' | 'name'>) => [p.identifier, p.name].filter(Boolean).join(': ');

/** The short id of the project a request names: the end of the address on its "Project:" line. */
export function requestedSlug(body: string | null | undefined): string | null {
  const url = /^Project:.*?(https?:\/\/[^\s)>]+)/m.exec(body ?? '')?.[1];
  const part = url && /\/project\/([^/?#]+)/.exec(url)?.[1];
  return part ? part.slice(part.lastIndexOf('-') + 1) : null;
}

/** The project a `swarm/validation` item asks about, or a FunctionUsage that says what is wrong with the item. */
export async function requestedProject(client: Pick<Client, 'project'>, item: Pick<WorkItem, 'key' | 'body'>): Promise<ProjectState> {
  const slug = requestedSlug(item.body);
  if (!slug) throw new FunctionUsage(`${item.key} names no project: its description needs a line "Project: [<name>](<the project's address>)".`);
  const project = await client.project?.(slug);
  if (!project) throw new FunctionUsage(`${item.key}: the tracker has no project ${slug}.`);
  return project;
}

/** The project's work that hasn't shipped, whichever repository it is for. */
const openIn = (items: WorkItem[], project: ProjectState) => items.filter((i) => i.project === project.id && i.state === 'open');

type Reads = Pick<ClientReads, 'project' | 'shipped' | 'everyItem'>;

/** `agent.ts checklist <key>`: what the pm tick that holds the request writes the checklist from. */
export async function readChecklist(client: Reads, item: WorkItem): Promise<CommandOutput> {
  const project = await requestedProject(client, item);
  const [shipped, items] = await Promise.all([client.shipped!(project.id), client.everyItem!()]);
  const body = project.checklist?.body ?? '';
  const named = namedIn(body);
  const checks = checksIn(body);
  return {
    key: item.key,
    project: { identifier: project.identifier, name: project.name, url: project.url, status: project.status },
    open: openIn(items, project).map((i) => ({ key: i.key, title: i.title, stage: i.stage })),
    shipped: shipped.map((s) => ({ ...s, named: named.has(s.key) })),
    checklist: project.checklist ? { url: project.checklist.url, seen: project.checklist.updatedAt, body } : null,
    failed: checks.filter((c) => !c.ticked && c.note).map(({ text, note }) => ({ check: text, note })),
    then: `Read each shipped item with its comments (agent.ts show <key>) and the feature's spec, then finish with agent.ts done ${item.key} --as=validation --body=<checklist.md> --spec=<spec.md, where it has the list>${project.checklist ? ` --seen=${project.checklist.updatedAt}` : ''}.`,
  };
}

/**
 * `done <key> --as=validation`: the checklist goes on the project, the project
 * to the owner, and the request is Done. Refused while the project has open
 * work, for a checklist that leaves a shipped item out or rewords a check of the
 * feature's spec (`spec`, which the owner approved by merging it), and when the
 * owner changed the one there since this tick read it (`seen`): ticks and notes
 * are the owner's.
 */
export async function submitChecklist(client: Client, key: Key, { body, seen, spec }: { body: string; seen?: string | undefined; spec?: string | undefined }, me: string): Promise<CommandOutput> {
  const { status, active } = config.projects.validation;
  if (!status) throw new FunctionUsage('The settings have no validation stage (projects.validation.status).');
  const item = await client.issue(key);
  if (!item || requestKind(item) !== 'validation') throw new FunctionUsage(`done --as=validation is for a work item labelled ${VALIDATION}; ${key} is not one.`);
  if (!providers(item).includes(me)) throw new FunctionUsage(`${key}: claim it first (agent.ts claim ${key}).`);
  const project = await requestedProject(client, item);
  if (![status, active].includes(project.status)) throw new FunctionUsage(`${label(project)} is ${project.status}, neither ${active} nor ${status}: it needs no checklist. Say so with agent.ts needs-human ${key} if that looks wrong.`);
  const open = openIn(await client.everyItem!(), project).map((i) => i.key);
  if (open.length) throw new FunctionUsage(`${label(project)} has work that hasn't shipped: ${open.join(', ')}. Its checklist waits for it: finish with agent.ts submit ${key} "<why>" --filed=${open.join(',')}, and the sweep asks again once that ships.`);
  if (project.checklist && project.checklist.updatedAt !== seen) throw new FunctionUsage(`${project.checklist.url} has changed since you read it, or you gave no --seen: read it again (agent.ts checklist ${key}), keep what is new there, and pass its \`seen\`.`);
  const named = namedIn(body);
  const missing = (await client.shipped!(project.id)).filter((s) => !named.has(s.key));
  if (missing.length) throw new FunctionUsage(`The checklist leaves out ${missing.map((s) => `${s.key} ("${s.title}")`).join(', ')}. Name each shipped item beside the check that covers it, or under "Left out" with why.`);
  const checks = checksIn(body);
  if (!checks.length && !NOTHING.test(body)) throw new FunctionUsage('The checklist has no check ("- [ ] …"). Where nothing the project shipped can be seen by a person, say so in a line that starts "Nothing to check:".');
  const agreed = spec === undefined ? null : specChecks(spec);
  if (spec !== undefined && !agreed?.length) throw new FunctionUsage(`The spec has no checks under "## ${config.projects.validation.checklist}": write the list from the work items, and leave --spec off.`);
  const lost = (agreed ?? []).filter((a) => !checks.some((c) => plain(c.text).startsWith(plain(a))));
  if (lost.length) throw new FunctionUsage(`The checklist leaves out or rewords ${lost.length === 1 ? 'a check' : `${lost.length} checks`} of the spec: ${lost.map((l) => `"${plain(l)}"`).join(', ')}. Copy each word for word, and add what differs at its end.`);
  const saved = await client.saveChecklist!(project, body);
  if (project.status !== status) await client.setProjectStatus!(project.id, status);
  await client.comment(key, `${label(project)} is in ${status}, with ${checks.length} ${checks.length === 1 ? 'check' : 'checks'} to walk, ${agreed ? 'from the spec' : 'written from its work items'}: ${saved?.url ?? project.url}\n\n<!-- agent: ${me} -->`);
  // It keeps its label, so it is Done before the lock comes off: no other tick takes it.
  await client.setStage(key, 'completed');
  await client.removeLabel(key, AGENT_PREFIX + me);
  return { key, project: project.identifier ?? project.slug, status, checklist: saved?.url ?? null, checks: checks.length, released: [key] };
}

/** What keepValidation needs of the sweep's client. */
export type ValidationGh = { repo: string } & Partial<Pick<WorkItems, 'projects' | 'shipped' | 'everyItem'>> & Partial<Pick<Client, 'createIssue'>>;
export interface ValidationFlag { section: string; key: string; line: string }
const SECTION = 'Projects to validate';

/** The work item that asks for a project's checklist: its title and description. */
export function requestFor(project: ProjectState, why: string): { title: string; body: string } {
  const { status } = config.projects.validation;
  return {
    title: `Write the acceptance checklist for ${project.name}`,
    body: [
      `Project: [${label(project)}](${project.url})`,
      '',
      `Every work item of this project has shipped, and ${why}. Put together the list ${config.owner ?? 'the owner'} checks in one pass before the project is marked complete, from the feature's spec where it has one, as the protocol's "Validating a project" says. It goes on the project as "${config.projects.validation.checklist}", and the project to ${status}.`,
      '',
      'Filed by the sweep, outside the project so that it does not hold the project back.',
    ].join('\n'),
  };
}

/**
 * Ask for the checklist of each project whose work has all shipped, once, and
 * list on the desk those that wait for the owner. Only the home repository's
 * sweep does it: a project's work can be in several repositories, and each has
 * a sweep of its own. Work in Review counts as shipped, once a ui-review's
 * verdict stands on it where a role walks merged work (`walked`): a walk that
 * fails sends the item back, and the owner would walk a list that isn't true.
 */
export async function keepValidation(gh: ValidationGh, { walked = false }: { walked?: boolean } = {}): Promise<{ lines: string[]; flags: ValidationFlag[] }> {
  const lines: string[] = [];
  const flags: ValidationFlag[] = [];
  const { status, active } = config.projects.validation;
  if (!status || !gh.projects || !gh.shipped || !gh.everyItem || !gh.createIssue || gh.repo !== (config.repos[0] ?? gh.repo)) return { lines, flags };
  const [projects, items] = await Promise.all([gh.projects([active, status]), gh.everyItem()]);
  const asked = new Set(items.filter((i) => i.state === 'open' && requestKind(i) === 'validation').map((i) => requestedSlug(i.body)));
  for (const project of projects) {
    if (shipsDirect({ project: project.id, projectSlug: project.slug, projectIdentifier: project.identifier })) continue; // an ongoing queue
    const open = openIn(items, project);
    const unwalked = walked ? items.filter((i) => i.project === project.id && waitsForUiReview(i)) : [];
    const name = `[${label(project)}](${project.url})`;
    if (open.length || unwalked.length) {
      if (project.status === status) flags.push({ section: SECTION, key: `validating:${project.slug}`, line: `${name} is in ${status}, but ${[...open, ...unwalked].map((i) => i.key).join(', ')} ${open.length + unwalked.length > 1 ? 'have' : 'has'} yet to ship or be walked: its checklist is brought up to date after that.` });
      continue;
    }
    if (asked.has(project.slug)) continue;
    const shipped = await gh.shipped(project.id);
    if (!shipped.length) continue; // nothing in it yet
    const named = namedIn(project.checklist?.body ?? '');
    const missing = shipped.filter((s) => !named.has(s.key));
    const why = !project.checklist ? 'it has no acceptance checklist yet'
      : project.status !== status ? `it is back in ${active}: its checklist (${project.checklist.url}) may hold the owner's notes, and needs bringing up to date`
        : missing.length ? `${missing.map((s) => s.key).join(', ')} shipped since its checklist (${project.checklist.url}) was written` : null;
    if (!why) {
      const checks = checksIn(project.checklist!.body);
      flags.push({ section: SECTION, key: `validation:${project.slug}`, line: `${name} is ready for your pass: [${checks.filter((c) => c.ticked).length} of ${checks.length} checks ticked](${project.checklist!.url}).` });
      continue;
    }
    const { title, body } = requestFor(project, why);
    const made = await gh.createIssue(title, body, [VALIDATION], { stage: 'unstarted' });
    if (made) lines.push(`${label(project)}: asked for its acceptance checklist in ${made.key} (${why}).`);
  }
  return { lines, flags };
}
