// Branch names and pull request text the settings write as templates, with a
// field such as `%{project.id}` or `%{issue.slug}` where the item's own goes.
// A branch template also says which branches are the swarm's: each field is
// one path segment's worth of text, so `project/%{project.id}/%{project.slug}`
// is GitHub's ruleset pattern `project/*/*`, the one to protect them with.

const FIELD = /%\{([^}]*)\}/g;

/** A regular expression that matches exactly the branches a ruleset pattern does (fnmatch with paths: `*`, `**`, `?`). */
export function patternRegex(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]!;
    if (pattern.startsWith('**/', i)) {
      out += '(?:[^/]+/)*';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.\\+^$()|{}[\]]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** The ruleset pattern a branch template names: each field a `*`. */
export const globOf = (template: string): string => template.replace(FIELD, '*').replace(/\*+/g, '*');

/** A template with each field filled from `fields`. A link left with no address is its text alone. */
export const fill = (template: string, fields: Record<string, string>): string =>
  template.replace(FIELD, (whole, field: string) => fields[field] ?? whole).replace(/\[([^\]]*)\]\(\)/g, '$1').trim();

/** Text as a branch name segment: lower case, a hyphen for anything else. */
export const slugify = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/**
 * Why a setting can't be a branch template, or null when it can: a folder of its own first, then only
 * text a branch name may have and the fields in `sample`, `needs` among them, and the names it gives
 * must match the pattern it says it is. `sample` has a value for each field, to try it with.
 */
export function whyNotBranch(setting: string, sample: Record<string, string>, needs: string): string | null {
  const unknown = [...setting.matchAll(FIELD)].find((m) => !(m[1]! in sample));
  if (unknown) return `no such field as ${unknown[0]} (${Object.keys(sample).map((f) => `%{${f}}`).join(', ')})`;
  if (!/^[a-z0-9._/-]*$/.test(setting.replace(FIELD, ''))) return 'only lower-case letters, digits, hyphens, dots, underscores and slashes besides its fields';
  if (!/^[a-z0-9._-]+\//.test(setting)) return 'a folder of its own before any field ("project/")';
  if (!setting.includes(`%{${needs}}`)) return `%{${needs}}, which tells one branch from another`;
  if (!patternRegex(globOf(setting)).test(fill(setting, sample))) return 'the branch names it gives must match it';
  return null;
}
