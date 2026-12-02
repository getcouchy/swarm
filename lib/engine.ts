// The engine: runs a role (docs/specs/2026-11-29-roles-and-functions.md, "The
// engine"). A role is its functions in order. The engine asks each function
// for its candidates, in order, and offers the first that can be taken,
// claiming its lock when the function locks; it knows no function by name.
//
// Over several repositories, each function comes before the next whatever the
// repository: of each repository's first candidate, the one with the highest
// weight, the earlier repository on a tie.

import { config } from './config.ts';
import { FUNCTIONS } from './functions/index.ts';
import { claim } from './locks.ts';
import { roleOf } from './rules.ts';
import { snapshot } from './snapshot.ts';
import type { Candidate, Ctx, FunctionName, SwarmFunction, Takeable } from './functions/types.ts';
import type { Job } from './functions/jobs.ts';
import type { Client, Issue } from './client.ts';
import type { Ref, RepoName } from './refs.ts';
import type { Scope } from './settings.ts';
import type { Snapshot } from './snapshot.ts';

type Roles = Record<string, { functions: string[] }>;
/** What a tick says of itself when it asks for work. */
export interface Asking { me: string; can?: ReadonlySet<string>; wrote?: ReadonlySet<number>; skip?: ReadonlySet<string> }
/** A candidate `next` passed over, and why. */
export interface SkippedLine { issue: Ref; why: string }
/** What `next` says when there is no job. `repos`: each repository's reason, across several. */
export interface NoJob { job: 'none'; why: string; skipped?: SkippedLine[]; repos?: { repo: RepoName; why: string; skipped: SkippedLine[] | undefined }[] }

/** The function of that name. Each caller checks the name first: one that is no function fails there, with what the settings said. */
const fnOf = (name: string): SwarmFunction => FUNCTIONS[name]!;
/** What a lookup the token may not make throws: GitHub's 403 or 404. */
const statusOf = (e: unknown) => (e as { status?: number }).status;

/**
 * Throws unless every role in `roles` (the settings', config.ts) runs only
 * functions that exist, and who keeps auto-merge right (`merge.keptBy`)
 * agrees with them: `ticks` needs a role that runs a function with a `merge`
 * job, and `tools` needs none to. The settings can't check it themselves:
 * which functions exist is code (functions/index.ts).
 */
export function checkRoles(roles: Roles = config.roles, { file = config.file, keptBy = config.merge.keptBy }: { file?: string | null; keptBy?: 'ticks' | 'tools' } = {}) {
  const at = file ?? 'swarm config';
  for (const [role, r] of Object.entries(roles)) {
    const missing = r.functions.filter((name) => !Object.hasOwn(FUNCTIONS, name));
    if (missing.length) throw new Error(`${at}: roles.${role}.functions: no such function ${missing.join(', ')} (there are ${Object.keys(FUNCTIONS).join(', ')})`);
  }
  const merging = Object.entries(roles).filter(([, r]) => r.functions.some((name) => (fnOf(name).jobs as readonly string[]).includes('merge'))).map(([role]) => role);
  if (keptBy === 'tools' && merging.length) throw new Error(`${at}: merge.keptBy is tools, yet ${merging.join(', ')} run auto-merge: take it out of them, or set keptBy to ticks`);
  if (keptBy === 'ticks' && !merging.length) throw new Error(`${at}: merge.keptBy is ticks, yet no role runs auto-merge: put it in one, or set keptBy to tools once the GitHub App may merge`);
}

/**
 * Every function some role runs, each once, in the order the roles name
 * them: what the sweep asks what has waited too long. A function no role runs
 * flags nothing, since no tick would do that work.
 */
export function functionsInUse(roles: Roles = config.roles): SwarmFunction[] {
  const names = [...new Set(Object.values(roles).flatMap((r) => r.functions))];
  // A name that is no function fails, never drops out: what is left would decide who merges (automerge.ts).
  const missing = names.filter((name) => !Object.hasOwn(FUNCTIONS, name));
  if (missing.length) throw new Error(`roles: no such function ${missing.join(', ')} (there are ${Object.keys(FUNCTIONS).join(', ')})`);
  return names.map(fnOf);
}

/** The gates of the functions some role runs, for the `reviewed` status (rules.ts, reviewedStatus). */
export const gatesInUse = (functions = functionsInUse()) => functions.flatMap((f) => (f.gate ? [f.gate] : []));

