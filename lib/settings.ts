// The settings' types (docs/specs/2026-11-30-typescript.md, "The settings"): types only,
// so the strictly checked files can name them without config.ts's code. config.ts reads
// swarm.config.json and checks it; these say what it holds.

import type { MergeMethod } from './hosts/types.ts';
import type { RepoName } from './refs.ts';

/**
 * The protocol's labels by the name the code knows each under, and what each
 * is called after the namespace unless `labels.names` says otherwise. `agent`
 * and `needs` are prefixes: a lock is `<namespace>agent/<name>`.
 */
export const LABEL_NAMES = {
  needsHuman: 'needs-human',
  hold: 'hold',
  focus: 'focus',
  qa: 'qa',
  blocked: 'blocked',
  taskBreakdown: 'task-breakdown',
  design: 'design',
  techDesign: 'tech-design',
  desk: 'desk',
  agent: 'agent/',
  needs: 'needs/',
  pr: 'pr',
  handsOff: 'hands-off',
  reviewOnly: 'review-only',
  qaFeedback: 'qa-feedback',
  validation: 'validation',
};

export type LabelKey = keyof typeof LABEL_NAMES;
/** What a role takes: everything its functions offer, only the work in focus, or the work in focus and, when none of it can be taken, the rest. */
export type Scope = 'all' | 'focus' | 'focus-first';
export interface TickTimes { minutes: number; ceiling: number }

/** A role as swarm.config.json writes it. */
export interface RoleSettings {
  functions: string[];
  scope?: Scope;
  heartbeat?: boolean;
  tick?: Partial<TickTimes>;
  aliases?: string[];
}

/** A role's settings once checkRole() has filled in their defaults. Still names: resolveRoles() turns them into functions. */
export interface RoleConfig {
  functions: string[];
  scope: Scope;
  heartbeat: boolean;
  aliases: string[];
  tick?: Partial<TickTimes>;
}

export interface SweepSettings {
  claimMinutes: number; readyHours: number; reviewHours: number; uiReviewHours: number;
  fixHours: number; holdHours: number; heartbeatHours: number;
}

/** The home repository's lint suppressions file, the label that lets a PR keep a suppressed file's count, and the days a flat total stalls after. */
export interface SuppressionsSettings { file: string | null; escapeLabel: string | null; stallDays: number }

export interface ProjectSettings {
  branching: {
    strategy: 'project_branches' | 'none';        // how a project's work ships: on its own branch, merged as one PR; or each PR into baseBranch
    pattern: string;                              // the projects' branches, a template: project/%{project.id}/%{project.slug}
    direct: string[];                             // projects whose work ships item by item into baseBranch, as with `none`: identifiers (P-COU-64) or short ids
    pulls: {
      labels: string[]; // the labels to apply to project pull requests
      title: string;    // template for the pull request title; supported placeholders: %{project.id}, %{project.name}, %{project.url}
      body: string;     // template for the pull request body (prefix only); supported placeholders: %{project.id}, %{project.name}, %{project.url}
    }
  }
  validation: ValidationSettings;
}

/** The owner's pass over a finished project before it is marked complete (validation.ts): the tracker's names for it. */
export interface ValidationSettings {
  status: string | null;   // the project status a finished project waits in for the owner's pass; null: no such stage
  active: string;          // the project status it comes from, and goes back to when a check fails
  checklist: string;       // the title of the project's document that holds the checklist
}

export interface IssueSettings {
  branching: {
    pattern: string; // the items' branches, a template: issue/%{issue.id}/%{issue.slug}
    pulls: {
      labels: string[];    // the labels to apply to issue pull requests
      title: string;       // template for the pull request title; placeholders: %{issue.id}, %{issue.name}, %{issue.url}, %{project.id}, %{project.name}, %{project.url}
      body: string;        // template for the pull request body (prefix only); placeholders: the title's; it must close the item
    }
  }
}

/** Every setting, as the defaults and a checked file both have it. */
export interface Settings {
  name: string;
  owner: string | null;
  toolsRepo: RepoName | null;
  repos: RepoName[];
  designRepo: RepoName | null;
  baseBranch: string;
  projects: ProjectSettings;
  issues: IssueSettings;
  labels: {
    namespace: string;                      // a lower-case word and a slash: swarm/
    names: Partial<Record<LabelKey, string>>;
    conflict: string;
    aliases: Record<string, LabelKey>;
  };
  review: { status: string };
  merge: { method: MergeMethod; keptBy: 'ticks' | 'tools' };
  qa: { labels: string[]; skipLabels: string[] };
  uiReview: { verdicts: string };
  tick: TickTimes;
  sweep: SweepSettings;
  suppressions: SuppressionsSettings;
  bots: { prefix: string | null; allow: string[]; own: string[]; org: string | null; env: string };
  host: string;
  tracker: string;
  linear: {
    teams: Record<RepoName, string>;
    // Which of the team's states each stage is, by name; null: the first state of Linear's type for it.
    states: { qa: string; needsHuman: string; codeComplete: string } & Record<'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled', string | null>;
    groups: { agent: string | null; protocol: string | null; repo: string };
    workspace: string | null;
  };
  moved: string | null;
  notes: string | null;
  roles: Record<string, RoleConfig>;
}

/** The defaults: every setting, with the roles in their short form. */
export type Defaults = Omit<Settings, 'roles'> & { roles: Record<string, RoleSettings> };

/** What resolveConfig() returns, and `config` is: the settings, checked, with what is derived from them. */
export interface SwarmConfig extends Settings {
  /** Every label's full name, by LABEL_NAMES' keys. */
  label: Record<LabelKey, string>;
  linear: Settings['linear'] & { groups: { agent: string; protocol: string; repo: string } };
  /** The file the settings came from, and the directory relative paths (`moved`, `notes`) are read from. */
  file: string | null;
  dir: string | null;
}
