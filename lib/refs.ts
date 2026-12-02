// How the tools name things: a repository, a work item, a pull request, and a
// ref that is either of the last two (docs/specs/2026-11-30-typescript.md,
// "Names and references"). The code tells a work item from a pull request by
// the shape of its ref, so each call says which it takes.

/** owner/name. */
export type RepoName = `${string}/${string}`;

/** A work item's key: ABC-12, or a moved item's old key. The regex in isKey is the real check. */
export type Key = `${string}-${number}`;

/** A pull request's number in its repository. */
export type PullNumber = number;

/** What a command line, a candidate or a lock names: a work item or a pull request. */
export type Ref = Key | PullNumber;

const KEY = /^([A-Z][A-Z0-9]*)-(\d+)$/;

/** Whether `ref` names a work item (`ABC-12`, or a moved item's old key) rather than a pull request number. */
export const isKey = (ref: unknown): ref is Key => typeof ref === 'string' && KEY.test(ref);
