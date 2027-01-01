// What a pm tick needs from a technical design to file its proposed issue
// sequence as written (ARCHITECT.md, "Proposed issue sequence"; PROTOCOL.md,
// "A merged technical design"), checked by a program, so a design that lacks
// a part stops before it is handed on rather than after the owner merges it.
// `agent.ts submit` refuses an architect's design while this finds a
// problem, and `design.ts check` prints the same for anyone.
//
// Each check is one rule in DESIGN_RULES. To add one, add an object with its
// name and a check.

import { titleWarnings } from './titles.ts';

/** The `####` headings every entry has, in the order the form gives them. */
export const ENTRY_HEADINGS = ['Scope', 'Not in this item', 'Acceptance', 'Design', 'Verify'];
/** The lines under every entry's title. */
export const ENTRY_LINES = ['Labels', 'Waits on', 'Contracts'];
/**
 * The lines an entry may have. `Runs: after the project merges` files it outside
 * the project, so a check on the deployed app doesn't hold the project's pull request.
 */
export const OPTIONAL_LINES = ['Runs'];
export const AFTER_PROJECT = 'after the project merges';
/** The product's label group that says work is for one platform alone (`platform/ios`, `platform/web`). */
export const PLATFORM_PREFIX = 'platform/';
/** The plan card's rows. */
export const PLAN_ROWS = ['Packages', 'Pull requests expected', 'Shared pieces built first', 'Widest fan-out', 'New rules or checks', 'Changes to the API', 'What the spec costs most'];
/** A part of the design cut at a heading: its name (null for what comes before the first), and where it is. */
interface Part { name: string | null; at: number; bodyAt: number; text: string }

/** One entry of the proposed issue sequence, as the rules and a pm tick read it. */
export interface Entry {
  where: string;                          // its heading, for a problem to name
  at: number;                             // where it starts in the design
  number: number | null;                  // "### <n>. <title>"'s n
  title: string;
  text: string;
  lines: Record<string, string | null>;   // each `Name:` line before its first ####: '' when empty, null when missing
  goal: string;
  sections: { name: string; text: string }[];
}

/** The parts of a technical design the rules read (parseDesign). */
export interface Design {
  status: string | null;
  top: Part[];
  entries: Entry[];
  length: number;
  plan: Part | null;
  rows: { name: string; value: string }[];
  contracts: string[];
  contractBlocks: { name: string; text: string }[];
}

/** Where a design shows a problem, and what is wrong there. */
export interface Problem { where: string; at: number; why: string }

/** One thing that stops a pm tick filing a design as written. */
export interface DesignRule {
  /** What the problem is called, so a comment can cite it. */
  name: string;
  /** Each place the design shows the problem, and what is wrong there. */
  check(design: Design): Problem[];
}

/** Words that leave the cut to whoever files or builds an entry. */
const OPEN_SPLIT = [/may be (?:filed|split|cut) (?:as|in|into) two/i, /may split in two/i, /if (?:this|it) is (?:more|bigger|longer) than a day/i];

/**
 * `text` cut at its headings of one level, skipping lines inside code fences:
 * the part before the first heading (name null), then one part per heading,
 * each with where its heading starts and where its body starts in the design.
 */
function split(text: string, base: number, level: number): Part[] {
  const marker = `${'#'.repeat(level)} `;
  const parts: (Omit<Part, 'text'> & { lines: string[] })[] = [{ name: null, at: base, bodyAt: base, lines: [] }];
  let fence = false;
  let at = base;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && line.startsWith(marker)) parts.push({ name: line.slice(marker.length).trim(), at, bodyAt: at + line.length + 1, lines: [] });
    else parts.at(-1)!.lines.push(line);
    at += line.length + 1;
  }
  return parts.map(({ lines, ...p }) => ({ ...p, text: lines.join('\n') }));
}

/** A `Name: value` line before an entry's first `####` heading: its value, '' when empty, null when there is none. */
const lineValue = (pre: string, name: string): string | null => new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(pre)?.[1]?.trim() ?? null;

/** The plan card's rows as { name, value }, a `\|` inside a cell left whole. */
function planRows(text: string): { name: string; value: string }[] {
  return text.split('\n').filter((l) => l.trim().startsWith('|')).flatMap((l) => {
    const cells = l.trim().split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    const name = (cells[0] ?? '').replace(/\*\*/g, '');
    return name && !/^-+$/.test(name) ? [{ name, value: cells[1] ?? '' }] : [];
  });
}

