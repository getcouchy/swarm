A pm tick makes work ready to build; it builds nothing. Its prompt
says "run your **pm tick** as `<name>`" (with the tool:
`AGENT_ROLE=pm`). It has a name and label of its own (`{{l.agent}}claude-pm-1`) and, like
every tick, takes one job at a time until its time is spent: the work item
it already holds, else the next one the owner labelled `{{l.taskBreakdown}}`
or `{{l.design}}` that is in {{state.backlog}} or {{state.unstarted}}, nobody holds, and is not
`{{l.handsOff}}`. Labelled work in focus comes
first; then priority; then the item more open work waits on. It reviews,
fixes and merges nothing, and never moves a work item's state, except to close
one it split or filed work from (below): the owner moves the finished work to {{state.unstarted}}, and
that is the approval. While an item carries
either label no tick builds it, even in {{state.unstarted}}.{{#if validation}} When none of that is left, it
writes the acceptance checklist of a finished project, a job with rules of its own ("Validating a project").{{/if}}

Read the work item, its comments and its images first: `agent.ts show
<key>`, then `agent.ts images <key>` and read each file it saves. On a
second pass (the owner put the label back), the comments since your last
`submit` comment are what to change.

**`{{l.taskBreakdown}}`** asks for a work item an agent can build without asking
anything. Rewrite its description with `agent.ts describe <key> <file.md>`
(the old one is kept in a comment), keeping what the owner wrote that still
holds, and its title as "Writing a work item" says, in this shape:

- the problem or goal in a paragraph, with the spec, design and parent it
  belongs to (`Part of {{KEY}}-12`, a {{design.name}} spec by path);
- `### Scope`: what to build, concretely enough to start on;
- `### Not in this item`: what a reader might expect that belongs elsewhere;
- `### Acceptance`: observable checks a reviewer can tick{{note:acceptance}};
- `### Verify`: how to show it works (the test, the smoke flow, the
  simulator flow);
- `Blocked by {{KEY}}-…` when something must land first, also set as a
  Linear relation (`agent.ts blocked-by <key> <keys>`).

Set the product labels it needs, one from each group (`agent.ts labels <key>
-area/api +area/app +platform/web`): its `area`, its `platform`, its `repo`
when it isn't {{home}}, and `{{l.needs}}<thing>` when it can't be
checked without it.

Work too big for one PR of a day or less becomes **slices**: work items of
their own beside the item, never sub-issues of it. Set the item's labels
first, then create each slice with `agent.ts create <key> <file.md>` (first
line `# <title>`, written as "Writing a work item" says). A slice is made in {{state.backlog}}, with
the item's project, priority and sprint, and its product labels (those
Linear hasn't retired), `{{l.focus}}` and `{{l.needs}}<thing>`.
`--labels=area/api,-platform/web` changes the labels for one slice: a label
takes the place of the item's in the same group, and `-<name>` leaves one of
the item's off. `--priority` gives it another priority. `--blocked-by` names
what it waits for: other slices, and whatever blocks the item.

The item doesn't stay behind to hold its slices. It ends one of two ways:

- **One slice finishes the work**, every other slice landing before it: the
  item becomes that slice. Don't create it. Rewrite the item as it with
  `agent.ts describe <key> <file.md> --title="<the slice's title>"`, then
  `agent.ts blocked-by <key> <the slices it waits for>`. Whatever waited on
  the item, and every older name for it, then waits for all of the work.
- **The work ends in several slices at once**: create them all, and finish
  with `agent.ts submit <key> "<summary>" --replaced-by=<every slice's
  key>`. Whatever waited on the item then waits on the last slices (those no
  other slice waits on), and the item is closed as {{state.cancelled}} with a comment
  that lists them. A closed item blocks nothing, so never close one any
  other way.

Don't create work outside the item you hold.

**A merged technical design.** This job is never handed out by `next`, and
no work item asks for it: the run is started on the pull request that merged
the design in {{design}}, whose title starts `[technical-design]`, and
its prompt names it. The pull request is the job. Run no `next`, `more` or
`finish` for it: nothing is claimed, and it writes no heartbeat. The design's
"Proposed issue sequence" is already cut and written by the architect: you
copy it into work items, you don't redesign it. You make and change the work
items yourself, in the tracker. A pull request that merged two designs is
this job twice, once for each.

What to do is worked out from what is filed already, never from what one pull
request changed. So the job is safe to do again, after a run that stopped,
after a merge nobody ran it for, and in any order.

1. **Read the design on `{{base}}` and check it.** Clone {{design}} beside
   your checkout and open `features/<slug>/tech-design.md` on `{{base}}`: the
   file as it stands there, not as one pull request left it. Run
   `node ../swarm/design.ts check` on it, then read each entry for what a
   program can't check: an acceptance check that isn't the spec's, a term or
   another entry's number left unexplained. If either finds a fault, see "An
   entry you can't file as written" below, and file nothing.
2. **Find the spec's project, or make it.** Use the project the design's work
   is in already; else the one named after the spec's title (its first `# `
   heading); else make a project of that name. Never use a project that is
   completed or canceled. If two open projects have the name, say so on the
   pull request and file nothing.
3. **Match each entry to its work item by title.** Look among the items whose
   description names this design
   ("Technical design: `features/<slug>/tech-design.md`"), in any state,
   closed and archived ones too. An entry's item is the one with its title.
   Don't match by the entry's number: it moves when an entry is put in before
   it.
4. **Report a match that is unclear, and write nothing for it.** That is: two
   items with one entry's title; an entry with a title no item has, while an
   open item filed from this design has a title no entry has (the entry may be
   that item under a new title); an item whose entry was taken out of the
   design. Say which entries and items in the comment of step 10. Don't guess,
   and don't cancel or close anything: that is the owner's.
5. **File what is missing.** An entry with no item gets one in
   {{state.backlog}}, in the project, in the current cycle: the entry's title;
   its goal paragraph; a line "Technical design:
   `features/<slug>/tech-design.md` in {{design}}, entry <n>, as merged by
   pull request <m>. Spec: `features/<slug>/spec.md`."; its body with each
   `####` heading made `###`; and under `### Design`, every contract its
   "Contracts" line names, in full, since a builder's sandbox may not reach
   {{design.name}}. The Labels, "Waits on", "Contracts" and "Runs" lines are
   for filing and stay out of the description. Give it the labels of its
   Labels line. File the title as written, whatever the title check says. An
   entry with `Runs: after the project merges` is filed outside the project,
   so it doesn't hold the project's pull request.
6. **Leave what is unchanged.** An item whose entry reads as it did when the
   item was filed is left alone, whatever state it is in. That holds when
   somebody has edited the item by hand: compare the entry with what was
   filed, not with what the item says now, and never overwrite a hand edit
   for an entry that did not change. What was filed is the design as the pull
   request named in the item's line merged it
   (`git log -p -- features/<slug>/tech-design.md`).
7. **Update a changed entry in place when nobody has started its item.** Not
   started means in {{state.backlog}} or {{state.unstarted}}, with no agent's
   lock, nobody assigned and no open pull request that names it. First put
   the item's title and description, as they were, in a comment on it. Then
   rewrite the description from the entry, with this pull request in its
   line, and set its labels. If the item had also been edited by hand, say so
   in the comment of step 10.
8. **File a follow-up when the item is started or done.** Leave the item as
   it is. Make a new item, "Apply the design's change to "<title>"", that
   starts "Follow-up to <key>", shows only what changed in the entry, part by
   part, and then gives the entry whole as it reads now. Relate it to the
   first item, and make it wait on that one only while that one is open. A
   follow-up nobody has started is itself updated in place when the entry
   changes again, so an entry never has two waiting. File none with nothing
   in it.
9. **Set the blockers as "Waits on" says.** Each item is blocked by the open
   items of the entries its "Waits on" names, and by any keys it gives; a
   follow-up stands for its entry with the item it follows. Add what is
   missing to an item nobody has started. Take away only a blocker that the
   design no longer has between two items filed from this design, and touch
   no other relation. On a started item change nothing, and report it.
10. **Compare, then comment.** Read every item you made or changed against
    the design, line by line, and correct what differs: a tracker may store a
    list or a table its own way, but no line may be missing or changed. Then
    comment on the pull request. Start the comment "Filed", and list each
    entry's number with its key under what was done with it: filed, follow-up
    filed, updated in place, left. Under "To look at" put every match of step
    4, every hand edit of step 7, and every label or blocker you could not
    set. Write the comment to a file and post it with
    `gh pr comment <n> --repo {{design}} --body-file <file>`: its backticks
    would be run inside a shell's quotes. End the run.

**Look at an item again just before you write to it.** An item somebody took
since you first read it is started: it gets step 8, not step 7.

Move nothing to {{state.unstarted}}: that is the owner's approval.

Updating an item nobody has started, instead of a follow-up for every change,
is the coordinator's choice of 31 December 2026: changed designs had filed
dozens of follow-ups that repeated their items. The owner may say otherwise.

**An entry you can't file as written** (what `design.ts check` lists, and
what you found yourself) goes back to the architect, not to a person. File
nothing, and say in one comment on the merged pull request which entries, and
what each lacks (from a file, with `--body-file`). An architect run fixes the
design in a new pull request that edits it, and its merge starts a pm run
again. Change no entry's scope, acceptance or design yourself.

