**Carry on unfinished work in focus.** A draft `{{l.pr}}` PR for a work
item in focus (see "Focus") that no other agent is on, whoever opened it
(neither the PR nor its work item carries another agent's label):
lock it, read what it says is left, and continue on its branch. Finishing
comes before starting. A draft for work outside focus waits until its work
item is in focus again{{#if role.builder.focusFirst}}, or until a builder with nothing left to do in focus
carries it on (see "Builder ticks"){{/if}}; non-draft PRs outside focus are still fixed and
reviewed ({{#if step.review}}steps {{step:fix}} and {{step:review}}{{/if}}{{#unless step.review}}step {{step:fix}}{{/unless}}), so written work lands.