/** The parts of a technical design the rules read. */
export function parseDesign(md: string): Design {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md);
  const status = front ? /^status:\s*"?([^"\n]*?)"?\s*$/m.exec(front[1]!)?.[1] ?? null : null;
  const top = split(md, 0, 2).filter((s) => s.name !== null);
  const section = (name: string) => top.find((s) => s.name === name) ?? null;
  const contracts = section('Contracts');
  const sequence = section('Proposed issue sequence');
  const entries = sequence ? split(sequence.text, sequence.bodyAt, 3).filter((p): p is Part & { name: string } => p.name !== null).map((p): Entry => {
    const m = /^(\d+)\.\s+(.+)$/.exec(p.name);
    const [pre, ...subs] = split(p.text, p.bodyAt, 4) as [Part, ...Part[]]; // the part before its first #### is always there
    const goal = pre.text.split('\n').filter((l) => ![...ENTRY_LINES, ...OPTIONAL_LINES].some((n) => l.startsWith(`${n}:`))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return {
      where: p.name, at: p.at, number: m ? Number(m[1]) : null, title: m ? m[2]! : p.name, text: p.text,
      lines: Object.fromEntries([...ENTRY_LINES, ...OPTIONAL_LINES].map((n) => [n, lineValue(pre.text, n)])),
      goal, sections: subs.map((s) => ({ name: s.name ?? '', text: s.text })),
    };
  }) : [];
  const contractBlocks = contracts ? split(contracts.text, contracts.bodyAt, 3).filter((p): p is Part & { name: string } => p.name !== null).map((p) => ({ name: p.name, text: p.text.trim() })) : [];
  return {
    status, top, entries, length: md.length,
    plan: section('Plan card'),
    rows: planRows(section('Plan card')?.text ?? ''),
    contracts: contractBlocks.map((c) => c.name),
    contractBlocks,
  };
}

const forEntries = (check: (e: Entry, i: number, d: Design) => string[]) => (d: Design): Problem[] => d.entries.flatMap((e, i) => check(e, i, d).map((why) => ({ where: e.where, at: e.at, why })));
const FAN_OUT = /^Fan-out:/m;
/** A contract's name as a reader matches it: backticks, spacing, a closing full stop and case aside. */
const contractKey = (s: string) => s.replace(/`/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '').toLowerCase();

/**
 * The contracts an entry's "Contracts:" line names: those under Contracts, as
 * their headings have them, and the names that match none. Commas or
 * semicolons separate names, and a heading with a comma in it still matches.
 */
export function namedContracts(line: string | null | undefined, names: string[]): { found: string[]; unknown: string[] } {
  if (!line || /^none\.?$/i.test(line)) return { found: [], unknown: [] };
  const byKey = new Map(names.map((n) => [contractKey(n), n]));
  const pieces = line.replace(/\.$/, '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const found: string[] = [];
  const unknown: string[] = [];
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!;
    if (byKey.has(contractKey(piece))) { found.push(byKey.get(contractKey(piece))!); continue; }
    let joined = piece;
    const end = pieces.findIndex((p, j) => j > k && byKey.has(contractKey((joined = `${joined}, ${p}`))));
    if (end > k) { found.push(byKey.get(contractKey(joined))!); k = end; } else unknown.push(piece.replace(/`/g, ''));
  }
  return { found, unknown };
}

/** `features/<slug>/tech-design.md` and its spec, from wherever the design was read; null when the path isn't one. */
export function designPaths(path: string | null | undefined): { design: string; spec: string } | null {
  const m = /(?:^|\/)(features\/[^/]+)\/tech-design\.md$/.exec(path ?? '');
  return m ? { design: `${m[1]}/tech-design.md`, spec: `${m[1]}/spec.md` } : null;
}

/**
 * One entry as the work item a pm tick files (PROTOCOL.md, "A merged technical
 * design"): its title; its goal paragraph and a line naming the design and the
 * spec; its sections as `###` headings; under Design, every contract it names,
 * in full. With the labels its Labels line gives and what it waits on: earlier
 * entries by number, other work items by key.
 */
