// What each function's offer hands the agent, and what a job carries once the role
// and the command have added theirs (docs/specs/2026-11-30-typescript.md, "Jobs").
// Every offer is one case of Offer, told apart by `job`, so code that reads a job reads
// only the fields that kind has. These follow every offer() as it is.

import type { RequestKind } from '../rules.ts';
import type { Key, Ref, RepoName } from '../refs.ts';
import type { FunctionName } from './types.ts';

interface OnPull { pull: number; title: string }
interface OnItem { issue: Key; title: string; url?: string }

/** The item in focus that put this job first, for every job that can be in focus. */
interface Focused { focus?: Ref | null }   // start's job says null when nothing in focus put it first

/** For one part of a split item (work.ts, partOf()). */
interface PartOf { partOf?: { issue: Ref | string; title: string; url?: string; how: string } }

/** For an item that came back from QA (work.ts, returnedFrom()). */
interface Returned {
  returned?: {
    pulls: { pull: number; url: string; merged_at: string }[];
    feedback: { at: string; text: string }[];
    how: string;
  };
}

export interface FixOffer extends OnPull { job: 'fix'; branch: string; reasons: string[]; how?: string }   // how: for a project's own PR, whose branch takes only a merge of the base
export interface ResolveOffer extends OnPull { job: 'resolve'; branch: string; reasons: string[]; how?: string }   // how: for a project's own PR
export interface MergeOffer extends OnPull { job: 'merge'; how: string }
export interface HoldOffer extends OnPull { job: 'hold'; why: string; how: string }
export interface ReviewOffer extends OnPull, Focused { job: 'review'; reviewOnly?: true; how?: string }

/** Merged work in Review to walk in a browser (#66): the item, and what shipped it. */
export interface UiReviewOffer extends OnItem {
  job: 'ui-review';
  labels: string[];
  shipped: { pull: number; url: string; merged_at: string }[];
  contains?: string;          // the last merge's commit: walk the base branch at or after it
  how: string;
}

/** A work item to build: started now (start), or picked back up from my lock (resume). */
export interface ImplementItemOffer extends OnItem, Focused, PartOf, Returned {
  job: 'implement';
  base?: string;                // its project's branch (projects.ts): start from it, and open the PR into it
  branch: string;               // the branch to build it on (issues.ts)
  pr: { title: string; body: string; labels: string[] };   // its PR's title, first line of its body, and labels
  labels?: string[];
  resumed?: true;
}
/** A draft PR to carry on (resume): the PR and the item it is for. */
export interface ImplementPullOffer extends OnPull, PartOf {
  job: 'implement';
  issue: Ref;
  branch: string;
  resumed: true;
}
export type ImplementOffer = ImplementItemOffer | ImplementPullOffer;

/** Work the owner asked to have broken down, or designed (requests.ts). */
export interface BreakdownOffer extends OnItem, Focused {
  job: 'task-breakdown';
  kind: RequestKind;          // requestKind(): task-breakdown, design, tech-design or validation
  labels: string[];
  resumed?: true;
}

export type Offer = FixOffer | ResolveOffer | MergeOffer | HoldOffer | ReviewOffer | UiReviewOffer | ImplementOffer | BreakdownOffer;

/** A job as `next` and `more` print it. */
export type Job = Offer & {
  function: FunctionName;
  repo?: RepoName;            // role.choose() adds it
  lock?: Ref;                 // the role's: copied from the candidate's `lock`
  claimed?: true;             // the role's: it took the lock now, or the lock was mine already
  then?: string;              // the loop's (roles/tick.ts, carrying), from MORE
  pass?: string;              // the loop's, when the function is passable
  done?: string;              // the loop's, when the function has a completion
  minutesToCeiling?: number;
  fit?: string;               // more's: when to take it, and what to claim first
};
