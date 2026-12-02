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
import type { Untyped } from './untyped.ts';
import type { Asked, SwarmFunction, Takeable } from './functions/types.ts';
import type { Scope } from './settings.ts';
import type { Job } from './functions/jobs.ts';

/**
 * Throws unless every role in `roles` (the settings', config.ts) runs only
 * functions that exist, and who keeps auto-merge right (`merge.keptBy`)
 * agrees with them: `ticks` needs a role that runs a function with a `merge`
 * job, and `tools` needs none to. The settings can't check it themselves:
 * which functions exist is code (functions/index.ts).
 */
export function checkRoles(roles: Record<string, { functions: string[] }> = config.roles, { file = config.file, keptBy = config.merge.keptBy }: Untyped = {}) {
  const at = file ?? 'swarm config';
  for (const [role, r] of Object.entries<Untyped>(roles)) {
    const missing = r.functions.filter((name) => !Object.hasOwn(FUNCTIONS, name));
    if (missing.length) throw new Error(`${at}: roles.${role}.functions: no such function ${missing.join(', ')} (there are ${Object.keys(FUNCTIONS).join(', ')})`);
  }
  const merging = Object.entries<Untyped>(roles).filter(([, r]) => r.functions.some((name) => FUNCTIONS[name].jobs.includes('merge'))).map(([role]) => role);
  if (keptBy === 'tools' && merging.length) throw new Error(`${at}: merge.keptBy is tools, yet ${merging.join(', ')} run auto-merge: take it out of them, or set keptBy to ticks`);
  if (keptBy === 'ticks' && !merging.length) throw new Error(`${at}: merge.keptBy is ticks, yet no role runs auto-merge: put it in one, or set keptBy to tools once the GitHub App may merge`);
}

/**
 * Every function some role runs, each once, in the order the roles name
 * them: what the sweep asks what has waited too long. A function no role runs
 * flags nothing, since no tick would do that work.
 */
export function functionsInUse(roles: Record<string, { functions: string[] }> = config.roles) {
  const names = [...new Set(Object.values<Untyped>(roles).flatMap((r) => r.functions))];
  // A name that is no function fails, never drops out: what is left would decide who merges (automerge.ts).
  const missing = names.filter((name) => !Object.hasOwn(FUNCTIONS, name));
  if (missing.length) throw new Error(`roles: no such function ${missing.join(', ')} (there are ${Object.keys(FUNCTIONS).join(', ')})`);
  return names.map((name) => FUNCTIONS[name]);
}

/** The gates of the functions some role runs, for the `reviewed` status (rules.ts, reviewedStatus). */
export const gatesInUse = (functions = functionsInUse()) => functions.filter((f) => f.gate).map((f) => f.gate);

/**
 * Whether a lock on `item` is one some function in use takes it in: one that
 * holds items in its stage and wants this one. A lock anywhere else is on
 * work no tick should be doing yet.
 */
export const lockExpected = (item, functions = functionsInUse()) => functions.some((f) => f.holds?.includes(item.stage) && (!f.wants || f.wants(item)));

/**
 * The scopes a role's functions are asked under, in order. A `focus-first`
 * role asks for the work in focus, and only when none of its functions can
 * take any, in any repository, for the work beyond it: the functions read
 * `beyond` as leave to take what is outside focus (start, resume).
 */
const passesOf = (scope: Scope): Asked[] => (scope === 'focus-first' ? ['focus', 'beyond'] : [scope]);

/** A role's functions, in order, and its scope; under its name or an alias. Throws for a role that isn't one. */
export function roleFunctions(asked = 'general') {
  const role = roleOf(asked);
  if (!role) throw new Error(`no such role: ${asked}`);
  const r = config.roles[role];
  return {
    functions: r.functions.map((name) => {
      if (!Object.hasOwn(FUNCTIONS, name)) throw new Error(`roles.${role}: no such function ${name}`);
      return FUNCTIONS[name];
    }),
    scope: r.scope ?? 'all',
  };
}

/** A role's limit and ceiling in minutes: its own `tick`, else the settings'. The environment's win over both. */
export const tickTimes = (role) => ({ ...config.tick, ...(config.roles[roleOf(role) ?? '']?.tick ?? {}) });

