// What a role is (docs/specs/2026-11-30-typescript.md, "Roles"): its functions in
// order, its scope and times, and how it chooses a job. Every role chooses the
// same way today; a second behaviour is a new way to choose, behind this
// interface. resolveRoles() (index.ts) makes them from the settings, once.

import type { Scope, TickTimes } from '../settings.ts';
import type { Issue, View } from '../client.ts';
import type { FunctionName, SwarmFunction } from '../functions/types.ts';
import type { Job } from '../functions/jobs.ts';
import type { Ref, RepoName } from '../refs.ts';

export interface ChooseOptions {
  me: string;
  can: ReadonlySet<string>;
  doClaim: boolean;                                  // false: only look (`next --look`, `more`)
  wrote: ReadonlyMap<RepoName, ReadonlySet<number>>;
  skip: ReadonlySet<string>;                         // keys and owner/name#number
  onClaim?(repo: RepoName, job: Job): void;
}

/** A candidate a role passed over in one repository, and why. */
export interface SkippedLine { issue: Ref; why: string }

/** One repository's answer when nothing could be taken there. */
export interface IdleRepo {
  repo: RepoName;
  why: string;
  skipped: SkippedLine[] | undefined;                // undefined for a repository this token can't read
}

/** No job: why, and each repository's part. `repos` is absent after three lost claims in a row. */
export interface Idle { job: 'none'; why: string; repos?: IdleRepo[] }

/** A job a role chose, in its repository. */
export type Chosen = Job & { repo: RepoName };

export interface Role {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly functions: readonly SwarmFunction[];      // resolved: no name left to look up
  readonly scope: Scope;
  readonly heartbeat: boolean;
  readonly times: TickTimes;                         // final: its own over the settings', the environment's over both

  /** Which job comes next across the repositories, the home one first. The loop (tick.ts) calls it. */
  choose(views: readonly View[], opts: ChooseOptions): Promise<Chosen | Idle>;
  /** How many candidates each of its functions could take now, besides the job's own: an event line's `ready`. */
  ready(
    views: readonly View[],
    opts: Omit<ChooseOptions, 'doClaim' | 'onClaim'> & { except?: { repo: RepoName; refs: Ref[] } | null },
  ): Promise<Partial<Record<FunctionName, number>>>;
}

/** Every role the settings define, resolved and checked once. */
export interface Roles {
  readonly default: Role;                            // general: the role when AGENT_ROLE is unset
  get(nameOrAlias: string): Role | null;
  all(): readonly Role[];
  functionsInUse(): readonly SwarmFunction[];        // what the sweep asks what is overdue
  gates(): readonly NonNullable<SwarmFunction['gate']>[];
  /** Whether a lock on `item` is one some function in use takes it in, for the sweep. */
  expectsLock(item: Issue): boolean;
}
