// Branch patterns as GitHub's rulesets write them (fnmatch with paths): `*`
// matches within one path segment, `**/` any number of segments, none
// included, and `?` one character. The settings' `projects.branching.pattern` is one,
// so the pattern in the config can be the same as the ruleset's that protects
// those branches (`project/**/*`). The swarm names a project's branch by
// putting the project's identifier in place of the `**/` and its name, as a
// slug, in place of the `*`: `project/**/*` names
// `project/P-COU-45/wan-lora-pairs-f7a71afe93f7`.

const SEGMENT_CHARS = /^[a-z0-9][a-z0-9*?/._-]*$/;

/** The pattern a setting means: a bare prefix (`project/`) is every branch below it. */
export const normalPattern = (setting: string): string => (setting.endsWith('/') ? `${setting}**/*` : setting);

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

// The branch `pattern` gives a project: its identifier in place of `**/`, its slug in place of `*`.
export const branchName = (pattern: string, identifier: string, slug: string): string => pattern.replace('**/', () => `${identifier}/`).replace('*', () => slug);

/**
 * Why a setting can't be a project branch pattern, or null when it can. It
 * must name each project's branch (one whole-segment `**` for the project's
 * identifier, then one `*` in the last segment for its slug, and no `?`), and
 * the name it gives must match it.
 */
export function whyNotPattern(setting: string): string | null {
  const pattern = normalPattern(setting);
  if (!SEGMENT_CHARS.test(pattern)) return 'only lower-case letters, digits, hyphens, dots, underscores, slashes and wildcards';
  if (/[^/]\*\*|\*\*(?!\/)/.test(pattern)) return '`**` only as a whole segment (`**/`)';
  const parts = pattern.split('**/');
  if (parts.length !== 2) return 'exactly one `**/`, where the project\'s identifier goes';
  if (pattern.includes('?')) return 'no `?`: the swarm has to name each branch from the pattern';
  const last = parts[1]!;
  if (parts[0]!.includes('*') || last.includes('/') || (last.match(/\*/g) ?? []).length !== 1) return 'exactly one `*` besides `**/`, in the last segment, where the project\'s slug goes';
  if (!patternRegex(pattern).test(branchName(pattern, 'P-ABC-1', 'a-name-abc123'))) return 'the branch names it gives must match it';
  return null;
}
