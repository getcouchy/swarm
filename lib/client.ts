// The client every function reads (docs/specs/2026-11-30-typescript.md, "The client
// every function reads"): one repository's code host and tracker joined behind one
// ref type, by tracker() in workitems.ts (joinClient() once step 6 moves it). It comes
// in two parts: what a function may read, and what the commands, the sweep and the
// functions' writing methods may also do. A snapshot of it (snapshot.ts) is a View.

import type { CheckRun, CodeHost, Commit, CommitStatus, HostComment, HostEvent, HostIssue, MergeMethod, PullRequest, Review } from './hosts/types.ts';
import type { Key, Ref, RepoName } from './refs.ts';
import type { WorkItems } from './workitems.ts';
import type { Comment, LabelEvent, Stage, WorkItem } from './trackers/types.ts';

/** An item the rules read: a work item, or the host's issue or pull request. */
export type Issue = WorkItem | HostIssue;

/** What a function may read, in one repository: the host's pull requests and the tracker's work items. */
export interface ClientReads {
  readonly repo: RepoName;
  // Pull requests, from the host
  openPulls(): Promise<PullRequest[]>;
  closedPulls(): Promise<PullRequest[]>;
  pull(n: number): Promise<PullRequest>;
  reviews(n: number): Promise<Review[]>;
  checks(sha: string): Promise<CheckRun[]>;
  commit(sha: string): Promise<Commit>;
  compare: CodeHost['compare'];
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
  blockers(item: Pick<WorkItem, 'key'> & Partial<Pick<WorkItem, 'id' | 'body'>>): Promise<string[]>;           // keys, or `#12` and `owner/name#12` from the host
  blocking(item: Pick<WorkItem, 'key'>): Promise<string[]>;
  links(ref: Ref): Promise<{ url: string; title: string }[]>;
  comments(ref: Ref): Promise<(Comment | HostComment)[]>;   // a work item's, or the host's on a PR
  events(ref: Ref): Promise<(LabelEvent | HostEvent)[]>;
  seen?(key: Key): WorkItem | null;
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
  readonly dryRun?: boolean;                          // writes are logged, not made
  addLabel(ref: Ref, name: string): Promise<unknown>;
  removeLabel(ref: Ref, name: string): Promise<unknown>;
  comment(ref: Ref, body: string): Promise<unknown>;
  editComment(id: string | number, body: string): Promise<unknown>;
  setStage?(key: Key, stage: Stage): Promise<Stage>;
  createReview(n: number, body: string): Promise<unknown>;
  setStatus(sha: string, status: CommitStatus): Promise<unknown>;
  enableAutoMerge(pr: PullRequest, method?: MergeMethod): Promise<unknown>;   // by number from step 6, when the adapter keeps ids
  disableAutoMerge(pr: PullRequest): Promise<unknown>;
  rateLimitRemaining(): number | null;
  workItemsRateLimitRemaining?(): number | null;
  workItemsComplexityRemaining?(): number | null;
}

/** A snapshot (snapshot.ts): a client's reads remembered for one command; its writes pass straight through. */
export type View = Client & { readonly client: Client; fresh(): View };

/** The same snapshot, typed to read only: what candidates(), offer() and overdue() get. No fresh(): only the engine reads again, after a lost claim. */
export type ReadView = ClientReads;
