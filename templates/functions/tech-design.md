An architect tick writes a feature's technical design; it builds nothing. Its
prompt says "run your **architect tick** as `<name>`" (with the tool:
`AGENT_ROLE=architect`). It has a name and label of its own
(`{{l.agent}}claude-architect-1`) and takes one job at a time: the work item
it already holds, else the next one the owner labelled `{{l.techDesign}}`
that is in {{state.backlog}} or {{state.unstarted}}, nobody holds, and is not `{{l.handsOff}}`, in the
order a pm tick uses. It reviews, fixes and merges nothing, and takes no other
job. While an item carries the label
no tick builds it, and no pm tick takes it.

The label stays on when the design is written; the work item's state says how
far it is. Linear moves it to {{state.started}} when the design's pull request opens,
and `agent.mjs submit` moves it to {{state.qa}}, so no architect tick takes it again. It is
{{state.completed}} when the owner merges that pull request: Linear moves it, not the tick. To
send a design back, the owner moves the work item to {{state.unstarted}}; so do
{{design.name}}'s hand-off, when the merged design fails `design.mjs`, and a pm
tick's `return-design`, each with what to fix in a comment.

What it reads, what the technical design holds, and how it hands the work on
are in [`ARCHITECT.md`](ARCHITECT.md), which only an architect tick needs to
read. It files no work items: once the owner merges its design, {{design.name}}'s
hand-off workflow files "Task breakdown: <slug>", labelled `{{l.taskBreakdown}}`, and a
pm tick files the design's proposed issue sequence ("PM ticks", "A merged technical design").
[`LIFECYCLE.md`](LIFECYCLE.md) is the whole path a feature takes, from
the idea to QA, and who checks what along it.
