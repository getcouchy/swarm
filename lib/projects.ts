// Project branches (PROTOCOL.md, "Project branches"): the work items of a
// project merge into a branch of its own, and the project lands on the base
// branch as one pull request once all of its work is in.
//
// - A project's branch is the settings' `projectBranches` pattern, the one
//   the ruleset protecting those branches uses (`project/**/*`), with the
//   project's short id in place of its `*`, which never changes
//   (`project/0d35f3da79c1`; branch-pattern.ts). Work in no project, or with
//   the setting off, merges into the base branch as before.
// - An item whose PR merges into its project's branch moves to Code Complete
//   (sweep.ts, followPulls). It no longer holds up other work in the same
//   project, which starts from that branch (trackers/index.ts, stillBlocks).
// - The sweep makes the branch when the project's first work is ready, merges
//   the base branch into it as the base moves on, and opens the project's pull
//   request into the base branch once every open item of the project here is
//   Code Complete (keepProjects). Its merge moves them on to Review or Done.

import { branchName, normalPattern, patternRegex } from './branch-pattern.ts';
import { config } from './config.ts';
import type { PullRequest } from './hosts/types.ts';
import type { WorkItem } from './trackers/types.ts';

const BASE = config.baseBranch;
/** The pattern of the projects' branches, or null with project branches off. */
export const PATTERN = config.projectBranches === null ? null : normalPattern(config.projectBranches);
const MATCH = PATTERN ? patternRegex(PATTERN) : null;

type InProject = Pick<WorkItem, 'project'> & Partial<Pick<WorkItem, 'projectSlug'>>;
type Branched = { base?: { ref: string } | null; head?: { ref: string } | null };

/** The branch an item's work merges into when it is not the base branch: its project's. */
export const projectBranch = (item: InProject): string | null => (PATTERN && item.project && item.projectSlug ? branchName(PATTERN, item.projectSlug) : null);
/** The branch an item's work starts from and merges into. */
export const baseFor = (item: InProject): string => projectBranch(item) ?? BASE;
export const isProjectBranch = (ref: string | null | undefined): boolean => Boolean(MATCH && ref && MATCH.test(ref));
/** A PR into a project's branch: one item's work. */
export const intoProject = (pr: Branched): boolean => isProjectBranch(pr.base?.ref);
/** A project's own PR: its branch into the base branch. */
export const landsProject = (pr: Branched): boolean => isProjectBranch(pr.head?.ref) && (pr.base?.ref ?? BASE) === BASE;
/** Whether an item is in the project a branch belongs to. */
export const inBranch = (item: InProject, ref: string | null | undefined): boolean => Boolean(ref) && projectBranch(item) === ref;

/** What keepProjects needs of the sweep's client. */
export interface ProjectGh {
  repo: string;
  branchHead(branch?: string): Promise<string>;
  compare(base: string, head: string): Promise<{ status: string; ahead_by: number; behind_by: number }>;
  createBranch(name: string, sha: string): Promise<unknown>;
  mergeBranch(base: string, head: string, message: string): Promise<'merged' | 'up to date' | 'conflict'>;
  createPull(pull: { title: string; head: string; base: string; body: string }): Promise<PullRequest | null>;
  addLabel(ref: number, name: string): Promise<unknown>;
  hasStage?(stage: 'code-complete'): Promise<boolean>;
}

/** A line for the Agent desk: its key, so the same problem is one line from run to run, and what it says. */
export interface ProjectFlag { key: string; line: string }

const STARTED = new Set(['unstarted', 'started', 'code-complete']);
const DONE_HERE = new Set(['code-complete']);

/** The branch exists: its head, or null on a 404. */
async function headOf(gh: ProjectGh, branch: string): Promise<string | null> {
  try {
    return await gh.branchHead(branch);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

/**
 * Keep each project's branch in this repository: make it from the base
 * branch once an item of the project is ready (in Todo, In Progress or Code
 * Complete), merge the base branch into it whenever the base has moved on,
 * and open the project's PR into the base branch once every open item of the
 * project here is Code Complete and none is still to do. A merge that
 * conflicts is left for a person or an agent to resolve, and said on the desk.
 * `issues`: this repository's open work items; `pulls`: its open PRs; `label`:
 * the label every agents' PR carries. Returns the lines to log and the desk's flags.
 */
export async function keepProjects(
  gh: ProjectGh,
  { issues, pulls, label }: { issues: WorkItem[]; pulls: PullRequest[]; label: string },
): Promise<{ lines: string[]; flags: ProjectFlag[] }> {
  const lines: string[] = [];
  const flags: ProjectFlag[] = [];
  if (!PATTERN) return { lines, flags };
  const mine = issues.filter((i) => i.state === 'open' && i.repo === gh.repo && projectBranch(i));
  const branches = new Map<string, WorkItem[]>();
  for (const item of mine) branches.set(projectBranch(item)!, [...(branches.get(projectBranch(item)!) ?? []), item]);
  if (branches.size && gh.hasStage && !(await gh.hasStage('code-complete'))) {
    flags.push({ key: 'projects:no-state', line: `Project branches need a "${config.linear.states.codeComplete}" state in the tracker (a Started state after In Progress): without it, work merged into a project's branch looks unfinished.` });
    return { lines, flags };
  }
  for (const [branch, items] of branches) {
    const name = items.find((i) => i.projectName)?.projectName ?? branch;
    if (!(await headOf(gh, branch))) {
      if (!items.some((i) => STARTED.has(i.stage))) continue; // nothing ready yet: no branch to keep current
      await gh.createBranch(branch, await gh.branchHead(BASE));
      lines.push(`${branch}: made from ${BASE} for ${name}.`);
    }
    const { behind_by: behind, ahead_by: ahead } = await gh.compare(BASE, branch);
    if (behind > 0) {
      const merged = await gh.mergeBranch(branch, BASE, `Merge ${BASE} into ${branch}`);
      if (merged === 'conflict') {
        flags.push({ key: `projects:conflict:${branch}`, line: `\`${branch}\` (${name}) conflicts with \`${BASE}\`: merge \`${BASE}\` into it by hand and resolve the conflict.` });
      } else if (merged === 'merged') {
        lines.push(`${branch}: merged ${BASE} into it.`);
      }
    }
    if (ahead === 0 || pulls.some((pr) => landsProject(pr) && pr.head?.ref === branch)) continue;
    // Ready to land: nothing of the project here is still to do or being built.
    if (!items.length || !items.every((i) => DONE_HERE.has(i.stage))) continue;
    const pr = await gh.createPull({ title: `Ship ${name}`, head: branch, base: BASE, body: landingBody(name, items) });
    if (!pr) continue; // a dry run
    await gh.addLabel(pr.number, label);
    lines.push(`${branch}: opened #${pr.number} to land ${name} on ${BASE}.`);
  }
  return { lines, flags };
}

/** The project's PR: what it lands. Its merge moves each item on (sweep.ts, followPulls). */
export function landingBody(name: string, items: Pick<WorkItem, 'number' | 'title'>[]): string {
  return [
    `Lands the project ${name} on \`${BASE}\`. Each item below was reviewed in its own pull request into this branch.`,
    '',
    ...items.map((i) => `- ${i.number}: ${i.title}`),
    '',
    'Merging it moves these items to Review or Done.',
  ].join('\n');
}
