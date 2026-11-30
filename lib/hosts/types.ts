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

export interface Commit { sha: string; commit: { committer: { date: string } } }

export interface CommitStatus {
  state: 'success' | 'failure' | 'pending' | 'error';
  context: string;
  description: string;
  target_url?: string;
}
