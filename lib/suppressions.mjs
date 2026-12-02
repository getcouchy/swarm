// The home repository's lint suppressions, per rule (the settings'
// `suppressions`). The sweep reads the suppressions file from the base
// branch each run, for the swarm_eslint_suppressions gauge, and remembers on
// the Agent desk when each rule's total last changed. A rule whose total has
// been above zero and flat for `stallDays`, while pull requests merged with
// the escape label that lets a PR keep a suppressed file's count, gets a line
// on the desk: PRs are stepping around the check that should bring it down.
//
// The file is ESLint's bulk suppressions format:
// { "<file>": { "<rule>": { "count": N } } }.

import { config } from './config.mjs';
import { BASE_BRANCH } from './rules.mjs';

const MARKER = /<!-- swarm-suppressions: (.*?) -->/s;
const DAY = 24 * 3600 * 1000;

/** Each rule's total over every file, { [rule]: N }. Throws on a file that isn't the format. */
export function sumSuppressions(text) {
  const files = JSON.parse(text);
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('not an object of files');
  const totals = {};
  for (const rules of Object.values(files)) {
    for (const [rule, entry] of Object.entries(rules ?? {})) {
      const count = Number(entry?.count);
      if (!Number.isFinite(count)) throw new Error(`no count for ${rule}`);
      totals[rule] = (totals[rule] ?? 0) + count;
    }
  }
  return totals;
}

/** What the last run recorded, { head, totals, since: { [rule]: iso } }, or null (none yet, or broken by hand). */
export function readSuppressions(stored) {
  try {
    const v = JSON.parse(MARKER.exec(stored ?? '')[1]);
    if (!v || typeof v !== 'object' || typeof v.since !== 'object' || !v.since) return null;
    return { head: v.head ?? null, totals: v.totals ?? null, since: { ...v.since } };
  } catch {
    return null;
  }
}

/** The desk's marker for a run's record; none when there is nothing to keep. */
export const suppressionsMarkers = (record) => (record ? [`<!-- swarm-suppressions: ${JSON.stringify(record)} -->`] : []);

/** The desk line for a rule that stalls. */
export const stallLine = (s) => `\`${s.rule}\`: ${s.total} suppressions, flat since ${s.since.slice(0, 10)}`;

/** The desk's section for the rules that stall; none without one. */
export function stallSection(stalls, { escapeLabel = config.suppressions?.escapeLabel, days = config.suppressions?.stallDays } = {}) {
  if (!stalls?.length) return [];
  return [
    '### Lint suppressions that stall',
    '',
    `Flat for ${days} days or more, while pull requests merged with \`${escapeLabel}\`.`,
    '',
    ...stalls.map((s) => `- ${stallLine(s)}`),
    '',
  ];
}

/**
 * One run's look at the suppressions. `stored`: the desk's state from the
 * last run. Returns { totals, record, stalls, lines }: this run's totals for
 * the gauge (null when there is no file, or it couldn't be read), the record
 * to keep on the desk, the rules that stall, and what to log. A failing
 * request costs a logged line and never throws: the sweep's own work stands.
 */
export async function trackSuppressions(gh, {
  stored = '', now = Date.now(), file = config.suppressions?.file, escapeLabel = config.suppressions?.escapeLabel,
  stallDays = config.suppressions?.stallDays ?? 21, branch = BASE_BRANCH,
}) {
  const none = { totals: null, record: null, stalls: [], lines: [] };
  if (!file || !gh.fileText) return none;
  const lines = [];
  const prev = readSuppressions(stored) ?? { head: null, totals: null, since: {} };
  let head = null;
  try {
    head = await gh.branchHead(branch);
  } catch (e) {
    lines.push(`could not read the head of ${branch}: ${e.message}`);
  }
  let totals;
  if (head && head === prev.head && prev.totals) {
    totals = prev.totals; // nothing merged since the last run
  } else {
    try {
      const text = await gh.fileText(file, head ?? branch);
      totals = text === null ? null : sumSuppressions(text);
    } catch (e) {
      lines.push(`could not read ${file}: ${e.message}`);
      // Keep what the last run knew, and its head, so the next run reads it again.
      return { ...none, record: prev.totals ? prev : null, lines };
    }
  }
  if (!totals) return { ...none, lines }; // no file: nothing to report or remember

  const at = new Date(now).toISOString();
  const since = {};
  for (const [rule, total] of Object.entries(totals)) {
    since[rule] = prev.totals?.[rule] === total && prev.since[rule] ? prev.since[rule] : at;
  }
  const record = { head, totals, since };

  const flat = Object.entries(totals)
    .filter(([rule, total]) => total > 0 && now - Date.parse(since[rule]) >= stallDays * DAY)
    .map(([rule, total]) => ({ rule, total, since: since[rule] }));
  let stalls = [];
  if (flat.length && escapeLabel) {
    const from = new Date(now - stallDays * DAY).toISOString();
    try {
      // A flat count with no labelled merge means nobody touched those files, which costs nothing.
      if ((await gh.countMerged({ label: escapeLabel, since: from })) > 0) stalls = flat;
    } catch (e) {
      lines.push(`could not search for merges labelled ${escapeLabel}: ${e.message}`);
    }
  }
  for (const s of stalls) lines.push(stallLine(s));
  return { totals, record, stalls, lines };
}
