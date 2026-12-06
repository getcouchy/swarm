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

// A work item's key (`ABC-12`, or the key it had in a tracker the work moved
// from) or a GitHub number (`#1680`), as a pull request or a description
// writes it. Numbers are what PRs opened before the work left GitHub issues,
// and descriptions copied from GitHub, still say.
export const KEY_RE = String.raw`[A-Z][A-Z0-9]*-\d+`;
export const refsIn = (text: string | null | undefined): Ref[] => [...(text ?? '').matchAll(new RegExp(String.raw`#(\d+)|\b(${KEY_RE})\b`, 'g'))].map((m) => (m[1] ? Number(m[1]) : m[2]!));

// `[ABC-12](https://…)` reads as `ABC-12`.
export const unlinked = (body: string | null | undefined) => (body ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

/** What a PR body says it closes ("Closes ABC-12", "fixes #3, resolves #4"): keys, and numbers for `#n`. */
export function closingIssues(body: string | null | undefined): Ref[] {
  const out = new Set<Ref>();
  const re = new RegExp(String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+((?:(?:#\d+|${KEY_RE})(?:\s*(?:,|and)\s*)?)+)`, 'gi');
  for (const m of unlinked(body).matchAll(re)) for (const ref of refsIn(m[1]!)) out.add(ref);
  return [...out];
}