/**
 * Whether a lock on `item` is one some function in use takes it in: one that
 * holds items in its stage and wants this one. A lock anywhere else is on
 * work no tick should be doing yet.
 */
export const lockExpected = (item: Issue, functions = functionsInUse()) => functions.some((f) => 'stage' in item && f.holds?.includes(item.stage) && (!f.wants || f.wants(item)));

/** A role's functions, in order, and its scope; under its name or an alias. Throws for a role that isn't one. */
export function roleFunctions(asked = 'general'): { functions: SwarmFunction[]; scope: Scope } {
  const role = roleOf(asked);
  if (!role) throw new Error(`no such role: ${asked}`);
  const r = config.roles[role]!; // roleOf names only roles there are
  return {
    functions: r.functions.map((name) => {
      if (!Object.hasOwn(FUNCTIONS, name)) throw new Error(`roles.${role}: no such function ${name}`);
      return fnOf(name);
    }),
    scope: r.scope ?? 'all',
  };
}

/** A role's limit and ceiling in minutes: its own `tick`, else the settings'. The environment's win over both. */
export const tickTimes = (role: string) => ({ ...config.tick, ...(config.roles[roleOf(role) ?? '']?.tick ?? {}) });

/** Why there is nothing to do: what the last of the role's functions that says, says. */
const idleOf = (functions: SwarmFunction[], ctx: Ctx) => functions.findLast((f) => f.idle)?.idle!(ctx) ?? 'nothing to do';
const skippedOf = (candidates: Candidate[]): SkippedLine[] => candidates.flatMap((c) => (c.why !== null ? [{ issue: c.ref, why: c.why }] : []));
const ctxFor = (view: { repo: RepoName }, { me, can = new Set(), wrote = new Set(), skip = new Set() }: Asking, scope: Scope): Ctx => ({ me, can, wrote, skip, scope, repo: view.repo });
const canTake = (c: Candidate): c is Takeable => c.why === null;

/**
 * The job for a candidate that can be taken: its own offer, with what only the
 * engine adds. The candidate's `lock` goes on the job, so a job carries its lock
 * by construction; `claimed` when the lock was taken now, or was mine already.
 */
async function jobOf(fn: SwarmFunction, c: Takeable, claimed: boolean): Promise<Job> {
  return { ...await c.offer(), function: fn.name, ...(c.lock != null ? { lock: c.lock } : {}), ...(claimed ? { claimed: true as const } : {}) };
}

/**
 * Offer the first job a candidate of `fn` can be taken for, in one repository:
 * claim its lock (when claiming and the function locks), and on losing the
 * race to another agent, the next candidate. Returns { job } or { skipped }.
 */
async function offerIn(fn: SwarmFunction, view: Snapshot<Client>, ctx: Ctx, { doClaim, me }: { doClaim: boolean; me: string }): Promise<{ job: Job; skipped?: undefined } | { job?: undefined; skipped: SkippedLine[] }> {
  const candidates = await fn.candidates(view, ctx);
  for (const c of candidates.filter(canTake)) {
    let won = false;
    if (doClaim && c.lock != null && !c.mine) {
      won = await claim(view, c.lock, me);
      if (!won) continue; // another agent got there first
    }
    return { job: await jobOf(fn, c, Boolean(c.mine) || won) };
  }
  return { skipped: skippedOf(candidates) };
}

/**
 * The job a role's tick does next in one repository. opts: { me, can (Set),
 * doClaim (false to only look), wrote (Set of PR numbers this session opened
 * or pushed to), skip (Set of what it passed over: keys and 'owner/name#57'),
 * role }. Returns the job, or { job: 'none', why, skipped }.
 */
export async function nextIn(client: Client, { role = 'general', doClaim = true, ...opts }: Asking & { role?: string; doClaim?: boolean }): Promise<Job | NoJob> {
  const view = snapshot(client);
  const { functions, scope } = roleFunctions(role);
  const ctx = ctxFor(view, opts, scope);
  const skipped: SkippedLine[] = [];
  for (const fn of functions) {
    const r = await offerIn(fn, view, ctx, { doClaim, me: opts.me });
    if (r.job) return r.job;
    skipped.push(...r.skipped!);
  }
  return { job: 'none', why: idleOf(functions, ctx), skipped };
}

/**
 * How many candidates each of a role's functions could take now, across the
 * repositories, besides the item of the job offered (`except`: { repo, refs }):
 * { fix: 0, review: 2, ... }, for the record of what a run chose from. Read
 * through the snapshots the choice used, so it costs little; a repository this
 * token can't read counts nothing.
 */
