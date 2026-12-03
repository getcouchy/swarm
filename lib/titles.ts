// The quirks PROTOCOL.md, "Writing a work item", names that a program can
// spot in a title. `create` and `describe` (breakdown.ts) print what this
// finds, and stop unless the agent passes --keep-title: a heuristic can be
// wrong, and the agent decides. What it can't spot (an end state, a coined
// name, a vague pointer) is left to the reader.
//
// Each quirk is one rule in TITLE_RULES. To add one, add an object with its
// name and a check.

/** One quirk a title can show: its name, and what to do about it when the title shows it. */
export interface TitleRule {
  /** The quirk's name in PROTOCOL.md's table, so a review can cite it. */
  name: string;
  /** What to do instead when the title shows the quirk, else null. */
  check(t: string): string | null;
}

/** Verbs a title starts with: the kinds of change a work item makes. */
const INITIAL_VERBS = new Set(`
  accept add align allow animate approve archive ask assign avoid batch block bring build cache cancel cap center
  change check clarify clean clear close collapse combine compress connect convert copy count cut debounce defer delete
  deprecate detect disable disconnect display document download draw drop duplicate edit enable expand explain export fill
  filter find finish fix flag focus generate give group guard handle hide highlight import improve invite keep label
  let limit link list load lock log lower make mark match measure merge migrate move name notify open pair paste
  pause pin port prevent preview put queue raise read rebuild record redo reduce refactor rename render reorder
  replace report reset resize resolve restore resume retire retry return reuse revert run save schedule scroll
  search send set share shorten show simplify sort speed split start stop support swap sync tag test throttle
  track trim turn undo unblock unlock unpin update upload use validate verify warn wire write
`.trim().split(/\s+/));

const ADDITIONAL_VERBS = new Set(`
    enforce exclude expose extract ignore include inline mount normalize omit parse persist reject reload remove sanitize scope store strip throw truncate unmount upgrade wait wrap
`.trim().split(/\s+/));

const VERBS = new Set([...INITIAL_VERBS, ...ADDITIONAL_VERBS]);

/** Platform names that look like camelCase; Code name only matches words that start lower-case. */
const CODE_NAME_ALLOWLIST = new Set(['iOS', 'iPadOS', 'macOS', 'tvOS', 'watchOS', 'visionOS']);

/** Verbs that read as a symptom when a noun comes before them: "Cache fails", "Update breaks". */
const SYMPTOMS = new Set(`
  breaks crashes disappears ends errors fails flickers freezes hangs jumps leaks loses misses overflows resets stalls stops
`.trim().split(/\s+/));

/** Verbs that take a symptom as their object: "Fix crashes", "Prevent hangs". */
const SYMPTOM_FIXERS = new Set('avoid count detect find fix handle hide ignore log measure prevent reduce stop track'.split(' '));

const LIMIT = 80;

/** A prefix before ": ", as in "App: …" or "Presentation 43b2c: …". */
const PREFIX = /^([^:]{1,40}):\s/;
const prefixOf = (title: string) => PREFIX.exec(title)?.[1] ?? null;

export const TITLE_RULES: TitleRule[] = [
  {
    name: 'Literary negation',
    check: (t) => {
      const withoutParens = t.replace(/\([^)]*\)/g, '');
      const neg = withoutParens.match(/(?<![-\w])(?:no|none|neither|nor)(?![-\w])/gi);
      return neg ? `"${neg.join('", "')}": use standard negation ("do not", "without") instead of literary phrasing.` : null;
    },
  },
  {
    name: 'Dramatic contrast',
    check: (t) => {
      // Catches "X, not Y" or em-dash/semicolon rhetorical pauses
      const contrast = t.match(/,\s+not\b|[—;]/g);
      return contrast ? 'State what the change does directly instead of contrasting what it is not.' : null;
    },
  },
  {
    name: 'Poetic verb',
    check: (t) => {
      // Verbs Claude borrows from literature/exceptions instead of plain UI/code terms
      const poetic = t.match(/\b(?:raise[sd]|front(?:s|ed|ing)?|honor[sd]?|quiet(?:s|ed|ing)?|tame[sd]?|plug(?:s|ged|ging)?)\b/gi);
      return poetic ? `"${poetic.join('", "')}": use a plain UI or code verb (show, select, respect, silence, cap, close).` : null;
    },
  },
  {
    name: 'Trailing period',
    check: (t) => (t.endsWith('.') ? 'Drop the trailing period.' : null),
  },
  {
    name: 'Package number',
    check: (t) => {
      const p = prefixOf(t);
      return p && /\d/.test(p) ? `"${p}:" numbers a package; name the parent and design entry in the description instead.` : null;
    },
  },
  {
    name: 'Breadcrumb prefix',
    check: (t) => {
      const p = prefixOf(t);
      if (p && /\d/.test(p)) return null; // a Package number, above
      return p || /\s›\s/.test(t) ? 'Leave area and platform to the labels; name the screen inside the sentence when it matters.' : null;
    },
  },
  {
    name: 'Spec code',
    check: (t) => {
      const codes = t.match(/\b[A-Z]{1,2}\d{1,3}[a-z]?\b/g);
      return codes ? `${codes.join(', ')}: cite the rule in Acceptance, with what it says.` : null;
    },
  },
  {
    name: 'Code name',
    check: (t) => {
      const matches = t.match(/`[^`]+`|\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b|\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*/g) ?? [];
      const code = matches.filter((m) => !CODE_NAME_ALLOWLIST.has(m));
      return code.length > 0
        ? `${code.join(', ')}: say it in plain words, unless the work lives only in code.`
        : null;
    },
  },
  {
    name: 'Fragment',
    check: (t) => {
      const first = t.replace(PREFIX, '').split(/\s+/)[0]?.toLowerCase().replace(/[^a-z-]/g, '') ?? '';
      return VERBS.has(first) ? null
        : `"${first || t}" isn't a verb like Fix, Add, Show or Let: start with the verb for the change (ignore this if it is one).`;
    },
  },
  {
    name: 'Too long',
    check: (t) => (t.length > LIMIT ? `${t.length} characters; the list cuts it near 70.` : null),
  },
  {
    name: 'Noun-subject sentence',
    check: (t) => {
      const words = t.replace(PREFIX, '').trim().split(/\s+/);
      // e.g. "Cache fails...", "Update breaks...", "Support ends..."
      const [first = '', second = ''] = words.map((w) => w.toLowerCase());
      if (SYMPTOMS.has(second) && !SYMPTOM_FIXERS.has(first)) {
        return `"${words[0]} ${words[1]}": looks like a symptom description rather than an imperative action.`;
      }
      return null;
    },
  },
];

/**
 * Each quirk the title shows, as { quirk, why }, in TITLE_RULES' order. Empty
 * for a plain title.
 */
export function titleWarnings(title: string | null | undefined, rules: TitleRule[] = TITLE_RULES): { quirk: string; why: string }[] {
  const t = (title ?? '').trim();
  return rules.flatMap((rule) => {
    const why = rule.check(t);
    return why ? [{ quirk: rule.name, why }] : [];
  });
}
