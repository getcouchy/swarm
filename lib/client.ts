// The client every function reads (docs/specs/2026-11-30-typescript.md, "The client
// every function reads"): one repository's code host and tracker joined behind one
// ref type, by joinClient() below. It comes
// in two parts: what a function may read, and what the commands, the sweep and the
// functions' writing methods may also do. A snapshot of it (snapshot.ts) is a View.

import type { CheckRun, CodeHost, Commit, CommitStatus, HostComment, HostEvent, HostIssue, MergeMethod, PullRequest, Review } from './hosts/types.ts';
import type { Key, Ref, RepoName } from './refs.ts';
import type { WorkItems } from './trackers/index.ts';
import type { Comment, LabelEvent, ProjectState, Stage, WorkItem } from './trackers/types.ts';

import { isKey } from './refs.ts';
import { moved, workItems } from './trackers/index.ts';
import type { MovedMap } from './trackers/index.ts';
import type { WorkItemProvider } from './trackers/types.ts';

type AnyRef = number | string;

/** An item the rules read: a work item, or the host's issue or pull request. */
export type Issue = WorkItem | HostIssue;

/** What a function may read, in one repository: the host's pull requests and the tracker's work items. */
export interface ClientReads {
  readonly repo: RepoName;
  // Pull requests, from the host
  openPulls(): Promise<PullRequest[]>;
  closedPulls(): Promise<PullRequest[]>;
  pullsFrom: CodeHost['pullsFrom'];
  pull(n: number): Promise<PullRequest>;
  reviews(n: number): Promise<Review[]>;
  checks(sha: string): Promise<CheckRun[]>;
  commit(sha: string): Promise<Commit>;
  compare: CodeHost['compare'];
  branches?(prefix: string): Promise<string[]>;
  requiredChecks(branch?: string): Promise<string[]>;
  labelled(label: string): Promise<HostIssue[]>;      // the host's PRs only: the swarm's issues are work items
  contains?(ref: string, sha: string): Promise<boolean>;
  // Work items, from the tracker; a Ref reaches either
  issue(ref: Key): Promise<WorkItem | null>;
  issue(ref: number): Promise<HostIssue>;
  issue(ref: Ref): Promise<WorkItem | HostIssue | null>;
  openIssues(labels?: string[]): Promise<WorkItem[]>;
  inQA?(): Promise<WorkItem[]>;
  labelledItems?(name: string): Promise<WorkItem[]>;
  subIssues(ref: Ref, depth?: number): Promise<Key[]>;
  blockers(item: Pick<WorkItem, 'key'> & Partial<Pick<WorkItem, 'id' | 'body' | 'project' | 'repo'>>): Promise<string[]>;           // keys, or `#12` and `owner/name#12` from the host
  blocking(item: Pick<WorkItem, 'key'>): Promise<string[]>;
  hasStage?(stage: Stage): Promise<boolean>;                  // whether the tracker has a state for it: a team may have no Code Complete
  links(ref: Ref): Promise<{ url: string; title: string }[]>;
  comments(ref: Ref): Promise<(Comment | HostComment)[]>;   // a work item's, or the host's on a PR
  events(ref: Ref): Promise<(LabelEvent | HostEvent)[]>;
  seen?(key: Key): WorkItem | null;
  everyItem?(): Promise<WorkItem[]>;                           // every repository's: a project's work can be in several
  project?(slug: string): Promise<ProjectState | null>;
  shipped?(projectId: string): Promise<{ key: Key; title: string }[]>;
  findIssue?(ref: Ref): Promise<WorkItem | null>;      // a work item by its key, or by the GitHub issue it was copied from
}

/** What the commands, the sweep and the functions' writing methods may also do. */
export interface Client extends ClientReads {
  readonly items: WorkItems;                          // workItems(): the tracker's own view
  // The tracker's, for the commands that file and edit work items (breakdown.ts)
  createIssue: WorkItems['createIssue'];
  editIssue(ref: Ref, patch: { title?: string; body?: string }): Promise<unknown>;
  relate: WorkItems['relate'];
  addLink: WorkItems['addLink'];
  attachments: WorkItems['attachments'];
  attach: WorkItems['attach'];
  attachmentUrl: WorkItems['attachmentUrl'];
  download: WorkItems['download'];
  saveChecklist?: WorkItems['saveChecklist'];         // a finished project's acceptance checklist, and its status (validation.ts)
  setProjectStatus?: WorkItems['setProjectStatus'];
  readonly dryRun?: boolean;                          // writes are logged, not made
  addLabel(ref: Ref, name: string): Promise<unknown>;
  removeLabel(ref: Ref, name: string): Promise<unknown>;
  comment(ref: Ref, body: string): Promise<unknown>;
  editComment(id: string | number, body: string): Promise<unknown>;
  setStage(key: Key, stage: Stage): Promise<Stage>;
  createReview(n: number, body: string, verdict?: 'ok' | 'changes'): Promise<unknown>;
  setStatus(sha: string, status: CommitStatus): Promise<unknown>;
  enableAutoMerge(n: number, method?: MergeMethod): Promise<unknown>;   // by number: the adapter finds its own id
  disableAutoMerge(n: number): Promise<unknown>;
  rateLimitRemaining(): number | null;
  workItemsRateLimitRemaining?(): number | null;
  workItemsComplexityRemaining?(): number | null;
}

/** A snapshot (snapshot.ts): a client's reads remembered for one command; its writes pass straight through. */
export type View = Client & { readonly client: Client; fresh(): View };

/** The same snapshot, typed to read only: what candidates(), offer() and overdue() get. No fresh(): only a role reads again, after a lost claim. */
export type ReadView = ClientReads;

/** The client joinClient() makes: a Client, and the host's own label and issue methods besides (the sweep's). */
export type JoinedClient = ReturnType<typeof joinClient>;

/** One repository's client: its code host and its tracker, behind one ref type. A key reaches the tracker; a number, the host. */
export function joinClient(gh: CodeHost, provider: WorkItemProvider, { map = moved() }: { map?: MovedMap } = {}) {
  const items = workItems(provider, { map });
  // A key is the tracker's; a number is the host's. Each method below asks the one its ref names.
  return {
    ...gh,
    items,
    openIssues: items.openIssues,
    subIssues: items.subIssues,
    blockers: items.blockers,
    hasStage: items.hasStage,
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
    everyItem: items.everyItem,
    projects: items.projects,
    project: items.project,
    shipped: items.shipped,
    saveChecklist: items.saveChecklist,
    setProjectStatus: items.setProjectStatus,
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
joinClient satisfies (...args: Parameters<typeof joinClient>) => Client;
