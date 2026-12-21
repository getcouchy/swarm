// Work items behind one interface. The work lives in a tracker (Linear today,
// trackers/linear/); the pull requests on a code host (hosts/). A provider speaks one
// tracker's API and hands back plain work items. Everything the protocol
// decides on top of that (which items are open, in focus, blocked, what a
// moved item used to be called) is here, once, for every provider. joinClient()
// (client.ts) joins a provider with the code host behind the client the rules read.
//
// A new tracker is a module exporting a function that returns an object with
// every method of PROVIDER_METHODS, registered in PROVIDERS below; the shared
// contract test (test/linear.test.ts, providerContract) holds it to this file.

import { readFileSync } from 'node:fs';
import { config, configPath } from '../config.ts';
import { onProjectBranches } from '../projects.ts';
import { FOCUS, bodyBlockers, labelNames, oldName } from '../rules.ts';
import type { Client } from '../client.ts';
import type { Blocker } from '../rules.ts';
import type { Key } from '../refs.ts';
import type { CodeHost, HostIssue } from '../hosts/types.ts';
import type { Priority, Stage, WorkItem, WorkItemProvider } from './types.ts';

type AnyRef = number | string;
import { isKey } from '../refs.ts';
import { STAGES } from './types.ts';

// A work item, its comments and the provider's interface are types in trackers/types.ts.

/** Every method and field a provider has; providerContract checks each. */
export const PROVIDER_METHODS: readonly (keyof WorkItemProvider)[] = [
  'owns', 'all', 'get', 'seen', 'addLabel', 'removeLabel', 'setStage', 'comments', 'comment', 'ownsComment',
  'editComment', 'labelEvents', 'relations', 'relate', 'addLink', 'links', 'create', 'update', 'attachments', 'attach',
  'attachmentUrl', 'download', 'webUrl', 'rateLimitRemaining',
];

/** Throws unless `p` has every method of the interface. */
export function assertProvider(p: unknown): WorkItemProvider {
  const has = p as Record<string, unknown> | null | undefined;
  const missing: string[] = PROVIDER_METHODS.filter((m) => typeof has?.[m] !== 'function');
  for (const f of ['name', 'repo']) if (typeof has?.[f] !== 'string') missing.push(f);
  if (missing.length) throw new Error(`work item provider ${has?.name ?? '?'} lacks ${missing.join(', ')}`);
  return p as WorkItemProvider;
}

// isKey lives with the other names now (refs.ts); callers still import it from here.
export { isKey };

/** `owner/name=VALUE` pairs, comma-separated, as a Map; the first pair for a value is its default repository. */
export function parsePairs(text: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (text ?? '').split(',')) {
    const [repo, value] = pair.split('=').map((s) => s.trim());
    if (repo && value) map.set(repo, value);
  }
  return map;
}

export { PRIORITIES } from './types.ts';
/** An issue already carries another label from a group that takes one: another agent's lock, or a second `area`. A
 * tracker without such groups never throws it. */
export class LabelGroupTaken extends Error {
  declare key: string;
  declare label: string;
  constructor(key: string, name: string, message: string) {
    super(`${key}: can't add ${name}: ${message}`);
    this.key = key;
    this.label = name;
  }
}

export { STAGES };
export const closedStage = (stage: string) => ['completed', 'cancelled', 'qa'].includes(stage);
/**
 * Whether an open blocker still holds up an item that waits on it. One in
 * Code Complete has merged into its project's branch (PROTOCOL.md, "Project
 * branches"), so it no longer holds up work in the same project, which starts
 * from that branch; work outside the project waits until the project merges into
 * the base branch, and so does the project's work in another repository,
 * whose branch of the project is not this one. Where work is not built on
 * project branches (the strategy `none`, with a branch from before being
 * wound down, or a project of `projects.branching.direct`), what waits starts
 * from the base branch, so Code Complete blocks like any open state until the
 * branch merges. A closed blocker never holds anything up.
 */
export const stillBlocks = (blocker: { state: string; stage?: string; project?: string | null; projectSlug?: string | null; projectIdentifier?: string | null; repo?: string }, item: { project?: string | null; repo?: string }) =>
  blocker.state === 'open' && !(onProjectBranches(blocker) && blocker.stage === 'code-complete' && Boolean(blocker.project) && blocker.project === item.project && blocker.repo === item.repo);

/**
 * What items moved between trackers used to be called: `{ "OLD-12":
 * "ABC-17", "acme/app#1680": "ABC-17" }`. A PR body or description
 * that still says the old name reaches the item. Read once from the file the
 * settings name (`moved`); {} when they name none.
 */