export async function readyCounts(
  given: Client[],
  { role = 'general', wrote = new Map(), except = null, ...opts }: Omit<Asking, 'wrote'> & { role?: string; wrote?: Map<RepoName, ReadonlySet<number>>; except?: { repo: RepoName; refs: Ref[] } | null },
): Promise<Partial<Record<FunctionName, number>>> {
  const { functions, scope } = roleFunctions(role);
  const views = given.map((c) => snapshot(c));
  const ready: Partial<Record<FunctionName, number>> = {};
  for (const fn of functions) {
    let count = 0;
    for (const view of views) {
      try {
        const candidates = await fn.candidates(view, ctxFor(view, { ...opts, wrote: wrote.get(view.repo) ?? new Set() }, scope));
        const theJob = (c: Candidate) => except?.repo === view.repo && except.refs.includes(c.ref);
        count += candidates.filter((c) => c.why === null && !theJob(c)).length;
      } catch (e) {
        if (statusOf(e) !== 403 && statusOf(e) !== 404) throw e;
      }
    }
    ready[fn.name] = count;
  }
  return ready;
}

/**
 * The job a role's tick does next across repositories: the one that comes
 * first in the role's order, wherever it is, with its `repo`. clients: one per
 * repository, the home repository (where the desk is) first. opts as for
 * nextIn, with `wrote` a Map of repo -> Set. A repository this token can't
 * read is skipped and named. A lost claim reads every repository again, three
 * times at most. onClaim(repo, job) is called when the job comes with my lock
 * on it: taken now, or left from an earlier tick and picked back up.
 */
export async function nextAcross(
  given: Client[],
  { role = 'general', doClaim = true, wrote = new Map(), onClaim, ...opts }: Omit<Asking, 'wrote'> & {
    role?: string; doClaim?: boolean; wrote?: Map<RepoName, ReadonlySet<number>>; onClaim?: (repo: RepoName, job: Job) => void;
  },
): Promise<(Job & { repo: RepoName }) | NoJob> {
  const { functions, scope } = roleFunctions(role);
  let views = given.map((c) => snapshot(c));
  for (let attempt = 0; attempt < 3; attempt++, views = views.map((v) => v.fresh())) {
    const unreadable = new Map<RepoName, string>(); // repo -> why
    const skipped = new Map<RepoName, SkippedLine[]>(views.map((v) => [v.repo, []]));
    type Best = { view: Snapshot<Client>; ctx: Ctx; c: Takeable };
    let found: (Best & { fn: SwarmFunction }) | null = null;
    for (const fn of functions) {
      let best: Best | null = null;
      for (const view of views) {
        if (unreadable.has(view.repo)) continue;
        const ctx = ctxFor(view, { ...opts, wrote: wrote.get(view.repo) ?? new Set() }, scope);
        let candidates: Candidate[];
        try {
          candidates = await fn.candidates(view, ctx);
        } catch (e) {
          if (statusOf(e) !== 403 && statusOf(e) !== 404) throw e;
          unreadable.set(view.repo, `can't read it (${statusOf(e)})`);
          continue;
        }
        skipped.get(view.repo)!.push(...skippedOf(candidates));
        const first = candidates.find(canTake);
        if (first && (!best || (first.weight ?? 0) > (best.c.weight ?? 0))) best = { view, ctx, c: first };
      }
      if (best) {
        found = { fn, ...best };
        break;
      }
    }
    if (!found) {
      const idle = views.map((v) => (unreadable.has(v.repo)
        ? { repo: v.repo, why: unreadable.get(v.repo)!, skipped: undefined }
        : { repo: v.repo, why: idleOf(functions, ctxFor(v, opts, scope)), skipped: skipped.get(v.repo) }));
      return { job: 'none', why: idle.map((i) => `${i.repo}: ${i.why}`).join('; '), repos: idle };
    }
    const { fn, view, ctx, c } = found;
    let claimed = Boolean(c.mine);
    if (doClaim && c.lock != null && !c.mine) {
      if (!(await claim(view, c.lock, opts.me))) continue; // lost the race: look again
      claimed = true;
    }
    const job = await jobOf(fn, c, claimed);
    if (job.claimed) onClaim?.(view.repo, job);
    return { repo: view.repo, ...job };
  }
  return { job: 'none', why: 'lost three claims in a row to other agents' };
}
