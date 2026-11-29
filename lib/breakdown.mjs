// The commands a pm tick works a work item with (PROTOCOL.md,
// "PM ticks"), the two any tick reads one with (`show` and `images`), and how any tick
// splits one it is building (`create --sub` and `submit --split`: "Splitting a work item"). Each gets
// the work item's tracker (workitems.mjs) and returns what agent.mjs prints.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { reportDesign } from './design.mjs';
import { titleWarnings } from './titles.mjs';
import { AGENT_PREFIX, DESIGN, FOCUS, TASK_BREAKDOWN, NEEDS_PREFIX, NS, blockGraph, isReady, labelNames, providers, requestKind } from './rules.mjs';

export const BREAKDOWN_COMMANDS = ['show', 'images', 'describe', 'create', 'blocked-by', 'labels', 'attach', 'submit'];

export const BREAKDOWN_USAGE = [
  'show <key>',
  'images <key> [--dir=<path>]',
  'describe <key> <file.md> [--title=<title>] [--keep-title]',
  'create <key> <file.md> [--title=<title>] [--keep-title] [--labels=a,-b] [--blocked-by=<keys>] [--priority=<p>] [--sub]',
  'blocked-by <key> <keys>',
  'labels <key> +<name> -<name>…',
  'attach <key> <file>…',
  'submit <key> "<summary>" [--replaced-by=<slice keys> | --filed=<work item keys> | --split=<sub-issue keys> | --design=<tech-design.md>]',
].join(' | ');

/** A command line a pm tick's command can't run: commands.mjs turns it into a UsageError. */
export class BreakdownUsage extends Error {}

const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.html': 'text/html', '.md': 'text/markdown', '.txt': 'text/plain',
};
const EXT = Object.fromEntries(Object.entries(TYPES).map(([e, t]) => [t, e]));
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

