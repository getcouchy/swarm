// The commands a pm tick works a work item with (PROTOCOL.md,
// "PM ticks"), the two any tick reads one with (`show` and `images`), and how any tick
// splits one it is building (`create --sub` and `submit --split`: "Splitting a work item"). Each gets
// the work item's client (client.ts) and returns what agent.ts prints.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { config } from './config.ts';
import { designPaths, entryWorkItem, parseDesign, reportDesign } from './design.ts';
import { titleWarnings } from './titles.ts';
import { AGENT_PREFIX, DESIGN, FOCUS, QA_FEEDBACK, TASK_BREAKDOWN, TECH_DESIGN, NEEDS_PREFIX, NS, blockGraph, isReady, labelNames, providers, requestKind, uiVerdictLabels } from './rules.ts';
import { inputs } from './args.ts';
import { requestedProject } from './validation.ts';
import type { CommandCtx, CommandOutput } from './args.ts';
import type { Client } from './client.ts';
import type { Priority, WorkItem } from './trackers/types.ts';

type AnyRef = string | number;
/** What a command here is given: the work item's tracker and the agent (CommandCtx), and where images go. */
export interface BreakdownCtx extends CommandCtx {
  writeFile?: (path: string, bytes: Uint8Array) => void;
  mkdir?: (dir: string) => void;
  dir?: string;
}

/** How each command here is run, for its usage line. */
export const USAGES = {
  show: 'show <key>',
  images: 'images <key> [--dir=<path>]',
  describe: 'describe <key> <file.md> [--title=<title>] [--keep-title]',
  create: 'create <key> <file.md> [--title=<title>] [--keep-title] [--labels=a,-b] [--blocked-by=<keys>] [--priority=<p>] [--sub | --ready | --qa-feedback]',
  'blocked-by': 'blocked-by <key> <keys>',
  labels: 'labels <key> +<name> -<name>…',
  attach: 'attach <key> <file>…',
  submit: 'submit <key> "<summary>" [--replaced-by=<slice keys> | --filed=<work item keys> | --split=<sub-issue keys> [--drop=<sub-issue keys>] | --design=<tech-design.md>]',
  'file-design': 'file-design <key> --design=<tech-design.md>',
  'return-design': 'return-design <key> "<the entries, and what each lacks>" [--design-item=<key>]',
};

/**
 * The commands any tick may run on a work item: read it, edit it, split it,
 * submit it. The rest here are a function's own, and reach agent.ts through
 * it (lib/functions/): file-design and return-design are breakdown's.
 */
/**
 * What submit takes, declared once (args.ts): the summary, and the ending its work takes.
 * Breakdown's and tech-design's done are submit, and their usage comes from here.
 * "At most one ending" and "holding it" stay submit's own checks, below.
 */
export const SUBMIT = inputs({
  summary: { kind: 'text' },
  'replaced-by': { kind: 'refs', hint: 'slice keys' },
  filed: { kind: 'refs', hint: 'work item keys' },
  split: { kind: 'refs', hint: 'sub-issue keys' },
  design: { kind: 'file', hint: 'tech-design.md' },
});

export const ITEM_COMMANDS: (keyof typeof USAGES)[] = ['show', 'images', 'describe', 'create', 'blocked-by', 'labels', 'attach', 'submit'];

export const BREAKDOWN_COMMANDS = Object.keys(USAGES);
export const BREAKDOWN_USAGE = Object.values(USAGES).join(' | ');

/** A command line a pm tick's command can't run: commands.ts turns it into a UsageError. */
export class BreakdownUsage extends Error {}

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.html': 'text/html', '.md': 'text/markdown', '.txt': 'text/plain',
};
const EXT = Object.fromEntries(Object.entries(TYPES).map(([e, t]) => [t, e]));
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