/** Why there is nothing to do: what the last of the role's functions that says, says. */
const idleOf = (functions, ctx) => functions.findLast((f) => f.idle)?.idle(ctx) ?? 'nothing to do';
const skippedOf = (candidates) => candidates.filter((c) => c.why !== null).map((c) => ({ issue: c.ref, why: c.why }));
const ctxFor = (view, { me, can = new Set(), wrote = new Set(), skip = new Set() }: Untyped, scope) => ({ me, can, wrote, skip, scope, repo: view.repo });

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
async function offerIn(fn, view, ctx, { doClaim, me }) {
  const candidates = await fn.candidates(view, ctx);
  for (const c of candidates.filter((x) => x.why === null)) {
    let won = false;
    if (doClaim && c.lock != null && !c.mine) {
      won = await claim(view, c.lock, me);
      if (!won) continue; // another agent got there first
    }
    return { job: await jobOf(fn, c, c.mine || won) };
  }
  return { skipped: skippedOf(candidates) };
}

/**
 * The job a role's tick does next in one repository. opts: { me, can (Set),
 * doClaim (false to only look), wrote (Set of PR numbers this session opened
 * or pushed to), skip (Set of what it passed over: keys and 'owner/name#57'),
 * role }. Returns the job, or { job: 'none', why, skipped }.
 */
export async function nextIn(client, { role = 'general', doClaim = true, ...opts }: Untyped): Promise<Untyped> {
  const view = snapshot(client);
  const { functions, scope } = roleFunctions(role);
  let ctx;
  let skipped;
  for (const pass of passesOf(scope)) {
    ctx = ctxFor(view, opts, pass);
    skipped = []; // a later pass looks at all an earlier one did, and names it again
    for (const fn of functions) {
      const r = await offerIn(fn, view, ctx, { doClaim, me: opts.me });
      if (r.job) return r.job;
      skipped.push(...r.skipped);
    }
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
export async function readyCounts(given, { role = 'general', wrote = new Map(), except = null, ...opts }: Untyped) {
  const { functions, scope } = roleFunctions(role);
  const views = given.map(snapshot);
  let ready: Record<string, number> = {};
  // Counted under the scope the choice was made in: a focus-first role's is beyond focus only when nothing in focus could be taken.
  for (const pass of passesOf(scope)) {
    ready = {};
    let any = false;
    for (const fn of functions) {
      ready[fn.name] = 0;
      for (const view of views) {
        try {
          const candidates = (await fn.candidates(view, ctxFor(view, { ...opts, wrote: wrote.get(view.repo) ?? new Set() }, pass))).filter((c) => c.why === null);
          const theJob = (c) => except?.repo === view.repo && except.refs.includes(c.ref);
          any ||= candidates.length > 0;
          ready[fn.name] += candidates.filter((c) => !theJob(c)).length;
        } catch (e) {
          if (e.status !== 403 && e.status !== 404) throw e;
        }
      }
    }
    if (any) break;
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
export async function nextAcross(given, { role = 'general', doClaim = true, wrote = new Map(), onClaim, ...opts }: Untyped): Promise<Untyped> {
  const { functions, scope } = roleFunctions(role);
  let views = given.map(snapshot);
  for (let attempt = 0; attempt < 3; attempt++, views = views.map((v) => v.fresh())) {
    let unreadable = new Map<string, string>(); // repo -> why
    let skipped = new Map<string, Untyped[]>();
    let found = null;
    let pass;
    // The role's whole order under each scope in turn: work in focus anywhere comes before work beyond it anywhere.
    for (pass of passesOf(scope)) {
      unreadable = new Map();
      skipped = new Map<string, Untyped[]>(views.map((v) => [v.repo, []])); // a later pass looks at all an earlier one did, and names it again
      for (const fn of functions) {
        let best = null;
        for (const view of views) {
          if (unreadable.has(view.repo)) continue;
          const ctx = ctxFor(view, { ...opts, wrote: wrote.get(view.repo) ?? new Set() }, pass);
          let candidates;
          try {
            candidates = await fn.candidates(view, ctx);
          } catch (e) {
            if (e.status !== 403 && e.status !== 404) throw e;
            unreadable.set(view.repo, `can't read it (${e.status})`);
            continue;
          }
          skipped.get(view.repo).push(...skippedOf(candidates));
          const first = candidates.find((c) => c.why === null);
          if (first && (!best || (first.weight ?? 0) > (best.c.weight ?? 0))) best = { view, ctx, c: first };
        }
        if (best) {
          found = { fn, ...best };
          break;
        }
      }
      if (found) break;
    }
    if (!found) {
      const idle = views.map((v) => (unreadable.has(v.repo)
        ? { repo: v.repo, why: unreadable.get(v.repo), skipped: undefined }
        : { repo: v.repo, why: idleOf(functions, ctxFor(v, opts, pass)), skipped: skipped.get(v.repo) }));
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
