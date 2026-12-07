// What the settings' `issues.branching` call a work item's branch and pull
// request (PROTOCOL.md, "While you are on a work item"). The agent makes both;
// its implement job hands it them filled in, and the sweep keeps the PR's title
// and the top of its body to the settings, so a template changed applies to
// the PRs already open.

import { BODY_END, fill, slugify, withHead } from './branch-pattern.ts';
import { config } from './config.ts';
import { mergesProject, projectFields } from './projects.ts';
import { closingIssues } from './refs.ts';
import type { PullRequest } from './hosts/types.ts';
import { partOfIssues } from './rules.ts';
import type { InProject } from './projects.ts';
import type { WorkItem } from './trackers/types.ts';

type Item = Pick<WorkItem, 'number' | 'title'> & Partial<Pick<WorkItem, 'html_url'>> & InProject;

/** An item's branch: its key for `%{issue.id}`, its title in lower case (its key, where that leaves nothing) for `%{issue.slug}`. */
export const issueBranch = (item: Item): string =>
  fill(config.issues.branching.pattern, { 'issue.id': item.number, 'issue.slug': slugify(item.title) || item.number.toLowerCase() });

/** A pull request template filled in. In an item in no project, a part in brackets that names the project is left out. */
function fillPull(template: string, item: Item): string {
  const fields = { 'issue.id': item.number, 'issue.name': item.title, 'issue.url': item.html_url ?? '' };
  if (item.project) return fill(template, { ...fields, ...projectFields(item) });
  return fill(template.replace(/\s*\([^()]*%\{project\.[^}]*\}[^()]*\)/g, ''), { ...fields, 'project.id': '', 'project.name': '', 'project.url': '' });
}

/** The branch an implement job builds an item on, and its pull request's title, the top of its body (to write below) and labels. */
export const issueJob = (item: Item) => {
  const { title, body, labels } = config.issues.branching.pulls;
  return { branch: issueBranch(item), pr: { title: fillPull(title, item), body: withHead('', fillPull(body, item)), labels: [...labels] } };
};

/**
 * Keeps the title and the top of the body of each PR that closes one item to the settings, filled in for that item:
 * a template changed, or the item renamed, shows on the next sweep. What is below the top is the agent's. A body
 * from before the mark loses its first line where that line only closes the item, as the template's did; else the
 * new top goes above it all. `pulls`: the agents' PRs nobody holds, with the open items each is for
 * (jobs/sweep.ts, movablePulls). Returns the lines to log.
 */
export async function keepIssuePulls(
  gh: { editIssue(n: number, patch: { title?: string; body?: string }): Promise<unknown> },
  pulls: { pull: Pick<PullRequest, 'number' | 'title' | 'body' | 'head' | 'base'>; items: Item[] }[],
): Promise<string[]> {
  const lines: string[] = [];
  for (const { pull, items } of pulls) {
    const closes = closingIssues(pull.body);
    if (items.length !== 1 || closes.length !== 1 || closes[0] !== items[0]!.number || mergesProject(pull)) continue;
    const item = items[0]!;
    const title = fillPull(config.issues.branching.pulls.title, item);
    const top = fillPull(config.issues.branching.pulls.body, item);
    const body = withHead(pull.body, top, (b) => {
      const [first = '', ...more] = b.split('\n');
      return closingIssues(first).length === 1 && !partOfIssues(first).length && !first.includes(BODY_END) ? more.join('\n') : b;
    });
    if (pull.title === title && pull.body === body) continue;
    await gh.editIssue(pull.number, { title, body });
    lines.push(`#${pull.number}: its title and the top of its body follow issues.branching.pulls for ${item.number}.`);
  }
  return lines;
}
