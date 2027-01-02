// The roles a tick runs as (PROTOCOL.md, "Roles"): the settings' `roles`, each
// the functions it runs in order (lib/functions/). With the defaults, `general`
// does every step; a `builder` only builds what is in focus and reviews nothing;
// `pm` breaks work down and `architect` writes technical designs, and neither
// builds. A run handed one work item (a bug report) is not a role yet: it is a
// builder's rules for that item alone, and its runner's to scope.
//
// The roles the settings define (docs/specs/2026-11-30-typescript.md, "Roles"),
// resolved once: each role's functions looked up, its times made final, and
// the settings checked against the functions there are. A role's choose() and
// ready() are in role.ts.

import { config } from '../config.ts';
import { FUNCTIONS } from '../functions/index.ts';
import { PERF, vetoGate } from '../rules.ts';
import { expectsLock, makeRole } from './role.ts';
import type { SwarmFunction } from '../functions/types.ts';
import type { RoleConfig, SwarmConfig, TickTimes } from '../settings.ts';
import type { Roles } from './types.ts';

export type { ChooseOptions, Chosen, Idle, IdleRepo, Role, Roles, SkippedLine } from './types.ts';
export { expectsLock } from './role.ts';

/** The role when AGENT_ROLE is unset. The documents' step numbers come from its order (scripts/render.ts), and the settings must define it. */
export const DEFAULT_ROLE = 'general';
const DEFAULT = DEFAULT_ROLE;

/** The function of that name. resolveRoles() checks every name first. */
const fnOf = (name: string): SwarmFunction => FUNCTIONS[name]!;

/**
 * Every role in `settings`, resolved. Throws unless every role runs only
 * functions that exist, there is a general role, and who keeps auto-merge
 * right (`merge.keptBy`) agrees with them: `ticks` needs a role that runs a
 * function with a `merge` job, and `tools` needs none to. A `focus-first` role
 * may run only functions whose work is in focus or outside it: one that offers
 * the same whatever it is asked for (`unfocused`) would hand it work outside
 * focus before work in focus further down its order. The settings can't
 * check this themselves: which functions exist is code (functions/index.ts).
 * A role's times are its own `tick` over the settings', and the environment's
 * (AGENT_TICK_MINUTES, AGENT_TICK_CEILING) over both.
 */
export function resolveRoles(
  settings: Record<string, RoleConfig>,
  { keptBy, file, env, tick = config.tick }: { keptBy: 'ticks' | 'tools'; file: string | null; env: NodeJS.ProcessEnv; tick?: TickTimes },
): Roles {
  const at = file ?? 'swarm config';
  for (const [role, r] of Object.entries(settings)) {
    const missing = r.functions.filter((name) => !Object.hasOwn(FUNCTIONS, name));
    if (missing.length) throw new Error(`${at}: roles.${role}.functions: no such function ${missing.join(', ')} (there are ${Object.keys(FUNCTIONS).join(', ')})`);
  }
  for (const [role, r] of Object.entries(settings)) {
    const unfocused = r.scope === 'focus-first' ? r.functions.filter((name) => fnOf(name).unfocused) : [];
    if (unfocused.length) throw new Error(`${at}: roles.${role}.scope is focus-first, yet the work of ${unfocused.join(', ')} is neither in focus nor outside it: give it a role of its own, or set the scope to all`);
  }
  const merging = Object.entries(settings).filter(([, r]) => r.functions.some((name) => (fnOf(name).jobs as readonly string[]).includes('merge'))).map(([role]) => role);
  if (keptBy === 'tools' && merging.length) throw new Error(`${at}: merge.keptBy is tools, yet ${merging.join(', ')} run auto-merge: take it out of them, or set keptBy to ticks`);
  if (keptBy === 'ticks' && !merging.length) throw new Error(`${at}: merge.keptBy is ticks, yet no role runs auto-merge: put it in one, or set keptBy to tools once the GitHub App may merge`);
  if (!Object.hasOwn(settings, DEFAULT)) throw new Error(`${at}: roles: no ${DEFAULT} role, the one a tick runs when AGENT_ROLE is unset`);

  const fromEnv = { minutes: Number(env.AGENT_TICK_MINUTES) || undefined, ceiling: Number(env.AGENT_TICK_CEILING) || undefined };
  const roles = new Map(Object.entries(settings).map(([name, r]) => {
    const own = { ...tick, ...(r.tick ?? {}) };
    return [name, makeRole(name, r, { minutes: fromEnv.minutes ?? own.minutes, ceiling: fromEnv.ceiling ?? own.ceiling })];
  }));
  // Every function some role runs, each once, in the order the roles name them: a function no role runs flags nothing.
  const inUse = [...new Set([...roles.values()].flatMap((r) => r.functions))];

  return {
    default: roles.get(DEFAULT)!,
    get: (asked) => roles.get(asked) ?? [...roles.values()].find((r) => r.aliases.includes(asked)) ?? null,
    all: () => [...roles.values()],
    functionsInUse: () => inUse,
    gates: () => [...inUse.flatMap((f) => (f.gate ? [f.gate] : [])), vetoGate(PERF)],
    expectsLock: (item) => expectsLock(item, inUse),
  };
}

/** The roles of `cfg` (the settings, by default), with the environment's times. */
export const rolesFrom = (cfg: Pick<SwarmConfig, 'roles' | 'merge' | 'file' | 'tick'> = config, env: NodeJS.ProcessEnv = process.env): Roles =>
  resolveRoles(cfg.roles, { keptBy: cfg.merge.keptBy, file: cfg.file, env, tick: cfg.tick });
