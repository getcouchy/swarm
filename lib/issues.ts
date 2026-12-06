// What the settings' `issues.branching` call a work item's branch and pull
// request (PROTOCOL.md, "While you are on a work item"). The agent makes both;
// its implement job hands it them filled in.

import { fill, slugify } from './branch-pattern.ts';
import { config } from './config.ts';
import { projectFields } from './projects.ts';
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

/** The branch an implement job builds an item on, and its pull request's title, first line of its body and labels. */
export const issueJob = (item: Item) => {
  const { title, body, labels } = config.issues.branching.pulls;
  return { branch: issueBranch(item), pr: { title: fillPull(title, item), body: fillPull(body, item), labels: [...labels] } };
};
