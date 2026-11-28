// The quirks PROTOCOL.md, "Writing a work item", names that a program can
// spot in a title. `create` and `describe` (breakdown.mjs) print what this
// finds, and stop unless the agent passes --keep-title: a heuristic can be
// wrong, and the agent decides. What it can't spot (an end state, a coined
// name, a vague pointer) is left to the reader.
//
// Each quirk is one rule in TITLE_RULES. To add one, add an object with its
// name and a check.

/**
 * @typedef {object} TitleRule
 * @property {string} name The quirk's name in PROTOCOL.md's table, so a review can cite it.
 * @property {(title: string) => string | null} check What to do instead when the
 *   title shows the quirk, else null.
 */

/** Verbs a title starts with: the kinds of change a work item makes. */
const VERBS = new Set(`
  accept add align allow animate approve archive ask assign avoid batch block bring build cache cancel cap center
  change check clarify clean clear close collapse combine compress connect convert copy count cut debounce delete
  deprecate detect disable disconnect document download draw drop duplicate edit enable expand explain export fill
  filter find finish fix flag focus generate give group guard handle hide highlight import improve invite keep label
  let limit link list load lock log lower make mark match measure merge migrate move name notify open pair paste
  pause pin port prevent preview put queue raise read rebuild record redo reduce refactor rename render reorder
  replace report reset resize resolve restore resume retire retry return reuse revert run save schedule scroll
  search send set share shorten show simplify sort speed split start stop support swap sync tag test throttle
  track trim turn undo unblock unlock unpin update upload use validate verify warn wire write
`.trim().split(/\s+/));

const LIMIT = 80;

/** A prefix before ": ", as in "App: …" or "Presentation 43b2c: …". */
const PREFIX = /^([^:]{1,40}):\s/;
const prefixOf = (title) => PREFIX.exec(title)?.[1] ?? null;

/** @type {TitleRule[]} */
export const TITLE_RULES = [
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
      const code = t.match(/`[^`]+`|\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b|\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*/g);
      return code ? `${code.join(', ')}: say it in plain words, unless the work lives only in code.` : null;
    },
  },
  {
    name: 'Clipped clause',
    check: (t) => {
      const clipped = t.match(/\b\w+s none\b/gi);
      return clipped ? `"${clipped.join('", "')}": write the clause in full.` : null;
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
];

/**
 * Each quirk the title shows, as { quirk, why }, in TITLE_RULES' order. Empty
 * for a plain title.
 */
export function titleWarnings(title, rules = TITLE_RULES) {
  const t = (title ?? '').trim();
  return rules.flatMap((rule) => {
    const why = rule.check(t);
    return why ? [{ quirk: rule.name, why }] : [];
  });
}
