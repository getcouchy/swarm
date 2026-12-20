// Project branches (PROTOCOL.md, "Project branches"): the work items of a
// project merge into a branch of its own, and the project merges into the base
// branch as one pull request once all of its work is in.
//
// The settings' `projects.branching.strategy` says which way project work ships:
//
// - `project_branches`: all of the below.
// - `none`: every work item is built on the base branch and its pull request
//   merges there, as before there were project branches. Changing the setting
//   strands nothing: it decides where work that starts from now on goes
//   (onProjectBranches), and a project's branch that still has work on it or
//   coming into it is wound down by the same sweep. Its open PRs merge into
//   it, their items go to Code Complete, and it merges into the base branch once
//   no PR into it is left. Code Complete blocks what waits on it until then,
//   since that work now starts from the base branch.
//
// With `project_branches`:
//
// - A project's branch is the settings' `projects.branching.pattern`, with the
//   project's identifier for `%{project.id}` and its slug, the end of its
//   address in the tracker, for `%{project.slug}`
//   (`project/P-COU-45/wan-lora-pairs-f7a71afe93f7`; branch-pattern.ts). The
//   slug has the project's name in it, which can change, and ends in its
//   short id, which can't: a branch is known by that id (inBranch), and one
//   that is already there keeps the name it was made with (branchOf). Work in
//   no project merges into the base branch as before.
// - An item whose PR merges into its project's branch moves to Code Complete
//   (jobs/sweep.ts, followPulls). It no longer holds up other work in the same
//   project, which starts from that branch (trackers/index.ts, stillBlocks).
// - The sweep makes the branch when the project's first work is ready, merges
//   the base branch into it as the base moves on, and opens the project's pull
//   request into the base branch at once, as a draft, so the project's work
//   shows in one place and no check runs on it. It marks that PR ready once
//   every open item of the project here is Code Complete (keepProjects), and
//   its merge moves them on to Review or Done.
// - A pull request that is open into the base branch for an item of a project
//   (opened before the project had a branch, or into the wrong one since) has
//   its base changed to the project's branch by the same sweep, so the project
//   merges whole.

import { fill, globOf, patternRegex, slugify, withHead } from './branch-pattern.ts';
import { config } from './config.ts';
import type { PullRequest } from './hosts/types.ts';
import type { WorkItem } from './trackers/types.ts';

const BASE = config.baseBranch;
/** What tells a project's branch from any other, under either strategy: the settings' template, as a ruleset pattern. */
const MATCH = patternRegex(globOf(config.projects.branching.pattern));
export type InProject = Pick<WorkItem, 'project'> & Partial<Pick<WorkItem, 'projectSlug' | 'projectIdentifier' | 'projectName' | 'projectUrl'>>;

/** Whether an item's project ships item by item into the base branch: the settings' `projects.branching.direct` names it. */
export const shipsDirect = (item: Partial<InProject>): boolean => {
  const names = [item.projectIdentifier, item.projectSlug, item.project].filter(Boolean);
  return names.length > 0 && config.projects.branching.direct.some((p) => names.includes(p));
};
/**
 * Whether work that starts now is built on its project's branch: the settings' `projects.branching.strategy`, and,
 * for an item, that its project isn't one of `projects.branching.direct`. Read each time it is asked, not once, so
 * the one place that answers is here. Everything that follows a branch already there (a merge into it, its PR into
 * the base branch) asks the pattern instead, and so works under either strategy.
 */
export const onProjectBranches = (item?: Partial<InProject>): boolean =>
  config.projects.branching.strategy === 'project_branches' && !(item && shipsDirect(item));
type Branched = { base?: { ref: string } | null; head?: { ref: string } | null };

/**
 * A project's slug: the segment of its address in the tracker that ends in its short id
 * (`wan-lora-pairs-f7a71afe93f7`). Without an address, the same made from its name.
 */
