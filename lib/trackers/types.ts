// A work item and the interface a tracker's adapter implements
// (docs/specs/2026-11-30-typescript.md, "Work items and the provider"). Linear
// is the one adapter, lib/linear.ts until step 6 moves it under trackers/.

import type { Key, RepoName } from '../refs.ts';
/** Where a work item is. `qa` is its own stage whatever the tracker calls it: its PR has merged. */
export const STAGES = ['backlog', 'unstarted', 'started', 'needs-human', 'qa', 'completed', 'cancelled'] as const;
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
  labels: { name: string; retired?: true }[];
  stage: Stage;
  state: 'open' | 'closed';
  priority: Priority;
  repo: string;                // owner/name
  aliases: (string | number)[]; // what PRs and descriptions may still call it (moved.json): old keys, and an old GitHub issue's number
  parent: string | null;       // the tracker's ids
  project: string | null;
  cycle: string | null;
  sprint: boolean;             // in the team's current cycle
  created_at: string;
  updated_at: string;
  html_url: string;
}

export interface Comment { id: string; body: string; created_at: string; updated_at: string }
export interface Related { key: string; open: boolean }
export interface LabelEvent { event: 'labeled' | 'unlabeled'; label: { name: string }; created_at: string }

export interface NewItem {
  title: string;
  body: string;
  labels?: string[];
  parent?: string | null;
  priority?: Priority | null;
  project?: string | null;
  cycle?: string | null;
}

/** One tracker's API. providerContract (test/linear.test.ts) holds every adapter to it. */
export interface WorkItemProvider {
  readonly name: string;
  readonly repo: string;
  readonly dryRun: boolean;
  owns(key: string): boolean;
  all(): Promise<WorkItem[]>;
  get(key: Key): Promise<WorkItem | null>;          // never cached: claims are decided on it
  seen(key: Key): WorkItem | null;
  addLabel(key: Key, name: string): Promise<void>;  // throws LabelGroupTaken
  removeLabel(key: Key, name: string): Promise<void>;
  setStage(key: Key, stage: Stage): Promise<Stage>;
  comments(key: Key): Promise<Comment[]>;
  comment(key: Key, md: string): Promise<Comment | null>;
  ownsComment(id: string): boolean;
  editComment(id: string, md: string): Promise<void>;
  labelEvents(key: Key): Promise<LabelEvent[]>;
  relations(key: Key): Promise<{ blockedBy: Related[]; blocking: Related[] }>;
  relate(key: Key, kind: 'blocked_by' | 'blocking' | 'relates_to', keys: Key[]): Promise<void>;
  addLink(key: Key, url: string, title: string): Promise<boolean>;
  links(key: Key): Promise<{ url: string; title: string }[]>;
  create(item: NewItem): Promise<WorkItem | null>;   // always in Backlog
  update(key: Key, change: { title?: string; body?: string }): Promise<void>;
  attachments(key: Key): Promise<{ id: string; name: string; type: string; size: number | null }[]>;
  attach(key: Key, file: { name: string; type: string; bytes: Uint8Array }): Promise<{ id: string; name: string } | null>;
  attachmentUrl(key: Key, id: string): Promise<string | null>;   // null when the item has no such attachment
  download(url: string): Promise<{ type: string; bytes: Buffer }>;
  webUrl(key: Key): string;
  rateLimitRemaining(): number | null;
  complexityRemaining?(): number | null;
}
