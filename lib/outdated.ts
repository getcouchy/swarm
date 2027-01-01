// Whether a pull request has changed since its `ok` (PROTOCOL.md, "Merging"):
// a verdict is for what its reviewer read, and a push after it can put anything
// on the head. So the latest `ok` of each function counts only while the PR
// changes what it changed then. The rules (rules.ts) read `outdated` on a
// review; this sets it, from what the host says of the two commits.
//
// What is compared is what the PR changes against the branch it merges into,
// at the commit the verdict was given on and at the head: the same files, each
// changed the same way. Merging that branch in, a rebase onto it and a commit
// that is later reverted all leave it the same, and the `ok` stands. Anything
// else, a conflict resolved by editing included, changes it. Where it can't be
// told, the `ok` doesn't count: a review asked for twice costs less than a
// change nobody read.

import { BASE_BRANCH, isReviewable, lastVerdictReview, reviewVerdict, verdictFunctions } from './rules.ts';
import type { Pull, ReviewLike } from './rules.ts';
import type { CodeHost } from './hosts/types.ts';

/** GitHub lists at most this many files in a comparison: a list this long may be cut short. */
const MOST_FILES = 300;

type Reads = Pick<CodeHost, 'compare' | 'commit'>;

/**
 * What `sha` changes against `base`, as text two commits share when they change the same: each file's name,
 * how it changed, and its diff without the hunks' line numbers, which move with the base. A file with no diff
 * (binary, or too large) is told by its content, and only between two commits that left the base at the same
 * commit: its content alone doesn't say what the base's was. Null where it can't be told: a commit the host
 * no longer has (404), or a list that may be cut short.
 */
async function changesAt(gh: Reads, base: string, sha: string): Promise<string | null> {
  let compared;
  try {
    compared = await gh.compare(base, sha);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
  const { files, merge_base_commit: from } = compared;
  if (!files || files.length >= MOST_FILES) return null;
  const lines: string[] = [];
  for (const f of files) {
    const diff = typeof f.patch === 'string' ? `diff ${f.patch.replace(/^@@.*$/gm, '@@')}` : f.sha && from?.sha ? `content ${f.sha} from ${from.sha}` : null;
    if (diff === null) return null;
    lines.push(JSON.stringify([f.filename, f.status, f.previous_filename ?? '', diff]));
  }
  return lines.sort().join('\n');
}

/**
 * `reviews`, with `outdated` on the latest `ok` of each function when the pull request has changed since
 * it was given. An `ok` on the head costs no request; one on another commit costs two comparisons. A
 * verdict left in a comment has no commit: it is outdated once the head commit is newer than it, the
 * same reading of "pushed since" the rules have for a `changes` (rules.ts, needsReview). Only a PR the
 * gate holds is looked at.
 */
export async function markOutdated<R extends ReviewLike>(gh: Reads, pr: Pull & { head: { sha: string }; draft?: boolean }, reviews: R[]): Promise<R[]> {
  if (!isReviewable(pr)) return reviews;
  const base = pr.base?.ref ?? BASE_BRANCH;
  const head = pr.head.sha;
  const changes = new Map<string, Promise<string | null>>();
  const changesOf = (sha: string) => {
    if (!changes.has(sha)) changes.set(sha, changesAt(gh, base, sha));
    return changes.get(sha)!;
  };
  const outdated = new Set<R>();
  for (const fn of verdictFunctions(pr, reviews)) {
    const r = lastVerdictReview(pr, reviews, fn);
    if (!r || reviewVerdict(r, fn) !== 'ok' || outdated.has(r)) continue;
    if (!r.commit_id) {
      if ((await gh.commit(head)).commit.committer.date > r.submitted_at) outdated.add(r);
    } else if (r.commit_id !== head) {
      const [then, now] = await Promise.all([changesOf(r.commit_id), changesOf(head)]);
      if (then === null || now === null || then !== now) outdated.add(r);
    }
  }
  return outdated.size ? reviews.map((r) => (outdated.has(r) ? { ...r, outdated: true } : r)) : reviews;
}
