// What one command has read of one repository (docs/specs/2026-11-29-roles-and-functions.md,
// "The snapshot"). A tick's job is chosen from many reads of the same things:
// every open PR's checks, reviews and head commit, the open work items, focus,
// blockers. A snapshot is the client with those reads remembered, so whatever
// reads one of them again in the same command (the next step, the queue a line
// records) is answered from memory instead of asking GitHub or the tracker again.
//
// Writes pass straight through, and so do the reads a claim is decided on
// (`issue`): those must see the tracker as it is now. A snapshot is for reading
// after the command's writes and before its claims, so make one once the
// writes that come first are done (`more` releases its locks first) and take
// `fresh()` to read again after a claim is lost.


const IS = Symbol('snapshot');

// The reads a snapshot remembers, each with the key that tells its calls apart.
const READS = {
  openPulls: () => '',
  closedPulls: () => '',
  pullsFrom: (branch: string) => branch,
  openIssues: (labels: string[] = []) => labels.join('\n'),
  inQA: () => '',
  subIssues: (ref: unknown, depth?: number) => `${ref}|${depth ?? ''}`,
  blockers: (item: { number: unknown }) => String(item.number),
  blocking: (item: { number: unknown }) => String(item.number),
  checks: (sha: string) => sha,
  commit: (sha: string) => sha,
  reviews: (number: unknown) => String(number),
  requiredChecks: (branch?: string) => branch ?? '',
  links: (ref: unknown) => String(ref),
  pull: (number: unknown) => String(number),
} satisfies Record<string, (...args: never[]) => string>;

/** A client with its reads remembered: the client's own methods, and the client itself. */
export type Snapshot<C> = C & { readonly client: C; fresh(): Snapshot<C> };
type Method = (...args: unknown[]) => unknown;

/** Whether `gh` is a snapshot already. */
export const isSnapshot = (gh: unknown): boolean => Boolean((gh as { [IS]?: true } | null | undefined)?.[IS]);

/**
 * The client `gh` with its reads remembered for one command. Every other
 * property and method is the client's own. A snapshot of a snapshot is the
 * same snapshot. `fresh()` is a new one of the same client; `client` is the
 * client itself. `seed` gives what the caller has read already, as the reads
 * with no arguments would answer it ({ openIssues, openPulls, inQA }): the sweep
 * hands over the lists it changes in place, so the functions read them as
 * changed, a dry run included.
 */
export function snapshot<C extends object>(gh: C, seed: { openIssues?: unknown; openPulls?: unknown; inQA?: unknown } = {}): Snapshot<C> {
  if (isSnapshot(gh)) return gh as Snapshot<C>;
  // A snapshot wraps the client's reads by name: here, and only here, its methods are looked up as strings.
  const own = gh as unknown as Record<string, Method | undefined>;
  const s = Object.create(gh) as Record<string | symbol, unknown>;
  const memo = new Map<string, Promise<unknown>>();
  for (const [name, value] of Object.entries(seed)) memo.set(`${name}\n${READS[name as 'openIssues']()}`, Promise.resolve(value));
  for (const [name, read] of Object.entries(READS)) {
    const method = own[name];
    if (typeof method !== 'function') continue; // an optional read the client lacks stays missing
    const key = read as unknown as (...args: unknown[]) => string;
    s[name] = (...args: unknown[]) => {
      const k = `${name}\n${key(...args)}`;
      if (!memo.has(k)) {
        const p = Promise.resolve(method.apply(gh, args));
        memo.set(k, p);
        p.catch(() => memo.delete(k)); // a read that failed is asked again
      }
      return memo.get(k);
    };
  }
  Object.defineProperty(s, IS, { value: true });
  s.client = gh;
  s.fresh = () => snapshot(gh);
  return s as unknown as Snapshot<C>;
}
