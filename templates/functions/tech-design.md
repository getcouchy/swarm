An architect run writes a feature's technical design; it builds nothing. It
is started on a pull request in {{design}}, which its prompt
names, and never takes a job from a queue: it runs no `next`, `more` or
`finish`, holds no lock and writes no heartbeat. The pull request is the job,
and no work item stands for the design.

- When a spec's pull request merges (its title starts `[design-spec]`), the
  run writes `features/<slug>/tech-design.md` and opens one pull request for
  it, titled `[technical-design] <slug>: technical design`. The title needs
  no work item's key.
- When the owner reviews or comments on a design's pull request, the run
  answers there and pushes what changes.
- When a pm run says on a merged design's pull request that it can't be filed
  as written, the run fixes the design in a new pull request that edits it.

The owner merges a design's pull request, and merging is the approval. It
reviews, fixes and merges nothing else, and files no work items: the merge
starts a pm run on the pull request, which files the design's proposed issue
sequence ("PM ticks", "A merged technical design").

What it reads, what the technical design holds, and how it hands the work on
are in [`ARCHITECT.md`](ARCHITECT.md), which only an architect run needs to
read. [`LIFECYCLE.md`](LIFECYCLE.md) is the whole path a feature takes, from
the idea to QA, and who checks what along it.

A "Technical design: <slug>" work item labelled `{{l.techDesign}}` stood for
each design until 31 December 2026. None is filed now. While one is still
open no tick builds it and no pm tick takes it, `agent.ts next` run as the
architect still hands it out, it is finished by its key
(ARCHITECT.md, "A work item from before"), and in
{{state.qa}} it still counts as unfinished work of its project: the owner
moves it to {{state.completed}}, or cancels it, once its design has merged.
