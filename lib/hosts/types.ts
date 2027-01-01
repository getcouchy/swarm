// What a code host holds, in the swarm's own types (docs/specs/2026-11-30-typescript.md,
// "Code hosts"). They keep GitHub's names (head.sha, created_at, conclusion) because the
// rules read those; another host's adapter maps its data into them. Step 3 adds CodeHost,
// the interface an adapter implements.

export interface Label { name: string }
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/** A pull request. */
export interface PullRequest {
  number: number;
  title: string;
  body: string | null;
  draft: boolean;
  labels: Label[];
  user: { login: string };
  head: { ref: string; sha: string };
  base: { ref: string };
  auto_merge: { merge_method: MergeMethod } | null;
  created_at: string;
  merged_at: string | null;
  merge_commit_sha?: string | null;
  mergeable_state?: string | null;  // read alone (pull), not in a list: `behind`, `dirty` (a conflict), `blocked`, `clean`, `unknown`…
  state: 'open' | 'closed';
  html_url: string;
}

/**
 * An issue or pull request as the host's issue list has it: a PR carries `pull_request`.
 * The swarm's work items aren't these. It stays a GitHub name until a second host needs another way to say it.
 */
export interface HostIssue {
  number: number;
  title: string;
  body: string | null;
  labels: Label[];
  state: 'open' | 'closed';
  pull_request?: { url: string };
  draft?: boolean;                  // a pull request's, as the issue list has it too
  created_at: string;
  html_url: string;
}

export interface Review {
  id: number;
  user: { login: string } | null;   // null for a deleted account
  body: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  submitted_at: string;
  commit_id: string;
}

export interface CheckRun {
  name: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: 'success' | 'failure' | 'neutral' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required' | 'stale' | null;
  completed_at?: string | null;
}

/** A file a comparison says changed: `sha` is its content at the head, `patch` its diff where the host gives one (not for a binary or very large file). */
export interface ChangedFile { filename: string; status: string; sha?: string | null; previous_filename?: string; patch?: string }

export interface Commit { sha: string; parents: { sha: string }[]; commit: { committer: { date: string } } }

export interface CommitStatus {
  state: 'success' | 'failure' | 'pending' | 'error';
  context: string;
  description: string;
  target_url?: string;
}

/** A status as the host lists it: who posted it, too. */
export interface PostedStatus extends CommitStatus { creator?: { login: string } | null }

/** A comment on an issue or pull request, as the host has it. */
export interface HostComment { id: number; body: string; user: { login: string } | null; created_at: string }

/** An event on an issue or pull request: a label put on or taken off. */
export interface HostEvent { event: string; label?: { name: string }; created_at: string; actor?: { login: string } | null }

/**
 * One repository on a code host: the interface a host's adapter implements. GitHub's is
 * client() in lib/hosts/github/client.ts, picked by HOSTS (hosts/index.ts). It speaks GitHub's REST nouns
 * where the code already does; another host maps into them.
 */
export interface CodeHost {
  readonly repo: string;
  readonly dryRun: boolean;
  rateLimitRemaining(): number | null;
  // Pull requests
  openPulls(): Promise<PullRequest[]>;
  closedPulls(): Promise<PullRequest[]>;
  /** The closed pull requests from this repository's `branch` into the base branch, merged or not, the newest 100: however long ago, and whether or not the branch is still there. */
  pullsFrom(branch: string): Promise<PullRequest[]>;
  pull(n: number): Promise<PullRequest>;
  reviews(n: number): Promise<Review[]>;
  /** A verdict approves or requests changes; the host throws with `status` 422 where this account may not (its own PR). */
  createReview(n: number, body: string, verdict?: 'ok' | 'changes'): Promise<unknown>;
  dismissReview(n: number, id: number, message: string): Promise<unknown>;
  checks(sha: string): Promise<CheckRun[]>;
  allChecks(sha: string): Promise<CheckRun[]>;
  commit(sha: string): Promise<Commit>;
  /** The commit at the head of `branch` (the base branch unless told). */
  branchHead(branch?: string): Promise<string>;
  /** A file's text at `ref` (the base branch unless told), or null where it has none. */
  fileText(path: string, ref?: string): Promise<string | null>;
  /** How many pull requests merged here since `since` (ISO) carried `label`. */
  countMerged(query: { label: string; since: string }): Promise<number>;
  /**
   * How `head` stands to `base`. A commit the host doesn't know is a 404. `files`: what `head` changes since the two
   * parted, [] for nothing (commits that change nothing, or only merges of `base`), however many commits it is ahead by.
   * `merge_base_commit`: the newest commit both have.
   */
  compare(base: string, head: string): Promise<{ status: 'ahead' | 'behind' | 'identical' | 'diverged'; ahead_by: number; behind_by: number; files?: ChangedFile[]; merge_base_commit?: { sha: string } }>;
  contains(head: string, base: string): Promise<boolean>;
  /** The names of the branches that start with `prefix`. */
  branches(prefix: string): Promise<string[]>;
  /** A new branch `name` at commit `sha` (projects.ts: a project's branch, made from the base branch). */
  createBranch(name: string, sha: string): Promise<unknown>;
  /** Merge `head` into branch `base` on the host, with `message`: what happened, a conflict included. */
  mergeBranch(base: string, head: string, message: string): Promise<'merged' | 'up to date' | 'conflict'>;
  /** Open a pull request from branch `head` into `base`. */
  createPull(pull: { title: string; head: string; base: string; body: string; draft?: boolean }): Promise<PullRequest>;
  /** Change a pull request: its base is the branch it merges into. */
  editPull(n: number, patch: { base: string }): Promise<unknown>;
  /** A draft pull request marked ready for review. */
  markReady(n: number): Promise<unknown>;
  statuses(sha: string): Promise<PostedStatus[]>;
  setStatus(sha: string, status: CommitStatus): Promise<unknown>;
  requiredChecks(branch?: string): Promise<string[]>;
  enableAutoMerge(n: number, method?: MergeMethod): Promise<unknown>;   // by number: the adapter finds its own id
  disableAutoMerge(n: number): Promise<unknown>;
  /** Merge pull request `n` now, only while its head is still `sha`. The host's own rules still decide: it throws where they, or a newer head, don't let it. */
  mergePull(n: number, sha: string, method?: MergeMethod): Promise<unknown>;
  // Issues and their labels, comments and events: a PR is an issue here too
  openIssues(labels?: string[]): Promise<HostIssue[]>;
  labelled(label: string): Promise<HostIssue[]>;
  issue(n: number): Promise<HostIssue>;
  createIssue(title: string, body: string, labels?: string[]): Promise<HostIssue>;
  editIssue(n: number, patch: { title?: string; body?: string; state?: 'open' | 'closed'; labels?: string[] }): Promise<unknown>;
  blockers(issue: { number: number; body?: string | null }): Promise<string[]>;   // what blocks it, as `#12` or `owner/name#12`
  subIssues(number: number, depth?: number): Promise<number[]>;
  labels(): Promise<{ name: string; color?: string; description?: string | null }[]>;
  ensureLabel(name: string, color: string, description: string): Promise<unknown>;
  renameLabel(name: string, to: string): Promise<unknown>;
  addLabel(n: number, name: string): Promise<unknown>;
  removeLabel(n: number, name: string): Promise<unknown>;
  comments(n: number): Promise<HostComment[]>;
  comment(n: number, body: string): Promise<unknown>;
  editComment(id: number, body: string): Promise<unknown>;
  events(n: number): Promise<HostEvent[]>;
}
