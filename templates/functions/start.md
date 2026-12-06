**Start one new work item in focus** (see "Focus"): one in {{state.unstarted}} (or
{{state.started}} with nobody on it and no PR open) that has no `{{l.agent}}*`
label, has no open sub-issues (it is split: take one of those, and see
"Splitting a work item"), has no open blockers, and
that you can take (see "What you may take") and that is not waiting for
a pm or architect tick (`{{l.taskBreakdown}}`, `{{l.design}}` or `{{l.techDesign}}`), taken in the order "Focus"
gives. Nothing outside focus is started{{#if role.ui}}, but for a work item that came back
from {{state.qa}}: that one comes before any new work, in focus or not (see
"Focus"){{/if}}.{{#if role.builder.focusFirst}} A builder with nothing left to do in focus starts work
outside it too (see "Builder ticks").{{/if}} Lock it, read it with its
comments (`agent.mjs show <key>`), then build it; for a work item back from {{state.qa}},
build only the fix its feedback asks for (see "Where the work is"). A work item's blockers are the items Linear's
"blocked by" relation names, and those its description names after
"Blocked by" (`{{KEY}}-40`, a key the item had before a move, or `#640` for the
GitHub issue a work item was copied from); it is blocked while any of them
is open{{#if projectBranches}}, but for one in {{state.codeComplete}} in the same project, whose code is on the
project's branch already (see "Project branches"). In a project, the job's
`base` is the project's branch: start from it, and open your PR into it{{/if}}. A GitHub issue that no work item was copied from was
closed before the work moved, and blocks nothing. Before any of those,
take whatever your repository's `AGENTS.md` puts ahead of the queue.
