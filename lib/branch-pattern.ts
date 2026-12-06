// Branch patterns as GitHub's rulesets write them (fnmatch with paths): `*`
// matches within one path segment, `**/` any number of segments, none
// included, and `?` one character. The settings' `projectBranches` is one, so
// the pattern in the config can be the same as the ruleset's that protects
// those branches (`project/**/*`). The swarm names a project's branch by
// dropping each `**/` and putting the project's id in place of the one `*`
// left: `project/**/*` and `project/*` both name `project/0d35f3da79c1`.

const SEGMENT_CHARS = /^[a-z0-9][a-z0-9*?/._-]*$/;

/** The pattern a setting means: an older bare prefix (`project/`) is that prefix and `*`. */
export const normalPattern = (setting: string): string => (setting.endsWith('/') ? `${setting}*` : setting);

/** A regular expression that matches exactly the branches `pattern` does. */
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

/** The branch `pattern` gives a project with this id. */
export const branchName = (pattern: string, id: string): string => pattern.split('**/').join('').replace('*', id);

/**
 * Why a setting can't be a project branch pattern, or null when it can. It
 * must name each project's branch (one `*` once each `**` is dropped, and no
 * `?`), and the name it gives must match it.
 */
export function whyNotPattern(setting: string): string | null {
  const pattern = normalPattern(setting);
  if (!SEGMENT_CHARS.test(pattern)) return 'only lower-case letters, digits, hyphens, dots, underscores, slashes and wildcards';
  if (/[^/]\*\*|\*\*(?!\/)/.test(pattern)) return '`**` only as a whole segment (`**/`)';
  const rest = pattern.split('**/').join('');
  if (rest.includes('?')) return 'no `?`: the swarm has to name each branch from the pattern';
  if ((rest.match(/\*/g) ?? []).length !== 1) return 'exactly one `*` besides `**/`, where the project\'s id goes';
  if (!patternRegex(pattern).test(branchName(pattern, 'abc123'))) return 'the branch names it gives must match it';
  return null;
}