export function entryWorkItem(design: Design, entry: Entry, { path, repo = null }: { path: string; repo?: string | null }) {
  const at = designPaths(path);
  const where = at ? `\`${at.design}\`${repo ? ` in ${repo}` : ''}, entry ${entry.number}. Spec: \`${at.spec}\`.` : `\`${path}\`, entry ${entry.number}.`;
  const contracts = namedContracts(entry.lines.Contracts, design.contracts).found
    .map((n) => design.contractBlocks.find((c) => c.name === n)!) // found names only the headings under Contracts
    .map((c) => `#### ${c.name}\n\n${c.text}`);
  const sections = entry.sections.map((s) => [`### ${s.name}\n\n${s.text.trim()}`, ...(s.name === 'Design' ? contracts : [])].join('\n\n'));
  const tokens = (line: string | null | undefined) => (line ?? '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return {
    title: entry.title,
    body: [entry.goal, `Technical design: ${where}`, ...sections].join('\n\n'),
    labels: tokens(entry.lines.Labels).filter((l) => /^[a-z0-9-]+\/[a-z0-9./-]+$/i.test(l)),
    waitsOn: {
      entries: tokens(entry.lines['Waits on']).filter((s) => /^\d+$/.test(s)).map(Number),
      keys: tokens(entry.lines['Waits on']).filter((s) => /^[A-Z][A-Z0-9]*-\d+$/.test(s)),
    },
    afterProject: entry.lines.Runs === AFTER_PROJECT,
  };
}

export const DESIGN_RULES: DesignRule[] = [
  {
    name: 'Not ready',
    check: (d) => (d.status === 'Ready' ? [] : [{ where: 'frontmatter', at: 0, why: d.status ? `status is ${d.status}, not Ready` : 'no "status: Ready"' }]),
  },
  {
    name: 'Plan card row missing',
    check: (d) => {
      const { plan } = d;
      if (!plan) return [{ where: 'Plan card', at: 0, why: 'no "## Plan card"' }];
      const have = new Set(d.rows.map((r) => r.name));
      return PLAN_ROWS.filter((r) => !have.has(r)).map((r) => ({ where: 'Plan card', at: plan.at, why: `no "${r}" row` }));
    },
  },
  {
    name: 'Package count',
    check: (d) => {
      const n = Number(/^(\d+)/.exec(d.rows.find((r) => r.name === 'Packages')?.value ?? '')?.[1]);
      if (!d.entries.length || !n || n === d.entries.length) return [];
      // A Packages row means there is a plan card.
      return [{ where: 'Plan card', at: d.plan?.at ?? 0, why: `says ${n} packages; the issue sequence has ${d.entries.length} entries` }];
    },
  },
  {
    name: 'No entries',
    check: (d) => (d.entries.length ? [] : [{ where: 'Proposed issue sequence', at: d.length, why: 'no "## Proposed issue sequence" with "### 1. <title>" entries' }]),
  },
  {
    name: 'Entry number',
    check: forEntries((e, i, d) => {
      if (e.number === null) return ['starts "### <n>. <title>" with no number'];
      return e.number === i + 1 ? [] : [`is entry ${i + 1} of the sequence: number the entries 1 to ${d.entries.length} in order`];
    }),
  },
  {
    name: 'Entry line missing',
    check: forEntries((e) => ENTRY_LINES.flatMap((n) => {
      if (e.lines[n] === null) return [`no "${n}:" line`];
      return e.lines[n] === '' ? [`"${n}:" is empty`] : [];
    })),
  },
  {
    // A platform label says the work is for that platform alone, and the group takes one label: the tracker
    // would keep one of two, and the item would read as work for that platform only.
    name: 'Two platform labels',
    check: forEntries((e) => {
      const platforms = [...new Set((e.lines.Labels ?? '').split(/[,;]/).map((s) => s.trim()).filter((l) => l.startsWith(PLATFORM_PREFIX)))];
      return platforms.length > 1 ? [`"Labels:" lists ${platforms.join(' and ')}: a platform label is for work on that platform alone, so work on more than one takes none`] : [];
    }),
  },
  {
    name: 'No goal paragraph',
    check: forEntries((e) => (e.goal.trim() ? [] : ['no paragraph saying what exists when it merges'])),
  },
  {
    name: 'Unknown contract',
    check: forEntries((e, i, d) => namedContracts(e.lines.Contracts, d.contracts).unknown
      .map((n) => `names "${n}", which is not a heading under Contracts`)),
  },
  {
    name: 'Waits on a later entry',
    check: forEntries((e, i) => {
      const own = e.number ?? i + 1;
      return (e.lines['Waits on'] ?? '').split(',').map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).map(Number)
        .filter((n) => n < 1 || n >= own)
        .map((n) => `waits on ${n}, which is not an earlier entry`);
    }),
  },
  {
    name: 'Runs line',
    check: forEntries((e) => (e.lines.Runs == null || e.lines.Runs === AFTER_PROJECT ? [] : [`"Runs: ${e.lines.Runs}": the only value is "${AFTER_PROJECT}"`])),
  },
  {
    // It holds the project's pull request, and the project must merge before pre-prod has its siblings' work.
    name: 'Deployed check inside the project',
    check: forEntries((e) => (e.lines.Runs == null && /^Fan-out:\s*none\b/im.test(e.text) && /pre\.couchy\.ai|pre-prod|preprod|homelab/i.test(e.text)
      ? [`checks the deployed app and changes no files: give it "Runs: ${AFTER_PROJECT}", so it waits for the project's merge instead of holding it`]
      : [])),
  },
  {
    name: 'Section missing',
    check: forEntries((e) => ENTRY_HEADINGS.filter((h) => !e.sections.some((s) => s.name === h)).map((h) => `no "#### ${h}"`)),
  },
  {
    name: 'Section empty',
    check: forEntries((e) => ENTRY_HEADINGS.flatMap((h) => {
      const s = e.sections.find((x) => x.name === h);
      if (!s) return [];
      const body = h === 'Design' ? s.text.split('\n').filter((l) => !FAN_OUT.test(l)).join('\n') : s.text;
      if (body.trim()) return [];
      return [h === 'Design' && FAN_OUT.test(s.text) ? `"#### ${h}" has nothing under it but its Fan-out line` : `"#### ${h}" has nothing under it`];
    })),
  },
  {
    name: 'No fan-out',
    check: forEntries((e) => (FAN_OUT.test(e.text) ? [] : ['no "Fan-out:" line'])),
  },
  {
    // In an entry, or in Decisions about one: the plan card's range of pull requests is where a possible split belongs.
    name: 'Open split',
    check: (d) => {
      const places = [
        ...d.entries.map((e) => ({ where: e.where, at: e.at, text: e.text })),
        ...d.top.filter((s) => s.name === 'Decisions').map((s) => ({ where: 'Decisions', at: s.at, text: s.text })),
      ];
      return places.flatMap((p) => OPEN_SPLIT.map((re) => re.exec(p.text)).filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ where: p.where, at: p.at, why: `"${m[0]}": cut it into entries now, or keep it whole and say so` })));
    },
  },
];