const opt = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const positional = (args: string[]) => args.filter((a) => !a.startsWith('--'));
const keys = (text: string | null | undefined) => (text ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * The title and body of a Markdown file: `--title`, else its first line when
 * that is a `# ` heading (which then leaves the body).
 */
export function titled(md: string, title?: string): { title: string; body: string } {
  const [first, ...rest] = md.split('\n');
  const h = /^#\s+(.+)$/.exec(first ?? '');
  if (title) return { title, body: md };
  if (!h) throw new BreakdownUsage('create needs --title, or a file whose first line is "# <title>".');
  return { title: h[1]!.trim(), body: rest.join('\n').replace(/^\n+/, '') };
}

/**
 * Stops a command before it writes a title with quirks PROTOCOL.md, "Writing a
 * work item", names, unless `--keep-title` says the agent read them and keeps
 * it as it is.
 */
function checkTitle(title: string, args: string[]) {
  const found = titleWarnings(title);
  if (!found.length || args.includes('--keep-title')) return found;
  throw new BreakdownUsage([
    `The title "${title}" reads poorly (PROTOCOL.md, "Writing a work item"):`,
    ...found.map((f) => `- ${f.quirk}: ${f.why}`),
    'Rewrite it, or pass --keep-title to keep it as it is.',
  ].join('\n'));
}

/** The tech-design.md at `--design`, or a BreakdownUsage that says what to pass. */
function readDesign(path: string | undefined, readFile: (p: string, e: 'utf8') => string, { needs, from }: { needs: string; from: string }): string {
  if (!path) throw new BreakdownUsage(`${needs} takes --design=<path to tech-design.md>, ${from}.`);
  let md: string | undefined;
  try {
    md = readFile(path, 'utf8');
  } catch {
    md = undefined;
  }
  if (typeof md !== 'string') throw new BreakdownUsage(`${path}: can't read it. Pass ${from}.`);
  return md;
}

/**
 * Stops an architect's submit until a pm tick could file the design's
 * proposed issue sequence as written (design.ts): once the owner merges it,
 * a missing part costs a round trip through the owner.
 */
function checkDesignFile(path: string | undefined, readFile: (p: string, e: 'utf8') => string) {
  const md = readDesign(path, readFile, { needs: 'submit on a technical design', from: "the tech-design.md its pull request adds, in your design checkout on the pull request's branch" });
  const report = reportDesign(path!, md); // readDesign threw without one
  if (!report.ok) throw new BreakdownUsage(`${report.text}\n\nFix each one, push the fix to the same pull request, then submit again.`);
}

const group = (label: string) => (label.includes('/') ? label.slice(0, label.lastIndexOf('/') + 1) : null);

/**
 * The labels of a slice of `item`: the item's own that
 * say what the work is and how much it matters (its product labels,
 * `swarm/focus`, `swarm/needs/<thing>`), then `given`. A given label takes the
 * place of the item's label in the same group (`area/api` for `area/app`);
 * `-<name>` leaves one of the item's off, and one the tracker has retired
 * stays behind. The other swarm/ labels are about the item itself, and none
 * is the agent's to add.
 */
export function sliceLabels(item: Pick<WorkItem, 'labels'>, given: string[] = []): string[] {
  const off = new Set(given.filter((l) => l.startsWith('-')).map((l) => l.slice(1)));
  const added = given.filter((l) => !l.startsWith('-') && !l.startsWith(NS));
  const groups = new Set(added.map(group).filter(Boolean));
  const kept = labelNames({ labels: item.labels.filter((l) => !l.retired) })
    .filter((l) => !l.startsWith(NS) || l === FOCUS || l.startsWith(NEEDS_PREFIX))
    .filter((l) => !off.has(l) && !groups.has(group(l)));
  return [...new Set([...kept, ...added])];
}

/**
 * Reads the open work items that wait on one: by a "blocked by" relation, or
 * by naming it after "Blocked by" in their description.
 */
async function waiters(client: Pick<Client, 'openIssues' | 'blocking'>) {
  const named = blockGraph(await client.openIssues());
  return async (item: WorkItem): Promise<AnyRef[]> => [...new Set([...await client.blocking(item), ...(named.get(item.number) ?? [])])];
}

/**
 * Run one of BREAKDOWN_COMMANDS. ctx: { client (the work item's tracker), me,
 * readFile, writeFile, mkdir, dir (where images go) }.
 */
export async function breakdownCommand(
  cmd: string,
  args: string[],
  { client, me, readFile = readFileSync, writeFile = writeFileSync, mkdir = (d) => mkdirSync(d, { recursive: true }), dir = tmpdir() }: BreakdownCtx,
): Promise<CommandOutput> {
  const [key, ...rest] = positional(args);
  if (!key) throw new BreakdownUsage(`Usage: agent.ts ${BREAKDOWN_USAGE.split(' | ').find((u) => u.startsWith(cmd))}`);
  const item = await client.issue(key);
  if (!item) throw new BreakdownUsage(`${key}: no such work item.`);
  const holding = () => {
    if (!providers(item).includes(me)) throw new BreakdownUsage(`${cmd} changes ${key}: claim it first (agent.ts claim ${key}).`);
  };
  // Its sub-issues go to Todo on the owner's approval of the item itself, so it must have that.
  const splittable = () => {
    if (requestKind(item)) throw new BreakdownUsage(`${key} is waiting for ${requestKind(item)}: its slices are work items of their own, never sub-issues.`);
    if (!isReady(item)) throw new BreakdownUsage(`${key} is in ${item.stage}: only an item in Todo or In Progress is split into sub-issues.`);
  };
  // Its open sub-issues. A WorkItem's parent is the tracker's id for it; one this run just made may carry the key.
  const openParts = async () => (await client.openIssues()).filter((i) => i.key !== item.key && i.parent != null && (i.parent === item.id || i.parent === item.key));
  // file-design and return-design work a merged technical design's "Task breakdown" item.
  const breakdownOnly = () => {
    if (requestKind(item) !== 'task-breakdown') throw new BreakdownUsage(`${cmd} takes only a "Task breakdown" item (${TASK_BREAKDOWN}), the one a merged technical design hands on; ${key} is not one.`);
  };

  if (cmd === 'show') {
    const comments = await client.comments(key);
    const children = await client.subIssues(key, 1);
    const parent = item.parent ? (await client.openIssues()).find((i) => i.id === item.parent) : undefined;
    return {
      key: item.key, title: item.title, url: item.html_url, stage: item.stage, priority: item.priority,
      labels: labelNames(item), parent: parent?.key ?? item.parent, blockers: await client.blockers(item),
      description: item.body,
      attachments: await client.attachments(key),
      links: (await client.links?.(key)) ?? [],
      children: children.map((k) => ({ key: k, title: client.seen?.(k)?.title ?? null, stage: client.seen?.(k)?.stage ?? null })),
      comments: comments.map((c) => ({ at: c.created_at, text: c.body })),
      then: `Images in the description and attachments: agent.ts images ${key}`,
    };
  }

  if (cmd === 'images') {
    const to = opt(args, 'dir') ?? join(dir, 'swarm-images', key);
    mkdir(to);
    const files: { from: string; source: string; path?: string; error?: string }[] = [];
    const done = new Set<string>();
    const save = async (url: string, name: string, source: string) => {
      if (done.has(url)) return;
      done.add(url);
      try {
        const { type, bytes } = await client.download(url);
        const ext = extname(name) || EXT[type.split(';')[0]!] || '';
        const path = join(to, `${String(files.length + 1).padStart(2, '0')}-${basename(name, extname(name)).replace(/[^\w.-]+/g, '-')}${ext}`);
        writeFile(path, bytes);
        files.push({ from: url, source, path });
      } catch (e) {
        files.push({ from: url, source, error: (e as Error).message });
      }
    };
    // An image's alt text is its file name when it has one (`![board.png](…)`), as an upload's is.
    const nameOf = (alt: string, url: string) => (extname(alt) ? alt : basename(new URL(url, 'https://x/').pathname) || 'image');
    for (const [, alt, url] of item.body.matchAll(IMAGE)) await save(url!, nameOf(alt!, url!), 'description');
    // The owner's feedback (a failed QA, say) often carries a screenshot.
    for (const c of await client.comments(key)) {
      for (const [, alt, url] of (c.body ?? '').matchAll(IMAGE)) await save(url!, nameOf(alt!, url!), `comment ${c.created_at}`);
    }
    // An attachment with no address fails in download, and its entry says so.
    for (const a of await client.attachments(key)) await save((await client.attachmentUrl(key, a.id)) as string, a.name ?? a.id, 'attachment');
    return { key, dir: to, files, then: 'Read each path to see it.' };
  }

  if (cmd === 'describe') {
    holding();
    const [file] = rest;
    if (!file) throw new BreakdownUsage('Usage: agent.ts describe <key> <file.md>');
    const body = readFile(file, 'utf8');
    const title = opt(args, 'title');
    if (title) checkTitle(title, args);
    // The description it replaces stays readable in a comment.
    if (item.body.trim()) await client.comment(key, `The description before ${me} rewrote it:\n\n${item.body}\n\n<!-- agent: ${me} -->`);
    await client.editIssue(key, { body, ...(title ? { title } : {}) });
    // An old title that reads poorly is the agent's to rewrite, with --title.
    const old = title ? [] : titleWarnings(item.title);
    if (!old.length) return { key, described: true };
    return { key, described: true, titleWarnings: old, then: `Its title "${item.title}" reads poorly: run describe again with --title (PROTOCOL.md, "Writing a work item").` };
  }

  if (cmd === 'create') {
    holding();
    const [file] = rest;
    if (!file) throw new BreakdownUsage(`Usage: agent.ts ${BREAKDOWN_USAGE.split(' | ').find((u) => u.startsWith('create'))}`);
    const asPart = args.includes('--sub') ? { parent: key } : {};
    if (asPart.parent) splittable();
    // What a ui-review of merged work found beyond the item's checks: straight to Todo in the sprint, approved by the protocol.
    const followUp = args.includes('--qa-feedback');
    if (followUp && (asPart.parent || item.stage !== 'qa')) throw new BreakdownUsage(`--qa-feedback files what a ui-review found on merged work in Review, as a work item of its own: ${key} is in ${item.stage}${asPart.parent ? ', and it takes no --sub' : ''}.`);
    const { title, body } = titled(readFile(file, 'utf8'), opt(args, 'title'));
    checkTitle(title, args);
    // Work found on an approved item (not a slice, not a part). With --ready the item waits on it, so it shares
    // the item's approval; a --qa-feedback follow-up is approved by the protocol; otherwise it waits for the
    // owner in Backlog, and must hold up no project meanwhile.
    const found = !asPart.parent && !requestKind(item);
    const ready = args.includes('--ready');
    if (ready && !(found && isReady(item))) throw new BreakdownUsage(`--ready files work ${key} waits on, so ${key} must be approved (Todo or In Progress) and not waiting for a breakdown, and the work not a part.`);
    const loose = found && !ready && !followUp;
    // The fix of a check the owner's pass failed (validation.ts): the owner's note on the checklist is the approval,
    // and it goes in the project, which waits for it, though the request itself is outside.
    const validated = requestKind(item) === 'validation' ? await requestedProject(client, item) : null;
    const sliced = sliceLabels(item, keys(opt(args, 'labels')));
    const labels = followUp ? [...sliced.filter((l) => l !== FOCUS && !uiVerdictLabels(item).includes(l)), QA_FEEDBACK] : sliced;
    // A part made again (a retry, or remade to add a label or a blocker) is the one already there, given what it lacks.
    // A second one would stay in Backlog when submit --split lists the first, built by nobody, and hold the item's
    // project back for good (COU-1436 to COU-1438 did for 17 days).
    const again = asPart.parent ? (await openParts()).find((p) => p.title === title && p.stage === 'backlog') : undefined;
    if (again) {
      if ((again.body ?? '').trim() !== body.trim()) await client.editIssue(again.key, { body });
      const has = new Set(labelNames(again));
      for (const l of labels.filter((x) => !has.has(x))) await client.addLabel(again.key, l);
      const blockedBy = keys(opt(args, 'blocked-by'));
      const had = new Set(blockedBy.length ? await client.blockers(again) : []);
      const missing = blockedBy.filter((k) => !had.has(k));
      if (missing.length) await client.relate(again.key, 'blocked_by', missing);
      return { from: key, ...asPart, created: again.key, reused: true, title, labels, blockedBy, url: again.html_url ?? null };
    }
    // A sibling of the item, not its child (but with --sub): what it needs from the item, it is given here.
    const made = await client.createIssue(title, body, labels, {
      ...asPart,
      priority: (opt(args, 'priority') as Priority | undefined) ?? item.priority ?? null,
      project: loose ? null : validated?.id ?? item.project ?? null,
      ...(followUp || validated ? { sprint: true, stage: 'unstarted' as const } : { cycle: !loose && item.sprint ? item.cycle ?? null : null }),
    });
    if (made && ready) await client.setStage(made.key, 'unstarted');
    const blockedBy = keys(opt(args, 'blocked-by'));
    if (made && blockedBy.length) await client.relate(made.key, 'blocked_by', blockedBy);
    if (made && followUp) await client.relate(made.key, 'relates_to', [key]);
    return { from: key, ...asPart, created: made?.key ?? null, title, labels, blockedBy, ...(ready ? { ready, then: `Set it as ${key}'s blocker: agent.ts blocked-by ${key} ${made?.key}` } : {}), url: made?.html_url ?? null };
  }

  if (cmd === 'blocked-by') {
    holding();
    const blockedBy = keys(rest[0]);
    if (!blockedBy.length) throw new BreakdownUsage('Usage: agent.ts blocked-by <key> <key,key>');
    await client.relate(key, 'blocked_by', blockedBy);
    return { key, blockedBy };
  }

  if (cmd === 'labels') {
    holding();
    const changes = rest.map((r) => ({ add: r.startsWith('+'), name: r.slice(1) }));
    if (!changes.length || rest.some((r) => !/^[+-]./.test(r))) throw new BreakdownUsage('Usage: agent.ts labels <key> +<name> -<name>…');
    const theirs = changes.filter((c) => c.name.startsWith(NS));
    if (theirs.length) throw new BreakdownUsage(`${theirs.map((c) => c.name).join(', ')}: ${NS} labels change only through their own commands (PROTOCOL.md, "The labels").`);
    // Removals first: a group that takes one label (`area`, `platform`, `repo`) takes `-area/app +area/api` as a swap.
    for (const c of changes.filter((x) => !x.add)) await client.removeLabel(key, c.name);
    for (const c of changes.filter((x) => x.add)) await client.addLabel(key, c.name);
    return { key, added: changes.filter((c) => c.add).map((c) => c.name), removed: changes.filter((c) => !c.add).map((c) => c.name) };
  }

  if (cmd === 'attach') {
    holding();
    if (!rest.length) throw new BreakdownUsage('Usage: agent.ts attach <key> <file>…');
    const attached = [];
    for (const file of rest) {
      const type = TYPES[extname(file).toLowerCase()];
      if (!type) throw new BreakdownUsage(`${file}: attach takes ${Object.keys(TYPES).join(', ')}.`);
      attached.push(await client.attach(key, { name: basename(file), type, bytes: readFile(file) }));
    }
    return { key, attached: attached.filter((a) => a != null).map((a) => a.name) };
  }

  if (cmd === 'file-design') {
    // PROTOCOL.md, "A merged technical design": each entry as written, in order, then submit --filed.
    holding();
    breakdownOnly();
    const path = opt(args, 'design');
    const md = readDesign(path, readFile, { needs: 'file-design', from: 'the tech-design.md the item names, in your design checkout on its default branch' });
    const report = reportDesign(path!, md); // readDesign threw without one
    if (!report.ok) {
      throw new BreakdownUsage(`${report.text}\n\nFile nothing. Send the design back to the architect: agent.ts return-design ${key} "<the entries, and what each lacks>".`);
    }
    const design = parseDesign(md);
    // A tick that stopped half way filed some already: those are found by title where they go, not filed again.
    const open = (await client.openIssues()).filter((i) => i.key !== item.key);
    const keyOf = new Map<number | null, string | null>();
    const entries: { number: number | null; key: string | null; title: string; reused: boolean }[] = [];
    const noCycle: string[] = [];   // made in Todo while the team has no current cycle
    const unheld: string[] = [];    // left in Backlog: runs after the project merges, and nothing holds it until then
    const waiting: string[] = [];   // filed before, and still in Backlog
    for (const entry of design.entries) {
      const w = entryWorkItem(design, entry, { path: path!, repo: config.designRepo });
      const blockedBy = [...w.waitsOn.entries.map((n) => keyOf.get(n)), ...w.waitsOn.keys].filter((k): k is string => Boolean(k));
      // An entry that runs after the project merges goes outside it; its Waits on holds it until then.
      const project = w.afterProject ? null : item.project ?? null;
      const before = open.find((i) => i.title === w.title && (i.project ?? null) === project);
      let made: string | null;
      if (before) {
        made = before.key;
        // Its state is left as found: the owner may have put it there.
        if (before.stage === 'backlog') waiting.push(made);
        const have = new Set(await client.blockers(before));
        const missing = blockedBy.filter((k) => !have.has(k));
        if (missing.length) await client.relate(made, 'blocked_by', missing);
      } else {
        // The entry's swarm/needs/<thing> labels are the architect's to give; the rest go through sliceLabels.
        const labels = [...sliceLabels(item, w.labels), ...w.labels.filter((l) => l.startsWith(NEEDS_PREFIX))];
        // The owner's merge of the design is the approval (PROTOCOL.md, "Where the work is"): Todo, in the current
        // cycle. Not an entry that runs after the project merges and waits on no entry: nothing would hold it until then.
        const approved = !(w.afterProject && !w.waitsOn.entries.length);
        // One that waits on something is made in Backlog and moved once its blockers are set, so no tick takes it between.
        const created = await client.createIssue(w.title, w.body, [...new Set(labels)], {
          priority: item.priority ?? null,
          project,
          ...(approved ? { sprint: true, ...(blockedBy.length ? {} : { stage: 'unstarted' as const }) } : {}),
        });
        made = created?.key ?? null;
        if (made && blockedBy.length) await client.relate(made, 'blocked_by', blockedBy);
        if (made && approved && blockedBy.length) await client.setStage(made, 'unstarted');
        if (made && !approved) unheld.push(made);
        else if (made && !created?.sprint) noCycle.push(made);
      }
      keyOf.set(entry.number, made);
      entries.push({ number: entry.number, key: made, title: w.title, reused: Boolean(before) });
    }
    const named = designPaths(path!)?.design ?? path;
    const summary = `Filed the proposed issue sequence of \`${named}\`: ${entries.map((e) => `${e.number} ${e.key}`).join(', ')}.`;
    const filed = entries.map((e) => e.key).filter(Boolean);
    const submitted: CommandOutput = await breakdownCommand('submit', [key, summary, `--filed=${filed.join(',')}`], { client, me, readFile, writeFile, mkdir, dir });
    const notes = [
      ...(noCycle.length ? [`The team has no current cycle: ${noCycle.join(', ')} ${noCycle.length > 1 ? 'are' : 'is'} in Todo with no cycle.`] : []),
      ...(unheld.length ? [`${unheld.join(', ')}: runs after the project merges and waits on no entry, so nothing would hold it until then. Left in Backlog, in no cycle, for the owner.`] : []),
      ...(waiting.length ? [`${waiting.join(', ')}: filed before and still in Backlog. Left there; no tick takes it until the owner moves it to Todo.`] : []),
    ];
    return { ...submitted, entries, ...(notes.length ? { notes } : {}), ...(report.warnings.length ? { titleWarnings: report.warnings } : {}) };
  }

  if (cmd === 'return-design') {
    // A merged design a pm tick can't file as written goes back to the architect, not to a person.
    holding();
    breakdownOnly();
    const text = rest.join(' ').trim();
    if (!text) throw new BreakdownUsage(`Usage: agent.ts ${BREAKDOWN_USAGE.split(' | ').find((u) => u.startsWith('return-design'))}`);
    const designKey = opt(args, 'design-item') ?? /Technical design:\s*([A-Z][A-Z0-9]*-\d+)/.exec(item.body ?? '')?.[1];
    if (!designKey) throw new BreakdownUsage(`${key}'s description names no "Technical design: <key>": pass --design-item=<key>.`);
    const design = await client.issue(designKey);
    if (!design) throw new BreakdownUsage(`${designKey}: no such work item.`);
    if (requestKind(design) !== 'tech-design') throw new BreakdownUsage(`${designKey} is not a technical design (no ${TECH_DESIGN}): pass the one ${key} was filed from.`);
    await client.comment(designKey, `A pm tick could not file this design's entries as written (${key}):\n\n${text}\n\nPush the fix in a pull request that edits the design. When it merges, ${key} goes back to Todo for a pm tick.\n\n<!-- agent: ${me} -->`);
    // Todo is where an architect tick takes it from (ARCHITECT.md, "When the work item comes back").
    await client.setStage(designKey, 'unstarted');
    await client.comment(key, `Sent back to the architect on ${designKey}:\n\n${text}\n\nThis item waits in In Progress, where no pm tick takes it; the merge of the fixed design moves it back to Todo.\n\n<!-- agent: ${me} -->`);
    const stage = await client.setStage(key, 'started');
    await client.removeLabel(key, AGENT_PREFIX + me);
    return { key, returnedTo: designKey, stage, released: [key] };
  }

  if (cmd === 'submit') {
    holding();
    const text = rest.join(' ').trim();
    if (!text) throw new BreakdownUsage('Usage: agent.ts submit <key> "<what you did, what the owner should look at, and any design PR>" [--replaced-by=<slice keys> | --filed=<work item keys> | --split=<sub-issue keys>]');
    const given = opt(args, 'split');
    if (given != null) {
      splittable();
      const split = keys(given);
      const parts = await Promise.all(split.map((k) => client.issue(k)));
      const others = split.filter((k, i) => parts[i]?.parent !== item.id);
      if (others.length || !split.length) throw new BreakdownUsage(`${split.length ? `${others.join(', ')}: not a sub-issue of ${key}` : '--split needs the keys of its sub-issues'} (agent.ts create ${key} <file.md> --sub makes one).`);
      // Every part in Backlog is listed or dropped: one left there is offered to no tick, and the item and its
      // project never finish (PROTOCOL.md, "Splitting a work item").
      const drop = keys(opt(args, 'drop'));
      const waiting = (await openParts()).filter((p) => p.stage === 'backlog');
      const strays = drop.filter((k) => split.includes(k) || !waiting.some((p) => p.key === k));
      if (strays.length) throw new BreakdownUsage(`--drop=${strays.join(',')}: --drop takes only parts of ${key} still in Backlog that --split does not list.`);
      const left = waiting.filter((p) => !split.includes(p.key) && !drop.includes(p.key));
      if (left.length) {
        throw new BreakdownUsage(`${left.map((p) => `${p.key} ("${p.title}")`).join(', ')}: ${left.length > 1 ? 'parts' : 'a part'} of ${key} in Backlog that --split leaves out. Nothing takes a part from Backlog, so it would hold ${key} and its project back for good. List it in --split, or, if it was made by mistake (a part made twice), add --drop=${left.map((p) => p.key).join(',')} to cancel it.`);
      }
      for (const k of drop) {
        await client.comment(k, `Made by mistake while ${key} was split; its parts are ${split.join(', ')}.\n\n<!-- agent: ${me} -->`);
        await client.setStage(k, 'cancelled');
      }
      await client.comment(key, `${text}\n\nSplit into ${split.join(', ')}.${drop.length ? ` Dropped ${drop.join(', ')}, made by mistake.` : ''}\n\n<!-- agent: ${me} -->`);
      // All of them at once, after the last is made: until then one in Backlog keeps the item from counting as finished.
      for (const p of parts as WorkItem[]) if (p.stage === 'backlog') await client.setStage(p.key, 'unstarted'); // each a sub-issue, checked above
      await client.removeLabel(key, AGENT_PREFIX + me);
      return { key, submitted: true, split, ...(drop.length ? { dropped: drop } : {}), released: [key], then: `Claim the part you build now, e.g. agent.ts claim ${split[0]}; its PR says "Closes <its key> (part of ${key})".` };
    }
    const request = async () => {
      for (const label of [TASK_BREAKDOWN, DESIGN]) if (labelNames(item).includes(label)) await client.removeLabel(key, label);
    };
    const filed = keys(opt(args, 'filed'));
    if (!filed.length && requestKind(item) === 'validation') throw new BreakdownUsage(`${key} asks for a project's acceptance checklist: finish it with agent.ts done ${key} --as=validation --body=<checklist.md>, or, when the project has work to finish first, with submit --filed=<that work's keys>.`);
    const slices = filed.length ? filed : keys(opt(args, 'replaced-by'));
    if (!slices.length && requestKind(item) === 'tech-design') {
      checkDesignFile(opt(args, 'design'), readFile);
      await client.comment(key, `${text}\n\n<!-- agent: ${me} -->`);
      // It keeps its label: Review is what stops another architect tick taking it, until Linear closes it with the design's PR.
      const stage = item.state === 'closed' ? item.stage : await client.setStage(key, 'qa');
      await client.removeLabel(key, AGENT_PREFIX + me);
      return { key, submitted: true, stage, released: [key] };
    }
    if (!slices.length) {
      await client.comment(key, `${text}\n\n<!-- agent: ${me} -->`);
      await request();
      await client.removeLabel(key, AGENT_PREFIX + me);
      return { key, submitted: true, released: [key] };
    }
    // The item was split into slices and none of them is the item rewritten, or it only asked for them: it closes. A closed item blocks
    // nothing, so first whatever waited on it waits on the slices that finish its work: those no other slice waits on.
    const found = await Promise.all(slices.map((k) => client.issue(k)));
    const missing = slices.filter((k, i) => !found[i]);
    if (missing.length) throw new BreakdownUsage(`${missing.join(', ')}: no such work item.`);
    const waitingOn = await waiters(client);
    const last: string[] = [];
    for (const slice of found as WorkItem[]) if (!(await waitingOn(slice)).some((k) => (slices as AnyRef[]).includes(k))) last.push(slice.key); // none missing, checked above
    if (!last.length) throw new BreakdownUsage(`${slices.join(', ')} wait on each other in a circle: none of them finishes ${key}.`);
    const waiting = (await waitingOn(item)).filter((k) => !(slices as AnyRef[]).includes(k));
    for (const k of waiting) await client.relate(k, 'blocked_by', last);
    const moved = waiting.length ? ` ${waiting.join(', ')} now wait${waiting.length === 1 ? 's' : ''} on ${last.join(', ')}.` : '';
    await client.comment(key, `${text}\n\n${filed.length ? `Filed: ${slices.join(', ')}.` : `Closed: ${slices.join(', ')} replace it.`}${moved}\n\n<!-- agent: ${me} -->`);
    if (filed.length) {
      // It keeps its label, so it is Done before the lock comes off: no other tick files them again.
      await client.setStage(key, 'completed');
      await client.removeLabel(key, AGENT_PREFIX + me);
      return { key, submitted: true, closed: true, filed, waiting, waitOn: last, released: [key] };
    }
    await request();
    await client.removeLabel(key, AGENT_PREFIX + me);
    await client.setStage(key, 'cancelled');
    return { key, submitted: true, closed: true, replacedBy: slices, waiting, waitOn: last, released: [key] };
  }
  throw new BreakdownUsage(`Unknown command ${cmd}.`);
}