function slugOf(item: InProject): string {
  const id = item.projectSlug!;
  const inUrl = (item.projectUrl ?? '').split(/[?#]/)[0]!.split('/').find((part) => part.endsWith(id) && /^[a-z0-9-]+$/.test(part));
  if (inUrl) return inUrl;
  const name = slugify(item.projectName ?? '');
  return name ? `${name}-${id}` : id;
}

/**
 * The name the settings give the branch of an item's project, from the project as the tracker has it now:
 * its identifier (`P-COU-45`; its short id where the tracker gives none), then its slug. Null for an item in
 * no project. Whether or not new work is built on it. Ask branchOf for the branch a project already has.
 */
export const projectBranch = (item: InProject): string | null => (item.project && item.projectSlug
  ? fill(config.projects.branching.pattern, { 'project.id': (item.projectIdentifier ?? '').replace(/[^A-Za-z0-9_-]+/g, '-') || item.projectSlug, 'project.slug': slugOf(item) })
  : null);
/** The branch an item's work starts from and merges into, when it starts now and its project has no branch yet. */
export const baseFor = (item: InProject): string => (onProjectBranches(item) ? projectBranch(item) : null) ?? BASE;
export const isProjectBranch = (ref: string | null | undefined): boolean => Boolean(ref && MATCH.test(ref));
/** A PR into a project's branch: one item's work. */
export const intoProject = (pr: Branched): boolean => isProjectBranch(pr.base?.ref);
/** A project's own PR: its branch into the base branch. */
export const mergesProject = (pr: Branched): boolean => isProjectBranch(pr.head?.ref) && (pr.base?.ref ?? BASE) === BASE;
/**
 * Whether an item is in the project a branch belongs to: the branch's name ends in the project's short id.
 * Not by the whole name, which has the project's name in it and so is another once the project is renamed.
 */
export function inBranch(item: InProject, ref: string | null | undefined): boolean {
  if (!item.project || !item.projectSlug || !ref || !isProjectBranch(ref)) return false;
  const last = ref.slice(ref.lastIndexOf('/') + 1);
  return last === item.projectSlug || last.endsWith(`-${item.projectSlug}`);
}
/**
 * The branch of an item's project: the one it already has, under the name it was made with, when an open pull
 * request shows it (the project's own, or an item's into the branch); else the name the project gives it now.
 */
export function branchOf(item: InProject, pulls: Branched[]): string | null {
  for (const pr of pulls) {
    const ref = mergesProject(pr) ? pr.head?.ref : pr.base?.ref;
    if (inBranch(item, ref)) return ref!;
  }
  return projectBranch(item);
}

/**
 * The `base` of a job that builds an item: its project's branch, where projects are built on branches and the
 * tracker has the Code Complete state a merge into one moves the item to. Without either, the item is built on the
 * base branch as before. {} for any other.
 */
export async function jobBase(
  gh: { hasStage?(stage: 'code-complete'): Promise<boolean>; openPulls?(): Promise<Branched[]> },
  item: InProject,
): Promise<{ base?: string }> {
  if (!onProjectBranches(item) || !projectBranch(item) || !((await gh.hasStage?.('code-complete')) ?? true)) return {};
  return { base: branchOf(item, (await gh.openPulls?.()) ?? [])! };
}

/** What keepProjects needs of the sweep's client. */
export interface ProjectGh {
  repo: string;
  branchHead(branch?: string): Promise<string>;
  compare(base: string, head: string): Promise<{ status: string; ahead_by: number; behind_by: number }>;
  pull(n: number): Promise<{ mergeable_state?: string | null }>;
  createBranch(name: string, sha: string): Promise<unknown>;
  mergeBranch(base: string, head: string, message: string): Promise<'merged' | 'up to date' | 'conflict'>;
  createPull(pull: { title: string; head: string; base: string; body: string; draft?: boolean }): Promise<PullRequest | null>;
  createCommit(parent: string, message: string): Promise<string | null>;
  markReady(n: number): Promise<unknown>;
  editPull(n: number, patch: { base: string }): Promise<unknown>;
  editIssue(n: number, patch: { title?: string; body?: string }): Promise<unknown>;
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
 * Keep each project's branch in this repository. Once an item of the project
 * is ready (in Todo, In Progress or Code Complete), make the branch from the
 * base branch, with a commit that changes nothing, since GitHub opens no PR
 * for a branch with nothing on it, and open the project's PR into the base
 * branch at once as a draft: no check runs on a draft, and its items' work
 * shows there as it merges. Merge the base branch into the branch whenever the
 * base has moved on, but not under a PR that is ready and can merge as it is:
 * a new head would start its checks again each time the base moved. Once every
 * open item of the project here is Code Complete
 * and none is still to do, mark the PR ready, with the agents' label, so it is
 * reviewed, checked and merged like any other. A merge that conflicts is said
 * on the desk; once the PR is ready, a tick's resolve job pushes a merge commit
 * to the branch, since a PR into the branch is squashed and records no merge.
 *
 * With the strategy `none`, or for a project of `projects.branching.direct`, no branch is made and only one that still has
 * work on it (a Code Complete item) or coming into it (an open PR into it, or
 * its own PR) is kept. New work in its project is built on the base branch, so
 * its PR is marked ready once no PR into it is left open, for the items that
 * are Code Complete.
 *
 * A pull request open into the base branch for work of a project that is
 * built on its branch has its base changed to that branch: one opened before
 * the project had a branch, or into the base branch by mistake since. Its
 * commits stay as they are, and it merges into the branch like the rest of the
 * project's work. The caller says which may be changed (`moving`).
 *
 * `issues`: this repository's open work items; `pulls`: its open PRs; `label`:
 * the label every agents' PR carries; `moving`: the open PRs whose base may be
 * changed, each with the open work items it is for. Returns the lines to log
 * and the desk's flags.
 */
export async function keepProjects(
  gh: ProjectGh,
  { issues, pulls, label, moving = [] }: { issues: WorkItem[]; pulls: PullRequest[]; label: string; moving?: { pull: PullRequest; items: InProject[] }[] },
): Promise<{ lines: string[]; flags: ProjectFlag[] }> {
  const lines: string[] = [];
  const flags: ProjectFlag[] = [];
  const mine = issues.filter((i) => i.state === 'open' && i.repo === gh.repo && projectBranch(i));
  // By the project's short id, not by its branch's name, which is another once the project is renamed.
  const projects = new Map<string, WorkItem[]>();
  for (const item of mine) projects.set(item.projectSlug!, [...(projects.get(item.projectSlug!) ?? []), item]);
  if ([...projects.values()].some((items) => onProjectBranches(items[0])) && gh.hasStage && !(await gh.hasStage('code-complete'))) {
    flags.push({ key: 'projects:no-state', line: `Project branches need a "${config.linear.states.codeComplete}" state in the tracker (a Started state after In Progress): without it, work merged into a project's branch looks unfinished.` });
    return { lines, flags };
  }
  for (const items of projects.values()) {
    const building = onProjectBranches(items[0]); // a project of projects.branching.direct is wound down as under `none`
    const branch = branchOf(items[0]!, pulls)!;
    const project = items.find((i) => i.projectName) ?? items[0]!;
    const name = project.projectName ?? branch;
    const done = items.filter((i) => DONE_HERE.has(i.stage));
    const coming = pulls.some((pr) => pr.base?.ref === branch); // an item's PR into the branch is still open
    let pullRequest: Pick<PullRequest, 'number' | 'draft' | 'title' | 'body' | 'labels'> | null | undefined = pulls.find((pr) => mergesProject(pr) && pr.head?.ref === branch);
    // Not building on branches: a project with nothing on a branch and nothing coming into one costs no request.
    if (!building && !done.length && !coming && !pullRequest) continue;
    if (!(await headOf(gh, branch))) {
      if (!building || !items.some((i) => STARTED.has(i.stage))) continue; // nothing ready yet: no branch to keep current
      const start = await gh.createCommit(await gh.branchHead(BASE), `Start ${name}`);
      if (!start) continue; // a dry run
      try {
        await gh.createBranch(branch, start);
        lines.push(`${branch}: made from ${BASE} for ${name}.`);
      } catch (e) {
        if (!/already exists/i.test((e as Error).message)) throw e; // an agent made it a moment ago
      }
    }
    // Work of the project that is open into the base branch goes into the project's branch instead. Not a PR
    // that is also for work outside the project: that one is the base branch's.
    for (const { pull, items: its } of building ? moving : []) {
      if ((pull.base?.ref ?? BASE) !== BASE || isProjectBranch(pull.head?.ref) || !its.length || !its.every((i) => inBranch(i, branch))) continue;
      try {
        if (!(await gh.editPull(pull.number, { base: branch }))) continue; // a dry run
        pull.base = { ...pull.base, ref: branch }; // the rest of this run reads it where it now goes
        lines.push(`#${pull.number}: its base is now ${branch}, not ${BASE}: it is work of ${name}.`);
      } catch (e) {
        flags.push({ key: `projects:base:${pull.number}`, line: `#${pull.number} is work of ${name} but goes into \`${BASE}\`, and its base could not be changed to \`${branch}\`: ${(e as Error).message.slice(0, 200)}` });
      }
    }
    const { behind_by: behind, ahead_by: ahead } = await gh.compare(BASE, branch);
    // A PR that is ready keeps its head, and the checks on it, while it can merge as it is: the base branch goes
    // in only once GitHub says the PR conflicts, or is behind a base branch that takes nothing out of date.
    const settled = behind > 0 && pullRequest && !pullRequest.draft && !['behind', 'dirty'].includes((await gh.pull(pullRequest.number)).mergeable_state ?? '');
    if (behind > 0 && !settled) {
      const merged = await gh.mergeBranch(branch, BASE, `Merge ${BASE} into ${branch}`);
      if (merged === 'conflict') {
        // Resolved by a merge commit pushed to the branch, not by a PR into it: that is squashed, which records no merge.
        flags.push({ key: `projects:conflict:${branch}`, line: `\`${branch}\` (${name}) conflicts with \`${BASE}\`: once its PR is ready, a tick's resolve job merges \`${BASE}\` into it, resolves the conflict and pushes that merge commit to it. A pull request into it can't: it is squashed, which records no merge.` });
      } else if (merged === 'merged') {
        lines.push(`${branch}: merged ${BASE} into it.`);
      }
    }
    const title = pullRequestTitle(project);
    // What it merges: every open item of the project here, or, where new work is built on the base branch, what is on the branch.
    const head = pullRequestBody(project, building ? items : done);
    if (!pullRequest) {
      if (ahead === 0) continue; // a branch made by hand, with nothing on it yet: GitHub opens no PR for it
      pullRequest = await gh.createPull({ title, head: branch, base: BASE, body: withHead('', head), draft: true });
      if (!pullRequest) continue; // a dry run
      lines.push(`${branch}: opened draft #${pullRequest.number} to merge ${name} into ${BASE} once its work is in.`);
    }
    // The settings' labels, on a PR opened before they were set too. One taken off by hand comes back.
    const has = new Set((pullRequest.labels ?? []).map((l) => l.name));
    for (const l of config.projects.branching.pulls.labels) if (!has.has(l)) await gh.addLabel(pullRequest.number, l);
    // Ready to merge: nothing of the project here is still to do or being built. Where new work is built on the
    // base branch, that is once nothing more is coming into the branch, for what is Code Complete on it.
    const ready = building ? done.length === items.length : done.length > 0 && !coming;
    // Its title and the top of its body follow the settings and the project, renamed, with an item more or less, or
    // ticked; ready or not. What a reviewing bot adds below is left. One written before the mark keeps what follows
    // the sweep's text, where that is unchanged.
    const body = withHead(pullRequest.body, head, (b) => (b.startsWith(head) ? b.slice(head.length) : ''));
    if (pullRequest.title !== title || pullRequest.body !== body) await gh.editIssue(pullRequest.number, { title, body });
    // Held back only by work in Backlog: no tick takes that, so the draft would wait for good with nobody told
    // (P-COU-55 waited 17 days on parts a split left there). The owner decides each: approved, cancelled or moved out.
    const held = items.filter((i) => !DONE_HERE.has(i.stage));
    if (building && pullRequest.draft && !ready && !coming && held.every((i) => i.stage === 'backlog')) {
      const many = held.length > 1;
      flags.push({ key: `projects:backlog:${branch}`, line: `#${pullRequest.number} (${name}) waits only on ${held.map((i) => i.number).join(', ')}, in Backlog, which no tick takes: move ${many ? 'each' : 'it'} to Todo, cancel ${many ? 'them' : 'it'}, or take ${many ? 'them' : 'it'} out of the project.` });
    }
    if (!pullRequest.draft || !ready) continue;
    await gh.markReady(pullRequest.number);
    await gh.addLabel(pullRequest.number, label);
    lines.push(`${branch}: #${pullRequest.number} is ready to merge ${name} into ${BASE}.`);
  }
  return { lines, flags };
}

/**
 * What a pull request template's `%{project.id}`, `%{project.name}` and `%{project.url}` are: the project's identifier
 * (its short id where the tracker gives none), name and address in the tracker.
 */
export const projectFields = (project: InProject): Record<string, string> => ({
  'project.id': project.projectIdentifier || project.projectSlug || '',
  'project.name': project.projectName ?? 'the project',
  'project.url': project.projectUrl ?? '',
});

/** The title of the project's pull request: the settings' `projects.branching.pulls.title`, filled in. */
export const pullRequestTitle = (project: InProject): string => fill(config.projects.branching.pulls.title, projectFields(project));

/**
 * The body of the project's pull request: the settings' `projects.branching.pulls.body`, filled in (a title
 * shows no link, so this is where the project's is), then what it merges, as a checklist: an item is ticked once
 * it is Code Complete, merged into the branch. The sweep writes it again as items move. The top of the body, above BODY_END.
 * Its merge moves each item on (jobs/sweep.ts, followPulls).
 */
export function pullRequestBody(project: InProject, items: Pick<WorkItem, 'number' | 'title' | 'stage'>[]): string {
  return [
    fill(config.projects.branching.pulls.body, projectFields(project)),
    '',
    ...items.map((i) => `- [${DONE_HERE.has(i.stage) ? 'x' : ' '}] ${i.number}: ${i.title}`),
    '',
    'Merging it moves these items to Review or Done.',
  ].join('\n');
}