/**
 * What stops a pm tick filing the design as written, as { rule, where, why },
 * in the order the design reads; and its entries' titles that read poorly, as
 * { where, quirk, why }, which a pm tick still files as written.
 */
export function checkDesign(md: string, rules: DesignRule[] = DESIGN_RULES) {
  const d = parseDesign(md);
  const problems = rules.flatMap((r) => r.check(d).map((p) => ({ rule: r.name, ...p })))
    .sort((a, b) => a.at - b.at)
    .map(({ rule, where, why }) => ({ rule, where, why }));
  const warnings = d.entries.flatMap((e) => titleWarnings(e.title).map((w) => ({ where: e.where, ...w })));
  return { problems, warnings };
}

/** checkDesign's findings for the design at `path`, as text an agent reads, and whether it can be handed on. */
export function reportDesign(path: string, md: string) {
  const { problems, warnings } = checkDesign(md);
  const lines = problems.length
    ? [`${path} is not ready to hand on. A pm tick files each entry as written and stops on any of these (ARCHITECT.md, "Proposed issue sequence"):`,
      ...problems.map((p) => `- ${p.where}: ${p.why}`)]
    : [`${path} is ready to hand on: ${parseDesign(md).entries.length} entries.`];
  if (warnings.length) {
    lines.push('', 'Titles that read poorly (PROTOCOL.md, "Writing a work item"). A pm tick files them as written, so rewrite them here:',
      ...warnings.map((w) => `- ${w.where}: ${w.quirk}. ${w.why}`));
  }
  return { ok: !problems.length, problems, warnings, text: lines.join('\n') };
}
