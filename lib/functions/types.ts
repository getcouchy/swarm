// The function contract (docs/specs/2026-11-30-typescript.md, "Functions"): one kind of
// work behind one interface. A candidate carries its own offer(), so what candidates()
// read stays inside it: no second type parameter, and one function's candidate can't
// reach another's offer. The read-only methods get a ReadView.

import type { Scope } from '../settings.ts';
import type { Pull, ReviewLike } from '../rules.ts';
import type { Issue, ReadView, View } from '../client.ts';
import type { Ref, RepoName } from '../refs.ts';
import type { Stage } from '../trackers/types.ts';
import type { Completion, FunctionCommand } from '../args.ts';
import type { Offer } from './jobs.ts';

export const FUNCTION_NAMES = ['fix', 'resolve', 'auto-merge', 'review', 'resume', 'start', 'breakdown', 'tech-design', 'ui-review', 'validation'] as const;
export type FunctionName = (typeof FUNCTION_NAMES)[number];

/**
 * What a role's functions are asked for at one time: a `focus-first` role's are asked for `focus`,
 * then, when none of them can take any, for `beyond`: the work outside focus too (roles/role.ts, passesOf).
 */
export type Asked = Exclude<Scope, 'focus-first'> | 'beyond';

/** What a role passes every function, for one repository. */
export interface Ctx {
  repo: RepoName;
  me: string;
  can: ReadonlySet<string>;        // AGENT_CAN
  wrote: ReadonlySet<number>;      // PRs of this repository this session opened or pushed to
  skip: ReadonlySet<string>;       // keys and owner/name#number this session passed over
  scope: Asked;
}

interface CandidateBase {
  ref: Ref;
  focus: Ref | null;               // the item in focus that puts it in focus
}

/** Work the function can take now. The role claims `lock`, when there is one, then calls offer(). */
export interface Takeable<TOffer extends Offer = Offer> extends CandidateBase {
  why: null;
  weight?: number;                 // against other repositories' first candidates: higher first
  lock?: Ref;                      // the role claims it, and copies it onto the job
  mine?: boolean;                  // my lock is on it already: picked back up, not claimed again
  /** Builds its job from what candidates() read. Writes nothing. */
  offer(): Promise<TOffer>;
}

/** Work it can't take, and why: `next` lists it as skipped. */
export interface Skipped extends CandidateBase {
  why: string;
}

export type Candidate<TOffer extends Offer = Offer> = Takeable<TOffer> | Skipped;
export const takeable = <T extends Offer>(c: Candidate<T>): c is Takeable<T> => c.why === null;

/** One part of the `reviewed` status. */
export interface Gate { state: 'success' | 'pending' | 'failure'; description: string }

/** The sweep's limits, as sweep() takes them: `claim` in minutes, the rest in hours. */
export interface Limits { claim: number; ready: number; review: number; uiReview: number; fix: number; hold: number; heartbeat: number; [more: string]: number }

/** A line of the sweep's Agent desk. `key` tells one line from another across runs (`review:57`). */
export interface DeskLine {
  section: string;
  key: string;
  line: string;
  number?: Ref;
  agent?: string | null;
  since?: string;
}

/** One kind of work. `TOffer` is the jobs it hands out: `SwarmFunction<ReviewOffer>` hands out review jobs. */
export interface SwarmFunction<TOffer extends Offer = Offer> {
  name: FunctionName;
  summary: string;
  jobs: readonly TOffer['job'][];
  on: 'pull' | 'item';
  locks: boolean;
  passable: boolean;
  queues?: boolean;
  /**
   * Its work is neither in focus nor outside it (merged work has left the queue focus orders), so it
   * offers the same whatever it is asked for. A `focus-first` role can't put focus first among such
   * work, so it may not run one: resolveRoles() refuses (roles/index.ts).
   */
  unfocused?: boolean;
  holds?: readonly Stage[];
  wants?(item: Issue): boolean;
  /** Everything it could act on in one repository: those it can take first, best first, then those it can't and why. */
  candidates(view: ReadView, ctx: Ctx): Promise<Candidate<TOffer>[]>;
  idle?(ctx: Ctx): string;
  /** Its part of the `reviewed` status, or null where it has none. It reads only what the rules read (rules.ts). */
  gate?(pr: Pull, reviews: ReviewLike[]): Gate | null;
  /** `agent.ts done <ref>`: what the tools write when its job is done (args.ts). */
  complete?: Completion;
  commands?: Record<string, FunctionCommand>;
  overdue?(view: ReadView, ctx: { now: number; limits: Limits; released?: ReadonlySet<Ref> }): Promise<DeskLine[]>;
}
