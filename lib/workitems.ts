// Work items behind one interface. The work lives in a tracker (Linear today,
// linear.ts); the pull requests on GitHub (github.ts). A provider speaks one
// tracker's API and hands back plain work items. Everything the protocol
// decides on top of that (which items are open, in focus, blocked, what a
// moved item used to be called) is here, once, for every provider. tracker()
// joins a provider with GitHub behind the issue-shaped client the rules read.
//
// A new tracker is a module exporting a function that returns an object with
// every method of PROVIDER_METHODS, registered in PROVIDERS below; the shared
// contract test (workitems.test.mjs, providerContract) holds it to this file.

import { readFileSync } from 'node:fs';
import { config, configPath } from './config.ts';
import { FOCUS, bodyBlockers, labelNames, oldName } from './rules.ts';
import type { Client } from './client.ts';
import type { Blocker } from './rules.ts';
import type { Key } from './refs.ts';
import type { CodeHost, HostIssue } from './hosts/types.ts';
import type { Priority, Stage, WorkItem, WorkItemProvider } from './trackers/types.ts';

type AnyRef = number | string;
import { isKey } from './refs.ts';
import { STAGES } from './trackers/types.ts';

/**
 * @typedef {'backlog' | 'unstarted' | 'started' | 'needs-human' | 'qa' | 'completed' | 'cancelled'} Stage
 *   Where a work item is. `qa` is its own stage whatever the tracker files it
 *   under: its PR has merged, so no agent takes it, and it blocks nothing.
 *   `needs-human` is too: it waits on a person (an agent's needs-human), so no
 *   agent takes it until the owner moves it on; it is open, and blocks what
 *   waits on it.
 *
 * @typedef {'urgent' | 'high' | 'medium' | 'low' | 'none'} Priority
 *
 * @typedef {object} WorkItem A work item, shaped like the GitHub issue the rules read.
 * @property {string} number    its key, as for `key`: that is how a ref tells a work item from a PR number
 * @property {string} key       `ABC-12`
 * @property {string} id        the tracker's own id
 * @property {string} title
 * @property {string} body      the description, as Markdown
 * @property {{ name: string, retired?: boolean }[]} labels   `retired`: the tracker no longer gives this label to an item
 * @property {Stage} stage
 * @property {'open' | 'closed'} state   closed in `completed`, `cancelled` and `qa` (but a technical design in `qa` is open)
 * @property {Priority} priority
 * @property {string} repo      the repository it belongs to (`owner/name`)
 * @property {(string | number)[]} aliases  what PRs and descriptions may still call it (moved.json)
 * @property {string | null} parent  the parent item's `id`
 * @property {string | null} project  the tracker's id for the project (the epic) it is in
 * @property {string | null} cycle    the tracker's id for the cycle it is in, current or not
 * @property {boolean} sprint   whether it is in the team's current cycle
 * @property {string} created_at
 * @property {string} updated_at
 * @property {string} html_url
 *
 * @typedef {object} Comment
 * @property {string} id
 * @property {string} body      Markdown; the protocol's `<!-- … -->` markers survive in it
 * @property {string} created_at
 * @property {string} updated_at
 *
 * @typedef {object} Related   An item on the other end of a relation.
 * @property {string} key
 * @property {boolean} open
 *
 * @typedef {object} WorkItemProvider
 * @property {string} name        `linear`
 * @property {string} repo        the repository this client serves
 * @property {boolean} dryRun     writes are logged, not made
 * @property {(key: string) => boolean} owns   whether a key is one of this tracker's
 * @property {() => Promise<WorkItem[]>} all   every open-or-closed item the tracker holds for any repository, read once
 * @property {(key: string) => Promise<WorkItem | null>} get   the item as the tracker has it now, never cached: claims are decided on it
 * @property {(key: string) => WorkItem | null} seen   the item as this client last had it, without asking
 * @property {(key: string, name: string) => Promise<void>} addLabel      no-op when present; throws LabelGroupTaken when a group that takes one label already has another
 * @property {(key: string, name: string) => Promise<void>} removeLabel   no-op when absent
 * @property {(key: string, stage: Stage) => Promise<Stage>} setStage     returns where it is now (`completed` for `qa` without a Review state)
 * @property {(key: string) => Promise<Comment[]>} comments   oldest first
 * @property {(key: string, md: string) => Promise<Comment | null>} comment
 * @property {(id: string) => boolean} ownsComment
 * @property {(id: string, md: string) => Promise<void>} editComment
 * @property {(key: string) => Promise<{ event: 'labeled' | 'unlabeled', label: { name: string }, created_at: string }[]>} labelEvents
 * @property {(key: string) => Promise<{ blockedBy: Related[], blocking: Related[] }>} relations
 * @property {(key: string, kind: 'blocked_by' | 'blocking' | 'relates_to', keys: string[]) => Promise<void>} relate
 * @property {(key: string, url: string, title: string) => Promise<boolean>} addLink   false when already linked
 * @property {(key: string) => Promise<{ url: string, title: string }[]>} links   what is linked to it (its PRs), uploads aside
 * @property {(item: { title: string, body: string, labels?: string[], parent?: string | null, priority?: Priority | null, project?: string | null, cycle?: string | null }) => Promise<WorkItem | null>} create   always in Backlog; `project` and `cycle` are ids as a WorkItem carries them
 * @property {(key: string, change: { title?: string, body?: string }) => Promise<void>} update
 * @property {(key: string) => Promise<{ id: string, name: string, type: string, size: number | null }[]>} attachments   uploaded files only
 * @property {(key: string, file: { name: string, type: string, bytes: Uint8Array }) => Promise<{ id: string, name: string } | null>} attach
 * @property {(key: string, id: string) => Promise<string>} attachmentUrl
 * @property {(url: string) => Promise<{ type: string, bytes: Buffer }>} download   with this client's credentials for the tracker's own URLs
 * @property {(key: string) => string} webUrl
 * @property {() => number | null} rateLimitRemaining
 */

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

