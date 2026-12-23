// A work item and the interface a tracker's adapter implements
// (docs/specs/2026-11-30-typescript.md, "Work items and the provider"). Linear
// is the one adapter, in trackers/linear/.

import type { Key, RepoName } from '../refs.ts';
/**
 * Where a work item is. These are the swarm's own names, the same for every tracker: none is a
 * state or a label in Linear or GitHub. The tracker's adapter says which of its states each one
 * is, from the settings (for Linear, `linear.states`: client.ts, stageOf and stateFor), so a team
 * keeps the states it has and names them there.
 *
 * `qa` is its own stage whatever the tracker files it under: its PR has merged, so no agent takes
 * it, and it blocks nothing. `needs-human` is too: it waits on a person (an agent's needs-human),
 * so no agent takes it until the owner moves it on; it is open, and blocks what waits on it.
 * `code-complete` is open too: a pull request that closes it has merged into its project's branch,
 * and the sweep moves it there (jobs/sweep.ts, followPulls). No agent takes it, and it blocks nothing
 * in its own project, which builds on that branch (trackers/index.ts, stillBlocks).
 */
export const STAGES = ['backlog', 'unstarted', 'started', 'code-complete', 'needs-human', 'qa', 'completed', 'cancelled'] as const;
export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export type Stage = (typeof STAGES)[number];
export type Priority = (typeof PRIORITIES)[number];

/** A work item, shaped like the GitHub issue the rules read. */
export interface WorkItem {
  number: Key;                 // the key again: how a ref tells a work item from a PR number
  key: Key;
  id: string;                  // the tracker's own id
  title: string;
  body: string;                // the description, as Markdown
  labels: { name: string; retired?: true }[];   // `retired`: the tracker no longer gives this label to an item
  stage: Stage;
  state: 'open' | 'closed';     // closed in `completed`, `cancelled` and `qa` (but a technical design in `qa` is open)
  priority: Priority;
  repo: string;                // owner/name
  aliases: (string | number)[]; // what PRs and descriptions may still call it (moved.json): old keys, and an old GitHub issue's number
  parent: string | null;       // the parent item's `id`
  project: string | null;      // the tracker's id for the project (the epic) it is in
  projectSlug?: string | null; // the project's short id that never changes (Linear's slugId): its branch's name ends in it (projects.ts)
  projectIdentifier?: string | null; // the project's identifier (Linear's `P-COU-45`), the first part of its branch's name
  projectUrl?: string | null;  // the project's address in the tracker, which ends in its slug: its name in lower case, then its short id
  projectName?: string | null; // the project's name, for its pull request's title
  cycle: string | null;        // the tracker's id for the cycle it is in, current or not
  sprint: boolean;             // in the team's current cycle
  created_at: string;
  updated_at: string;
  html_url: string;
}

/**
 * `body` is Markdown; the protocol's `<!-- … -->` markers survive in it. `mine`: written by the account this client
 * acts as. Anyone who can comment can type a marker, so one that decides anything counts only where this is true.
 */
export interface Comment { id: string; body: string; created_at: string; updated_at: string; mine?: boolean }
/** An item on the other end of a relation. */
export interface Related { key: string; open: boolean; stage?: Stage }   // stage: where the item is, when the tracker has read it
/** `mine`: made by the account this client acts as, where that is an app: with a person's key, the swarm's changes and theirs look the same. */
export interface LabelEvent { event: 'labeled' | 'unlabeled'; label: { name: string }; created_at: string; mine?: boolean }

export interface NewItem {
  title: string;
  body: string;
  labels?: string[];
  parent?: string | null;
  priority?: Priority | null;
  project?: string | null;
  cycle?: string | null;
  sprint?: boolean;            // in the team's current cycle, when `cycle` names none
  stage?: Stage;               // Backlog unless this says otherwise
}

/** A project's acceptance checklist, a document of the project's in the tracker. */
export interface ChecklistDoc { id: string; url: string; body: string; updatedAt: string }
/** A project, as the owner's pass over it needs it (validation.ts). */
export interface ProjectState {
  id: string;
  slug: string;                // its short id that never changes, as a WorkItem's projectSlug
  identifier: string | null;
  name: string;
  url: string;
  status: string;              // the tracker's own name for its status
  checklist: ChecklistDoc | null;
}

/** One tracker's API. providerContract (test/linear.test.ts) holds every adapter to it. */
export interface WorkItemProvider {
  readonly name: string;                            // `linear`
  readonly repo: string;                            // the repository this client serves
  readonly dryRun: boolean;                         // writes are logged, not made
  owns(key: string): boolean;                       // whether a key is one of this tracker's
  all(): Promise<WorkItem[]>;                       // every open-or-closed item it holds for any repository, read once
  get(key: Key): Promise<WorkItem | null>;          // never cached: claims are decided on it
  seen(key: Key): WorkItem | null;                  // as this client last had it, without asking
  addLabel(key: Key, name: string): Promise<void>;  // no-op when present; throws LabelGroupTaken for a group that takes one
  removeLabel(key: Key, name: string): Promise<void>;   // no-op when absent
  setStage(key: Key, stage: Stage): Promise<Stage>;     // where it is now: `completed` for `qa` without a Review state
  hasStage?(stage: Stage): Promise<boolean>;            // whether setStage can move an item there: a team may have no Code Complete state
  comments(key: Key): Promise<Comment[]>;               // oldest first
  comment(key: Key, md: string): Promise<Comment | null>;
  ownsComment(id: string): boolean;
  editComment(id: string, md: string): Promise<void>;
  labelEvents(key: Key): Promise<LabelEvent[]>;
  relations(key: Key): Promise<{ blockedBy: Related[]; blocking: Related[] }>;
  relate(key: Key, kind: 'blocked_by' | 'blocking' | 'relates_to', keys: Key[]): Promise<void>;
  addLink(key: Key, url: string, title: string): Promise<boolean>;   // false when already linked
  links(key: Key): Promise<{ url: string; title: string }[]>;        // what is linked to it (its PRs), uploads aside
  create(item: NewItem): Promise<WorkItem | null>;   // in Backlog unless `stage` says otherwise; `project` and `cycle` are ids as a WorkItem carries them
  update(key: Key, change: { title?: string; body?: string }): Promise<void>;
  attachments(key: Key): Promise<{ id: string; name: string; type: string; size: number | null }[]>;   // uploaded files only
  attach(key: Key, file: { name: string; type: string; bytes: Uint8Array }): Promise<{ id: string; name: string } | null>;
  attachmentUrl(key: Key, id: string): Promise<string | null>;   // null when the item has no such attachment
  download(url: string): Promise<{ type: string; bytes: Buffer }>;   // with this client's credentials, for the tracker's own URLs
  webUrl(key: Key): string;
  rateLimitRemaining(): number | null;
  complexityRemaining?(): number | null;
  // The owner's pass over a finished project (validation.ts). A tracker without projects has none of these.
  projects?(statuses: string[]): Promise<ProjectState[]>;          // the team's projects in these statuses
  project?(slug: string): Promise<ProjectState | null>;            // one, whatever its status
  shipped?(projectId: string): Promise<{ key: Key; title: string }[]>;   // its finished work: not a part of a split item, not canceled, not a request
  saveChecklist?(project: ProjectState, body: string): Promise<{ url: string } | null>;   // made, or written over; null on a dry run
  setProjectStatus?(projectId: string, status: string): Promise<void>;   // throws when the tracker has no such status
}
