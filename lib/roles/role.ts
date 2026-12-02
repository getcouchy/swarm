// One role: how it chooses a job (docs/specs/2026-11-30-typescript.md, "Roles").
// choose() and ready() are what engine.ts's nextAcross() and readyCounts() were,
// unchanged. A role is its functions in order. choose() asks each function for
// its candidates, in order, and offers the first that can be taken, claiming
// its lock when the function locks; it knows no function by name. Over several
// repositories, each function comes before the next whatever the repository:
// of each repository's first candidate, the one with the highest weight, the
// earlier repository on a tie.

import { FUNCTIONS } from '../functions/index.ts';
import { claim } from '../locks.ts';
import type { Issue, View } from '../client.ts';
import type { Candidate, Ctx, FunctionName, SwarmFunction, Takeable } from '../functions/types.ts';
import type { Job } from '../functions/jobs.ts';
import type { RepoName } from '../refs.ts';
import type { RoleConfig, Scope, TickTimes } from '../settings.ts';
import type { ChooseOptions, Idle, IdleRepo, Role, SkippedLine } from './types.ts';

/** The function of that name. resolveRoles() checks every name first. */
const fnOf = (name: string): SwarmFunction => FUNCTIONS[name]!;
/** What a lookup the token may not make throws: GitHub's 403 or 404. */
const statusOf = (e: unknown) => (e as { status?: number }).status;

/**
 * Whether a lock on `item` is one some function of `functions` takes it in:
 * one that holds items in its stage and wants this one. A lock anywhere else
 * is on work no tick should be doing yet.
 */
export const expectsLock = (item: Issue, functions: readonly SwarmFunction[]) =>
  functions.some((f) => 'stage' in item && f.holds?.includes(item.stage) && (!f.wants || f.wants(item)));

const skippedOf = (candidates: Candidate[]): SkippedLine[] => candidates.flatMap((c) => (c.why !== null ? [{ issue: c.ref, why: c.why }] : []));
const canTake = (c: Candidate): c is Takeable => c.why === null;
/** Why there is nothing to do: what the last of the role's functions that says, says. */
const idleOf = (functions: readonly SwarmFunction[], ctx: Ctx) => functions.findLast((f) => f.idle)?.idle!(ctx) ?? 'nothing to do';

/**
 * The job for a candidate that can be taken: its own offer, with what only the
 * role adds. The candidate's `lock` goes on the job, so a job carries its lock
 * by construction; `claimed` when the lock was taken now, or was mine already.
 */
async function jobOf(fn: SwarmFunction, c: Takeable, claimed: boolean): Promise<Job> {
  return { ...await c.offer(), function: fn.name, ...(c.lock != null ? { lock: c.lock } : {}), ...(claimed ? { claimed: true as const } : {}) };
}

/** A role from its settings: its functions looked up (resolveRoles() checked them), its times final. */
export function makeRole(name: string, r: RoleConfig, times: TickTimes): Role {
  const functions = r.functions.map(fnOf);
  const scope: Scope = r.scope ?? 'all';
  const ctxFor = (view: { repo: RepoName }, { me, can, wrote, skip }: Omit<ChooseOptions, 'doClaim' | 'onClaim'>): Ctx =>
    ({ me, can, wrote: wrote.get(view.repo) ?? new Set(), skip, scope, repo: view.repo });

  return {
    name,
    aliases: r.aliases ?? [],
    functions,
    scope,
    heartbeat: r.heartbeat !== false,
    times,

    /**
     * The job this role does next across repositories: the one that comes
     * first in its order, wherever it is, with its `repo`. views: one per
     * repository, the home repository (where the desk is) first. A repository
     * this token can't read is skipped and named. A lost claim reads every
     * repository again, three times at most. onClaim(repo, job) is called when
     * the job comes with my lock on it: taken now, or left from an earlier tick
     * and picked back up.
     */
    async choose(given, { doClaim, onClaim, ...opts }) {
      let views = [...given];
      for (let attempt = 0; attempt < 3; attempt++, views = views.map((v) => v.fresh())) {
        const unreadable = new Map<RepoName, string>(); // repo -> why
        const skipped = new Map<RepoName, SkippedLine[]>(views.map((v) => [v.repo, []]));
        type Best = { view: View; ctx: Ctx; c: Takeable };
        let found: (Best & { fn: SwarmFunction }) | null = null;
        for (const fn of functions) {
          let best: Best | null = null;
          for (const view of views) {
            if (unreadable.has(view.repo)) continue;
            const ctx = ctxFor(view, opts);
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
          const idle: IdleRepo[] = views.map((v) => (unreadable.has(v.repo)
            ? { repo: v.repo, why: unreadable.get(v.repo)!, skipped: undefined }
            : { repo: v.repo, why: idleOf(functions, ctxFor(v, opts)), skipped: skipped.get(v.repo) }));
          return { job: 'none', why: idle.map((i) => `${i.repo}: ${i.why}`).join('; '), repos: idle } satisfies Idle;
        }
        const { fn, view, c } = found;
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
    },

    /**
     * How many candidates each of its functions could take now, across the
     * repositories, besides the item of the job offered (`except`: { repo, refs }),
     * for the record of what a run chose from. Read through the snapshots the
     * choice used, so it costs little; a repository this token can't read counts nothing.
     */
    async ready(views, { except = null, ...opts }) {
      const ready: Partial<Record<FunctionName, number>> = {};
      for (const fn of functions) {
        let count = 0;
        for (const view of views) {
          try {
            const candidates = await fn.candidates(view, ctxFor(view, opts));
            const theJob = (c: Candidate) => except?.repo === view.repo && except.refs.includes(c.ref);
            count += candidates.filter((c) => c.why === null && !theJob(c)).length;
          } catch (e) {
            if (statusOf(e) !== 403 && statusOf(e) !== 404) throw e;
          }
        }
        ready[fn.name] = count;
      }
      return ready;
    },
  };
}