export { PRIORITIES } from './trackers/types.ts';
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
    comments: (ref: AnyRef) => provider.comments(key(ref)),
    comment: (ref: AnyRef, md: string) => provider.comment(key(ref), md),
    ownsComment: (id: string) => provider.ownsComment(id),
    editComment: (id: string, md: string) => provider.editComment(id, md),
    events: (ref: AnyRef) => provider.labelEvents(key(ref)),
    /**
     * What still blocks an item, as keys: the open items its "blocked by"
     * relations name, and those its description names after "Blocked by". A
     * GitHub issue the description names that no item came from was closed
     * before the move, so it blocks nothing.
     */
    blockers: async (item: { key: Key; id?: string; body?: string | null }): Promise<Key[]> => {
      const open = new Set<Key>();
      for (const ref of bodyBlockers(item.body)) {
        const other = await find(ref);
        if (other && other.state === 'open' && other.id !== item.id) open.add(other.key);
      }
      for (const r of (await provider.relations(item.key)).blockedBy) if (r.open) open.add(r.key as Key);
      return [...open];
    },
    /** The open items its "blocking" relations say wait on this one. Descriptions' side: rules.ts, blockGraph. */
    blocking: async (item: { key: Key }) => (await provider.relations(item.key)).blocking.filter((r) => r.open).map((r) => r.key),
    relate: (ref: AnyRef, kind: Parameters<WorkItemProvider['relate']>[1], keys: AnyRef[]) => provider.relate(key(ref), kind, keys.map(key)),
    find: (ref: AnyRef) => find(typeof ref === 'string' ? { key: ref } : { number: ref }),
    addLink: (ref: AnyRef, url: string, title: string) => provider.addLink(key(ref), url, title),
    links: (ref: AnyRef) => provider.links(key(ref)),
    createIssue: (
      title: string, body: string, labels: string[] = [],
      { parent = null, priority = null, project = null, cycle = null }: { parent?: AnyRef | null; priority?: Priority | null; project?: string | null; cycle?: string | null } = {},
    ) => provider.create({ title, body, labels, parent: parent ? key(parent) : null, priority, project, cycle }),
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

export function tracker(gh: CodeHost, provider: WorkItemProvider, { map = moved() }: { map?: MovedMap } = {}) {
  const items = workItems(provider, { map });
  // A key is the tracker's; a number is the host's. Each method below asks the one its ref names.
  return {
    ...gh,
    items,
    openIssues: items.openIssues,
    subIssues: items.subIssues,
    blockers: items.blockers,
    blocking: items.blocking,
    inQA: items.inQA,
    labelledItems: items.labelledItems,
    createIssue: items.createIssue,
    relate: items.relate,
    attachments: items.attachments,
    attach: items.attach,
    download: items.download,
    attachmentUrl: items.attachmentUrl,
    setStage: items.setStage,
    addLink: items.addLink,
    links: items.links,
    findIssue: items.find,
    seen: items.seen,
    // A key reaches a work item (or null); a number, the host's issue or PR.
    issue: ((ref: AnyRef) => (isKey(ref) ? items.issue(ref) : gh.issue(ref as number))) as {
      (ref: string): Promise<WorkItem | null>;
      (ref: number): Promise<HostIssue>;
      (ref: AnyRef): Promise<WorkItem | HostIssue | null>;
    },
    addLabel: (ref: AnyRef, name: string) => (isKey(ref) ? items.addLabel(ref, name) : gh.addLabel(ref as number, name)),
    removeLabel: (ref: AnyRef, name: string) => (isKey(ref) ? items.removeLabel(ref, name) : gh.removeLabel(ref as number, name)),
    comments: (ref: AnyRef) => (isKey(ref) ? items.comments(ref) : gh.comments(ref as number)),
    comment: (ref: AnyRef, body: string) => (isKey(ref) ? items.comment(ref, body) : gh.comment(ref as number, body)),
    editComment: (id: string | number, body: string) => (items.ownsComment(id as string) ? items.editComment(id as string, body) : gh.editComment(id as number, body)),
    events: (ref: AnyRef) => (isKey(ref) ? items.events(ref) : gh.events(ref as number)),
    editIssue: (ref: AnyRef, patch: { title?: string; body?: string }) => (isKey(ref) ? items.editIssue(ref, patch) : gh.editIssue(ref as number, patch)),
    // GitHub's issues are not the swarm's; only its pull requests' labels are.
    labelled: async (label: string) => (await gh.labelled(label)).filter((i) => i.pull_request),
    workItemsRateLimitRemaining: items.rateLimitRemaining,
    workItemsComplexityRemaining: items.complexityRemaining,
  };
}
// The join is the client every function reads: this stops compiling when the two drift apart.
tracker satisfies (...args: Parameters<typeof tracker>) => Client;

/**
 * The trackers a provider can be, by the name WORK_ITEMS picks (else the
 * settings' `tracker`). Each takes (repo, env) and returns a provider, or exits 2 with
 * what is missing.
 */
export const PROVIDERS: Record<string, (repo: string, env: NodeJS.ProcessEnv) => Promise<WorkItemProvider>> = {
  linear: async (repo, env) => (await import('./linear.ts')).linearFromEnv(repo, env),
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