const movedFile = configPath(config, 'moved');
/** What moved items used to be called: `{ "OLD-12": "NEW-17", "acme/app#1680": "NEW-17" }`. */
export type MovedMap = Record<string, string>;
let movedMap: MovedMap | null = null;
export function moved(file: string | null = movedFile): MovedMap {
  if (movedMap && file === movedFile) return movedMap;
  let map: MovedMap = {};
  try {
    if (file) map = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (file === movedFile) movedMap = map;
  return map;
}

/** The names a moved item answers to besides its key, for refsOf: old keys, `owner/name#n`, and `n` in its own repository. */
export function aliasesFor(key: string, repo: string, map: MovedMap): (string | number)[] {
  const out: (string | number)[] = [];
  for (const [old, now] of Object.entries(map)) {
    if (now !== key) continue;
    out.push(old);
    const gh = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(old);
    if (gh && gh[1] === repo) out.push(Number(gh[2]));
  }
  return out;
}

/** A key as the tracker knows it now: an old one (moved.json) becomes its new one. */
export const currentKey = (ref: AnyRef, map: MovedMap = moved()): AnyRef => (isKey(ref) && map[ref]) || ref;

/**
 * The issue-shaped client the rules read, from a work item provider: the
 * filters, focus, blockers and lookups every tracker shares.
 */
/** What blockers() reads of an item: its key, and its id, description and project where it has them. */
type Blocked = { key: Key; id?: string; body?: string | null; project?: string | null; repo?: string };

export function workItems(provider: WorkItemProvider, { map = moved() }: { map?: MovedMap } = {}) {
  assertProvider(provider);
  const { repo } = provider;
  const mine = async () => (await provider.all()).filter((i) => i.repo === repo);
  // A ref the tracker answers to: today's key for a moved item's old one.
  const key = (ref: AnyRef) => currentKey(ref, map) as Key;

  /**
   * The open item a reference names, from every repository's items: a key
   * (old or new), or a GitHub issue an item was copied from (`#1680` in this
   * repository, `acme/api#5`). null when none matches.
   */
  async function find(ref: Blocker): Promise<WorkItem | null> {
    const list = await provider.all();
    const { key: named } = ref;
    if (named) return list.find((i) => i.key === key(named)) ?? null;
    const name = `${ref.repo ?? repo}#${ref.number}`;
    const now = map[name];
    return list.find((i) => (now ? i.key === now : i.aliases.includes(name))) ?? null;
  }

  /** The open items an item names as its blockers, by its description or a relation, and whether each still holds it up. */
  async function named(item: Blocked): Promise<{ key: Key; blocks: boolean }[]> {
    const open = new Map<Key, boolean>();
    for (const ref of bodyBlockers(item.body)) {
      const other = await find(ref);
      if (other && other.state === 'open' && other.id !== item.id) open.set(other.key, stillBlocks(other, item));
    }
    for (const r of (await provider.relations(item.key)).blockedBy) {
      if (!r.open) continue;
      // Another team's item isn't in this list: its project's branch isn't this one's, so it holds the item up until it merges.
      const other = await find({ key: r.key });
      open.set(r.key as Key, stillBlocks(other ?? { state: 'open', stage: r.stage, project: null }, item));
    }
    return [...open].map(([key, blocks]) => ({ key, blocks }));
  }

  return {
    repo,
    provider,
    dryRun: provider.dryRun,
    owns: (ref: AnyRef) => isKey(ref) && provider.owns(key(ref)),
    /**
     * Open items of this repository carrying every one of `labels`, oldest
     * first. Every item in the current cycle counts as carrying `swarm/focus`:
     * the sprint is what the owner put first.
     */
    openIssues: async (labels: string[] = []) => (await mine())
      .filter((i) => i.state === 'open')
      .filter((i) => labels.every((l) => labelNames(i).includes(l) || (l === FOCUS && i.sprint)))
      .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    issue: (ref: AnyRef) => provider.get(key(ref)),
    seen: (ref: AnyRef) => provider.seen(key(ref)),
    /** This repository's items carrying a label, in any state. */
    labelledItems: async (name: string) => (await mine()).filter((i) => labelNames(i).includes(name)),
    /** This repository's items waiting in Review, longest first. */
    inQA: async () => (await mine()).filter((i) => i.stage === 'qa')
      .sort((a, b) => (a.updated_at ?? '').localeCompare(b.updated_at ?? '')),
    /** Children of an item (the tracker's parent link), in any state and repository, three levels down at most. */
    subIssues: async function subIssues(ref: AnyRef, depth = 3): Promise<Key[]> {
      const list = await provider.all();
      const parent = list.find((i) => i.key === key(ref));
      const out: Key[] = [];
      for (const child of list.filter((i) => parent && i.parent === parent.id)) {
        out.push(child.key);
        if (depth > 1) out.push(...await subIssues(child.key, depth - 1));
      }
      return out;
    },
    addLabel: (ref: AnyRef, name: string) => provider.addLabel(key(ref), name),
    /** Removed under its name or the one it had before the `swarm/` prefix. */
    removeLabel: async (ref: AnyRef, name: string) => {
      for (const n of [...new Set([name, oldName(name)])].filter((x): x is string => Boolean(x))) await provider.removeLabel(key(ref), n);
    },
    setStage: (ref: AnyRef, stage: Stage) => provider.setStage(key(ref), stage),
    /** Whether the tracker has somewhere for `stage`: a team may have no Code Complete state. */
    hasStage: async (stage: Stage) => (provider.hasStage ? provider.hasStage(stage) : true),
    comments: (ref: AnyRef) => provider.comments(key(ref)),
    comment: (ref: AnyRef, md: string) => provider.comment(key(ref), md),
    ownsComment: (id: string) => provider.ownsComment(id),
    editComment: (id: string, md: string) => provider.editComment(id, md),
    events: (ref: AnyRef) => provider.labelEvents(key(ref)),
    /**
     * What still blocks an item, as keys: the open items its "blocked by"
     * relations name, and those its description names after "Blocked by", but
     * for those in Code Complete in its own project (stillBlocks). A GitHub issue the description
     * names that no item came from was closed before the move, so it blocks
     * nothing.
     */
    blockers: async (item: Blocked): Promise<Key[]> => (await named(item)).filter((r) => r.blocks).map((r) => r.key),
    /** The open items its "blocking" relations say wait on this one. Descriptions' side: rules.ts, blockGraph. */
    blocking: async (item: { key: Key }) => (await provider.relations(item.key)).blocking.filter((r) => r.open).map((r) => r.key),
    relate: (ref: AnyRef, kind: Parameters<WorkItemProvider['relate']>[1], keys: AnyRef[]) => provider.relate(key(ref), kind, keys.map(key)),
    /** Every item the provider holds, whichever repository it is for: a project's work can be in several. */
    everyItem: () => provider.all(),
    projects: provider.projects,
    project: provider.project,
    shipped: provider.shipped,
    saveChecklist: provider.saveChecklist,
    setProjectStatus: provider.setProjectStatus,
    find: (ref: AnyRef) => find(typeof ref === 'string' ? { key: ref } : { number: ref }),
    addLink: (ref: AnyRef, url: string, title: string) => provider.addLink(key(ref), url, title),
    links: (ref: AnyRef) => provider.links(key(ref)),
    createIssue: (
      title: string, body: string, labels: string[] = [],
      { parent = null, priority = null, project = null, cycle = null, sprint = false, stage }: { parent?: AnyRef | null; priority?: Priority | null; project?: string | null; cycle?: string | null; sprint?: boolean; stage?: Stage } = {},
    ) => provider.create({ title, body, labels, parent: parent ? key(parent) : null, priority, project, cycle, sprint, ...(stage ? { stage } : {}) }),
    editIssue: (ref: AnyRef, change: { title?: string; body?: string }) => provider.update(key(ref), change),
    attachments: (ref: AnyRef) => provider.attachments(key(ref)),
    attach: (ref: AnyRef, file: Parameters<WorkItemProvider['attach']>[1]) => provider.attach(key(ref), file),
    attachmentUrl: (ref: AnyRef, id: string) => provider.attachmentUrl(key(ref), id),
    download: (url: string) => provider.download(url),
    webUrl: (ref: AnyRef) => provider.webUrl(key(ref)),
    rateLimitRemaining: () => provider.rateLimitRemaining(),
    /** What is left of the tracker's complexity budget, or null where it has none or hasn't said. */
    complexityRemaining: () => provider.complexityRemaining?.() ?? null,
  };
}

/**
 * One client for a repository's issues and pull requests: work items go to
 * the provider, pull requests (and their labels, comments and events) to
 * GitHub, chosen by the reference: a key or a number.
 */
/** What the protocol decides over a tracker's items, for one repository (workItems()). */
export type WorkItems = ReturnType<typeof workItems>;


/**
 * The trackers a provider can be, by the name WORK_ITEMS picks (else the
 * settings' `tracker`). Each takes (repo, env) and returns a provider, or exits 2 with
 * what is missing.
 */
export const PROVIDERS: Record<string, (repo: string, env: NodeJS.ProcessEnv) => Promise<WorkItemProvider>> = {
  linear: async (repo, env) => (await import('./linear/client.ts')).linearFromEnv(repo, env),
};

/** The work item provider for a repository, from the environment. */
export async function providerFromEnv(repo: string, env: NodeJS.ProcessEnv = process.env): Promise<WorkItemProvider> {
  const name = env.WORK_ITEMS || config.tracker;
  const make = PROVIDERS[name];
  if (!make) {
    console.error(`WORK_ITEMS=${name}: no such work item provider (${Object.keys(PROVIDERS).join(', ')}).`);
    process.exit(2);
  }
  return assertProvider(await make(repo, env));
}
