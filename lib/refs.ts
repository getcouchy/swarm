// How the tools name things: a repository, a work item, a pull request, and a
// ref that is either of the last two (docs/specs/2026-11-30-typescript.md,
// "Names and references"). The code tells a work item from a pull request by
// the shape of its ref, so each call says which it takes.

/** owner/name. A string, for the reason Key is one: every name the tools read from settings or a URL would be a cast. */
export type RepoName = string;

/**
 * A work item's key: ABC-12, or a moved item's old key. A string: isKey's regex is the check,
 * and a template type (`${string}-${number}`) would make every key the tools parse from text a cast.
 */
export type Key = string;

/** A pull request's number in its repository. */
export type PullNumber = number;

/** What a command line, a candidate or a lock names: a work item or a pull request. */
export type Ref = Key | PullNumber;

const KEY = /^([A-Z][A-Z0-9]*)-(\d+)$/;

/** Whether `ref` names a work item (`ABC-12`, or a moved item's old key) rather than a pull request number. */
export const isKey = (ref: unknown): ref is Key => typeof ref === 'string' && KEY.test(ref);
