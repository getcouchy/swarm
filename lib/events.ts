// The lines a run's events file (TICK_EVENTS_FILE) gets, one JSON object per line
// (docs/specs/2026-11-30-typescript.md, "Event lines"). This is agent-runner's
// report.Event, version 1, from the other side (runner/internal/report/events.go).
// test/fixtures/events.jsonl holds a line of every shape, written by run(); a Go test in
// agent-runner decodes it and refuses a field it doesn't know, so a field that changes
// here changes there in the same pair of PRs.

import type { Key, Ref, RepoName } from './refs.ts';
import type { Priority } from './trackers/types.ts';
import type { FunctionName } from './functions/types.ts';
import type { Offer } from './functions/jobs.ts';

/**
 * An item as a line names it: agent-runner's report.Item. A work item goes out under its
 * key's sequence number with the key beside it (commands.ts, item()): a string in `number`
 * would fail Go's decode of the whole line, and the runner drops a line it can't decode.
 */
export interface EventItem {
  repo: RepoName;
  number: number;
  type: 'issue' | 'pull';
  key?: Key;
  title?: string;
  workItem?: Key;        // a PR's: the key its body closes or is part of
  pulls?: number[];      // a work item's: its open PRs
}

/** One of the items a role could start (tick.ts, queueOf()): agent-runner's card.QueueItem. */
export interface QueueItem { key: Key; repo: RepoName; priority: Priority; unblocks: number }

interface LineBase { v: 1; at: string }

/** When a command started and how long it took (timing.ts). A start with no end hung, or was killed. */
export interface TimingLine extends LineBase {
  cmd: 'start' | 'end';
  of: string;            // the command it times
  id: string;            // `<pid>-<ms>`, shared by a start and its end
  rc?: number;           // end only
  seconds?: number;      // end only
}

export type Command = 'next' | 'more' | 'finish' | 'claim' | 'release' | 'needs-human' | 'hold' | 'done' | (string & {});

/** What one command did (commands.ts, done()). */
export interface CommandLine extends LineBase, Partial<EventItem> {
  cmd: Command;
  role: string;
  job?: Offer['job'] | 'none' | 'checkout';
  function?: FunctionName;
  claimed?: EventItem[];
  released?: EventItem[];
  lost?: boolean;
  why?: string;
  skipped?: { repo: RepoName; issue: Ref; why: string }[];   // offered(): each repository's, with its repo
  passed?: string[];                                         // what `more --skip` named: keys and owner/name#number
  verdict?: string;                                          // done, for a function that gives one
  handedTo?: EventItem & { function: FunctionName };         // a command that hands work on (return-design)
  queue?: { size: number; items: QueueItem[] };              // the first 20 (QUEUE_KEPT)
  rank?: number | null;                                      // where the job stood in `queue`, 1 first
  ready?: Partial<Record<FunctionName, number>>;             // candidates each of the role's functions could take
  swarm?: string;                                            // the tools' commit, twelve digits
  via?: string;                                              // the shim the command came through (agent.ts), until step 8 takes it out
  rateLimitRemaining: number | null;
  trackerComplexityRemaining?: number;
}

export type EventLine = TimingLine | CommandLine;
