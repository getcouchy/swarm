// What the tests drive a tick with (step 5 of docs/specs/2026-11-30-typescript.md):
// a Runner from the context they write, a role's name for its Role, and the
// one-repository answers they were written against (nextIn, firstJob, and
// mayContinue's object form), made from the loop's pieces. The assertions that
// use these stay as they were: they are what says the move changed nothing.
// node --test runs this file too; it has no tests of its own.

import { config } from '../lib/config.ts';
import { rolesFrom } from '../lib/roles/index.ts';
import { begin, mayContinue as clock } from '../lib/roles/tick.ts';
import { snapshot } from '../lib/snapshot.ts';
import { run as runOf } from '../lib/commands.ts';
import type { Untyped } from './untyped.ts';

/** A role as the settings have it now (a test that adds a role or a function sees it), with the times a test gives. */
export function roleNamed(name: string = 'general', { ceiling, minutes }: { ceiling?: number; minutes?: number } = {}) {
  const env = { ...(ceiling ? { AGENT_TICK_CEILING: String(ceiling) } : {}), ...(minutes ? { AGENT_TICK_MINUTES: String(minutes) } : {}) };
  const role = rolesFrom(config, env).get(name);
  if (!role) throw new Error(`no such role: ${name}`);
  return role;
}

/** A Runner from what a test writes: the role by its name, the times beside it, the rest as given. */
export const runnerOf = ({ role, ceiling, minutes, can = new Set(), entry = 'agent.mjs', ...rest }: Untyped): Untyped =>
  ({ ...rest, can, entry, role: roleNamed(role, { ceiling, minutes }) });

/** commands.ts's run(), with its context written as the tests write it. */
export const run = (cmd: string, args: string[], ctx: Untyped): Promise<Untyped> => runOf(cmd, args, runnerOf(ctx));

/** role.choose() over these clients, with its options written as the tests write them. */
export const nextAcross = (clients: Untyped[], { role, can = new Set(), wrote = new Map(), skip = new Set(), doClaim = true, ...opts }: Untyped = {}): Promise<Untyped> =>
  roleNamed(role).choose(clients.map((c) => snapshot(c)), { can, wrote, skip, doClaim, ...opts });

/**
 * The job in one repository, as nextIn() gave it before step 5: role.choose()
 * over that repository alone, its job without the `repo` it adds, and an idle
 * answer as that repository's part (why, and what it skipped).
 */
export async function next(client: Untyped, { wrote, ...opts }: Untyped = {}): Promise<Untyped> {
  const out = await nextAcross([client], { ...opts, wrote: new Map(wrote ? [[client.repo, wrote]] : []) });
  if (out.job !== 'none') {
    const { repo, ...job } = out;
    return job;
  }
  const [one] = out.repos ?? [];
  return one ? { job: 'none', why: one.why, skipped: one.skipped } : out;
}

/** The first job of a tick, given what the preflight found: next's, as the loop's begin() makes it. */
export const firstJob = async (clients: Untyped[], checkout: Untyped, { doClaim = true, ...opts }: Untyped = {}): Promise<Untyped> =>
  (await begin(runnerOf({ ...opts, clients }), checkout, { look: !doClaim })).out.job;

/** mayContinue() as the tests write it: one object, with the defaults it had. */
export const mayContinue = ({ startedAt, now = Date.now(), minutes = 20, ceiling = 45 }: Untyped) => clock(startedAt, { minutes, ceiling }, now);
