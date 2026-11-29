// The engine: runs a role (docs/specs/2026-11-29-roles-and-functions.md, "The
// engine"). A role is its functions in order. The engine asks each function
// for its candidates, in order, and offers the first that can be taken,
// claiming its lock when the function locks; it knows no function by name.
//
// Over several repositories, each function comes before the next whatever the
// repository: of each repository's first candidate, the one with the highest
// weight, the earlier repository on a tie.

import { FUNCTIONS } from './functions/index.mjs';
import { claim } from './locks.mjs';
import { snapshot } from './snapshot.mjs';

/**
 * The roles a tick runs as (PROTOCOL.md, "Roles"): `general` does every step;
 * a `builder` only builds what is in focus, fixes and merges only PRs in
 * focus, and reviews nothing; `pm` breaks work down and `architect` writes
 * technical designs, and neither builds. A run handed one work item (a bug
 * report) is not a role yet: it is a builder's rules for that item alone, and
 * its runner's to scope.
 */
export const ROLE_TABLE = {
  general: { functions: ['fix', 'auto-merge', 'review', 'resume', 'start'] },
  builder: { functions: ['fix', 'auto-merge', 'resume', 'start'], scope: 'focus' },
  pm: { functions: ['breakdown'] },
  architect: { functions: ['tech-design'] },
};

/** A role's functions, in order, and its scope. Throws for a role that isn't one. */
export function roleFunctions(role = 'general') {
  const r = ROLE_TABLE[role];
  if (!r) throw new Error(`no such role: ${role}`);
  return { functions: r.functions.map((name) => FUNCTIONS[name]), scope: r.scope ?? 'all' };
}

/** Why there is nothing to do: what the last of the role's functions that says, says. */
const idleOf = (functions, ctx) => functions.findLast((f) => f.idle)?.idle(ctx) ?? 'nothing to do';
const skippedOf = (candidates) => candidates.filter((c) => c.why !== null).map((c) => ({ issue: c.ref, why: c.why }));
const ctxFor = (view, { me, can = new Set(), wrote = new Set(), skip = new Set() }, scope) => ({ me, can, wrote, skip, scope, repo: view.repo });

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
    const job = await fn.offer(c, view, ctx);
    return { job: won ? { ...job, claimed: true } : job };
  }
  return { skipped: skippedOf(candidates) };
}

/**
 * The job a role's tick does next in one repository. opts: { me, can (Set),
 * doClaim (false to only look), wrote (Set of PR numbers this session opened
 * or pushed to), skip (Set of what it passed over: keys and 'owner/name#57'),
 * role }. Returns the job, or { job: 'none', why, skipped }.
 */
export async function nextIn(client, { role = 'general', doClaim = true, ...opts }) {
  const view = snapshot(client);
  const { functions, scope } = roleFunctions(role);
  const ctx = ctxFor(view, opts, scope);
  const skipped = [];
  for (const fn of functions) {
    const r = await offerIn(fn, view, ctx, { doClaim, me: opts.me });
    if (r.job) return r.job;
    skipped.push(...r.skipped);
  }
  return { job: 'none', why: idleOf(functions, ctx), skipped };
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
export async function nextAcross(given, { role = 'general', doClaim = true, wrote = new Map(), onClaim, ...opts }) {
  const { functions, scope } = roleFunctions(role);
  let views = given.map(snapshot);
  for (let attempt = 0; attempt < 3; attempt++, views = views.map((v) => v.fresh())) {
    const unreadable = new Map(); // repo -> why
    const skipped = new Map(views.map((v) => [v.repo, []]));
    let found = null;
    for (const fn of functions) {
      let best = null;
      for (const view of views) {
        if (unreadable.has(view.repo)) continue;
        const ctx = ctxFor(view, { ...opts, wrote: wrote.get(view.repo) ?? new Set() }, scope);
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
    if (!found) {
      const idle = views.map((v) => (unreadable.has(v.repo)
        ? { repo: v.repo, why: unreadable.get(v.repo), skipped: undefined }
        : { repo: v.repo, why: idleOf(functions, ctxFor(v, opts, scope)), skipped: skipped.get(v.repo) }));
      return { job: 'none', why: idle.map((i) => `${i.repo}: ${i.why}`).join('; '), repos: idle };
    }
    const { fn, view, ctx, c } = found;
    let claimed = Boolean(c.mine);
    if (doClaim && c.lock != null && !c.mine) {
      if (!(await claim(view, c.lock, opts.me))) continue; // lost the race: look again
      claimed = true;
    }
    const job = await fn.offer(c, view, ctx);
    if (claimed) job.claimed = true;
    if (job.claimed) onClaim?.(view.repo, job);
    return { repo: view.repo, ...job };
  }
  return { job: 'none', why: 'lost three claims in a row to other agents' };
}