const opt = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const positional = (args) => args.filter((a) => !a.startsWith('--'));
const keys = (text) => (text ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * The title and body of a Markdown file: `--title`, else its first line when
 * that is a `# ` heading (which then leaves the body).
 */
export function titled(md, title) {
  const [first, ...rest] = md.split('\n');
  const h = /^#\s+(.+)$/.exec(first ?? '');
  if (title) return { title, body: md };
  if (!h) throw new BreakdownUsage('create needs --title, or a file whose first line is "# <title>".');
  return { title: h[1].trim(), body: rest.join('\n').replace(/^\n+/, '') };
}

/**
 * Stops a command before it writes a title with quirks PROTOCOL.md, "Writing a
 * work item", names, unless `--keep-title` says the agent read them and keeps
 * it as it is.
 */
function checkTitle(title, args) {
  const found = titleWarnings(title);
  if (!found.length || args.includes('--keep-title')) return found;
  throw new BreakdownUsage([
    `The title "${title}" reads poorly (PROTOCOL.md, "Writing a work item"):`,
    ...found.map((f) => `- ${f.quirk}: ${f.why}`),
    'Rewrite it, or pass --keep-title to keep it as it is.',
  ].join('\n'));
}

/**
 * Stops an architect's submit until a pm tick could file the design's
 * proposed issue sequence as written (design.mjs): once the owner merges it,
 * a missing part costs a round trip through the owner.
 */
function checkDesignFile(path, readFile) {
  if (!path) throw new BreakdownUsage('submit on a technical design takes --design=<path to tech-design.md>, the file its pull request adds, so it can be checked before it is handed on.');
  let md;
  try {
    md = readFile(path, 'utf8');
  } catch {
    md = undefined;
  }
  if (typeof md !== 'string') throw new BreakdownUsage(`${path}: can't read it. Pass the tech-design.md in your couchy-design checkout, on the pull request's branch.`);
  const report = reportDesign(path, md);
  if (!report.ok) throw new BreakdownUsage(`${report.text}\n\nFix each one, push the fix to the same pull request, then submit again.`);
}

const group = (label) => (label.includes('/') ? label.slice(0, label.lastIndexOf('/') + 1) : null);

/**
 * The labels of a slice of `item`: the item's own that
 * say what the work is and how much it matters (its product labels,
 * `swarm/focus`, `swarm/needs/<thing>`), then `given`. A given label takes the
 * place of the item's label in the same group (`area/api` for `area/app`);
 * `-<name>` leaves one of the item's off, and one the tracker has retired
 * stays behind. The other swarm/ labels are about the item itself, and none
 * is the agent's to add.
 */
export function sliceLabels(item, given = []) {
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
async function waiters(client) {
  const named = blockGraph(await client.openIssues());
  return async (item) => [...new Set([...await client.blocking(item), ...(named.get(item.number) ?? [])])];
}

/**
 * Run one of BREAKDOWN_COMMANDS. ctx: { client (the work item's tracker), me,
 * readFile, writeFile, mkdir, dir (where images go) }.
 */
export async function breakdownCommand(cmd, args, { client, me, readFile = readFileSync, writeFile = writeFileSync, mkdir = (d) => mkdirSync(d, { recursive: true }), dir = tmpdir() }) {
  const [key, ...rest] = positional(args);
  if (!key) throw new BreakdownUsage(`Usage: agent.mjs ${BREAKDOWN_USAGE.split(' | ').find((u) => u.startsWith(cmd))}`);
  const item = await client.issue(key);
  if (!item) throw new BreakdownUsage(`${key}: no such work item.`);
  const holding = () => {
    if (!providers(item).includes(me)) throw new BreakdownUsage(`${cmd} changes ${key}: claim it first (agent.mjs claim ${key}).`);
  };
  // Its sub-issues go to Todo on the owner's approval of the item itself, so it must have that.
  const splittable = () => {
    if (requestKind(item)) throw new BreakdownUsage(`${key} is waiting for ${requestKind(item)}: its slices are work items of their own, never sub-issues.`);
    if (!isReady(item)) throw new BreakdownUsage(`${key} is in ${item.stage}: only an item in Todo or In Progress is split into sub-issues.`);
  };

  if (cmd === 'show') {
    const comments = await client.comments(key);
    const children = await client.subIssues(key, 1);
    const parent = item.parent && (await client.openIssues()).find((i) => i.id === item.parent);
    return {
      key: item.key, title: item.title, url: item.html_url, stage: item.stage, priority: item.priority,
      labels: labelNames(item), parent: parent?.key ?? item.parent, blockers: await client.blockers(item),
      description: item.body,
      attachments: await client.attachments(key),
      links: (await client.links?.(key)) ?? [],
      children: children.map((k) => ({ key: k, title: client.seen?.(k)?.title ?? null, stage: client.seen?.(k)?.stage ?? null })),
      comments: comments.map((c) => ({ at: c.created_at, text: c.body })),
      then: `Images in the description and attachments: agent.mjs images ${key}`,
    };
  }

  if (cmd === 'images') {
    const to = opt(args, 'dir') ?? join(dir, 'swarm-images', key);
    mkdir(to);
    const files = [];
    const done = new Set();
    const save = async (url, name, source) => {
      if (done.has(url)) return;
      done.add(url);
      try {
        const { type, bytes } = await client.download(url);
        const ext = extname(name) || EXT[type.split(';')[0]] || '';
        const path = join(to, `${String(files.length + 1).padStart(2, '0')}-${basename(name, extname(name)).replace(/[^\w.-]+/g, '-')}${ext}`);
        writeFile(path, bytes);
        files.push({ from: url, source, path });
      } catch (e) {
        files.push({ from: url, source, error: e.message });
      }
    };
    // An image's alt text is its file name when it has one (`![board.png](…)`), as an upload's is.
    const nameOf = (alt, url) => (extname(alt) ? alt : basename(new URL(url, 'https://x/').pathname) || 'image');
    for (const [, alt, url] of item.body.matchAll(IMAGE)) await save(url, nameOf(alt, url), 'description');
    // The owner's feedback (a failed QA, say) often carries a screenshot.
    for (const c of await client.comments(key)) {
      for (const [, alt, url] of (c.body ?? '').matchAll(IMAGE)) await save(url, nameOf(alt, url), `comment ${c.created_at}`);
    }
    for (const a of await client.attachments(key)) await save(await client.attachmentUrl(key, a.id), a.name ?? a.id, 'attachment');
    return { key, dir: to, files, then: 'Read each path to see it.' };
  }

  if (cmd === 'describe') {
    holding();
    const [file] = rest;
    if (!file) throw new BreakdownUsage('Usage: agent.mjs describe <key> <file.md>');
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
    if (!file) throw new BreakdownUsage(`Usage: agent.mjs ${BREAKDOWN_USAGE.split(' | ').find((u) => u.startsWith('create'))}`);
    const asPart = args.includes('--sub') ? { parent: key } : {};
    if (asPart.parent) splittable();
    const { title, body } = titled(readFile(file, 'utf8'), opt(args, 'title'));
    checkTitle(title, args);
    const labels = sliceLabels(item, keys(opt(args, 'labels')));
    // A sibling of the item, not its child (but with --sub): what it needs from the item, it is given here.
    const made = await client.createIssue(title, body, labels, {
      ...asPart,
      priority: opt(args, 'priority') ?? item.priority ?? null,
      project: item.project ?? null,
      cycle: item.sprint ? item.cycle ?? null : null,
    });
    const blockedBy = keys(opt(args, 'blocked-by'));
    if (made && blockedBy.length) await client.relate(made.key, 'blocked_by', blockedBy);
    return { from: key, ...asPart, created: made?.key ?? null, title, labels, blockedBy, url: made?.html_url ?? null };
  }

  if (cmd === 'blocked-by') {
    holding();
    const blockedBy = keys(rest[0]);
    if (!blockedBy.length) throw new BreakdownUsage('Usage: agent.mjs blocked-by <key> <key,key>');
    await client.relate(key, 'blocked_by', blockedBy);
    return { key, blockedBy };
  }

  if (cmd === 'labels') {
    holding();
    const changes = rest.map((r) => ({ add: r.startsWith('+'), name: r.slice(1) }));
    if (!changes.length || rest.some((r) => !/^[+-]./.test(r))) throw new BreakdownUsage('Usage: agent.mjs labels <key> +<name> -<name>…');
    const theirs = changes.filter((c) => c.name.startsWith(NS));
    if (theirs.length) throw new BreakdownUsage(`${theirs.map((c) => c.name).join(', ')}: ${NS} labels change only through their own commands (PROTOCOL.md, "The labels").`);
    // Removals first: a group that takes one label (`area`, `platform`, `repo`) takes `-area/app +area/api` as a swap.
    for (const c of changes.filter((x) => !x.add)) await client.removeLabel(key, c.name);
    for (const c of changes.filter((x) => x.add)) await client.addLabel(key, c.name);
    return { key, added: changes.filter((c) => c.add).map((c) => c.name), removed: changes.filter((c) => !c.add).map((c) => c.name) };
  }

  if (cmd === 'attach') {
    holding();
    if (!rest.length) throw new BreakdownUsage('Usage: agent.mjs attach <key> <file>…');
    const attached = [];
    for (const file of rest) {
      const type = TYPES[extname(file).toLowerCase()];
      if (!type) throw new BreakdownUsage(`${file}: attach takes ${Object.keys(TYPES).join(', ')}.`);
      attached.push(await client.attach(key, { name: basename(file), type, bytes: readFile(file) }));
    }
    return { key, attached: attached.filter(Boolean).map((a) => a.name) };
  }

  if (cmd === 'submit') {
    holding();
    const text = rest.join(' ').trim();
    if (!text) throw new BreakdownUsage('Usage: agent.mjs submit <key> "<what you did, what the owner should look at, and any design PR>" [--replaced-by=<slice keys> | --filed=<work item keys> | --split=<sub-issue keys>]');
    const given = opt(args, 'split');
    if (given != null) {
      splittable();
      const split = keys(given);
      const parts = await Promise.all(split.map((k) => client.issue(k)));
      const others = split.filter((k, i) => parts[i]?.parent !== item.id);
      if (others.length || !split.length) throw new BreakdownUsage(`${split.length ? `${others.join(', ')}: not a sub-issue of ${key}` : '--split needs the keys of its sub-issues'} (agent.mjs create ${key} <file.md> --sub makes one).`);
      await client.comment(key, `${text}\n\nSplit into ${split.join(', ')}.\n\n<!-- agent: ${me} -->`);
      // All of them at once, after the last is made: until then one in Backlog keeps the item from counting as finished.
      for (const p of parts) if (p.stage === 'backlog') await client.setStage(p.key, 'unstarted');
      await client.removeLabel(key, AGENT_PREFIX + me);
      return { key, submitted: true, split, released: [key], then: `Claim the part you build now, e.g. agent.mjs claim ${split[0]}; its PR says "Closes <its key> (part of ${key})".` };
    }
    const request = async () => {
      for (const label of [TASK_BREAKDOWN, DESIGN]) if (labelNames(item).includes(label)) await client.removeLabel(key, label);
    };
    const filed = keys(opt(args, 'filed'));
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
    const last = [];
    for (const slice of found) if (!(await waitingOn(slice)).some((k) => slices.includes(k))) last.push(slice.key);
    if (!last.length) throw new BreakdownUsage(`${slices.join(', ')} wait on each other in a circle: none of them finishes ${key}.`);
    const waiting = (await waitingOn(item)).filter((k) => !slices.includes(k));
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
