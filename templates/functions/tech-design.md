An architect run writes a feature's technical design; it builds nothing, and
reviews, fixes and merges nothing. It is no tick: it is started on a pull
request in {{design}}, or by a pm run's handoff (TICK.md, "A run started on a
pull request").

- When a spec's pull request merges (its title starts `[design-spec]`), the
  run writes `features/<slug>/tech-design.md` and opens one pull request for
  it, titled `[technical-design] <slug>: technical design`.
- When the owner reviews a design's pull request, the run answers there and
  pushes what changes.
- When a pm run hands it a merged design that can't be filed as written, the
  run corrects the design in a new `[technical-design]` pull request.

The owner merges a design's pull request, and merging is the approval. The
merge starts a pm run, which files the design's proposed issue sequence ("PM
ticks", "A merged technical design").

What it reads, what the technical design holds, and how it hands the work on
are in [`ARCHITECT.md`](ARCHITECT.md), which only an architect run needs to
read. [`LIFECYCLE.md`](LIFECYCLE.md) is the whole path a feature takes, from
the idea to QA, and who checks what along it.
