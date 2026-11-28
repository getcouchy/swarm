// The quirks PROTOCOL.md, "Writing a work item", names that a program can
// spot in a title. `create` and `describe` (breakdown.mjs) print what this
// finds, and still go ahead: a heuristic can be wrong, and the agent decides.
// What it can't spot (an end state, a coined name, a vague pointer) is left to
// the reader.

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

/**
 * Each quirk the title shows, as { quirk, why }: `quirk` is the name in
 * PROTOCOL.md's table, so a review can cite it. Empty for a plain title.
 */
export function titleWarnings(title) {
  const t = (title ?? '').trim();
  const found = [];
  const add = (quirk, why) => found.push({ quirk, why });

  const prefix = /^([^:]{1,40}):\s/.exec(t);
  if (prefix && /\d/.test(prefix[1])) add('Package number', `"${prefix[1]}:" numbers a package; name the parent and design entry in the description instead.`);
  else if (prefix || /\s›\s/.test(t)) add('Breadcrumb prefix', 'Leave area and platform to the labels; name the screen inside the sentence when it matters.');

  const codes = t.match(/\b[A-Z]{1,2}\d{1,3}[a-z]?\b/g);
  if (codes) add('Spec code', `${codes.join(', ')}: cite the rule in Acceptance, with what it says.`);

  const code = t.match(/`[^`]+`|\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b|\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*/g);
  if (code) add('Code name', `${code.join(', ')}: say it in plain words, unless the work lives only in code.`);

  const clipped = t.match(/\b\w+s none\b/gi);
  if (clipped) add('Clipped clause', `"${clipped.join('", "')}": write the clause in full.`);

  const first = t.replace(/^[^:]{1,40}:\s/, '').split(/\s+/)[0]?.toLowerCase().replace(/[^a-z-]/g, '') ?? '';
  if (!VERBS.has(first)) add('Fragment', `"${first || t}" isn't a verb like Fix, Add, Show or Let: start with the verb for the change (ignore this if it is one).`);

  if (t.length > LIMIT) add('Too long', `${t.length} characters; the list cuts it near 70.`);
  return found;
}