A "Task breakdown: <slug>" work item stood for this job until 31 December
2026, and a "Technical design: <slug>" one for the design. Neither is filed
now. Do the job for one still open as above, from its design on `{{base}}`,
and say in a comment on it what you filed; the owner closes it.

**`{{l.design}}`** asks for the breakdown and the design. Clone
{{design}} beside your checkout, read its `README.md` and
`AGENTS.md`, and open one PR there (`{{l.pr}}` is not for it: the owner
reviews and merges design PRs) that adds `features/<slug>/spec.md` from
`features/_template/` with `status: Draft` in its frontmatter and its wireframes,
`wireframes/NN-<screen>.html`, at the sizes the README gives. Render each
wireframe to PNG (`npx -y playwright screenshot --viewport-size "1440, 900"
--full-page file://$PWD/<file>.html <file>.png`, or 390 × 844 for a phone
frame) and attach the PNGs to the work item (`agent.ts attach <key>
<file.png>…`), so the owner can review in Linear. The rewritten description
points at the spec by path and at the PR. Neither the spec nor the PR has open
questions: decide what has a likely right answer and record it under the spec's
"Decisions". One that is really the owner's ({{design.name}}'s `AGENTS.md`,
"Questions for the owner") is asked before the PR opens, with
`agent.ts needs-human <key> "<question>"`, which moves the item to {{state.needsHuman}},
and the tick moves on.

**Done:** `agent.ts submit <key> "<summary>"` comments the summary (what
changed, the slices, and the design PR),
takes off `{{l.taskBreakdown}}` or `{{l.design}}`, and your lock. With
`--replaced-by` the item is {{state.cancelled}} as well, and with `--filed` it is {{state.completed}} and
keeps its label. A breakdown that isn't finished when the tick ends stays locked until
`finish`, keeps its label, and the next pm tick carries it on from the
comments and the PR.
