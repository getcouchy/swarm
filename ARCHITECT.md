<!-- Rendered from templates/ARCHITECT.md with the settings (swarm.config.json). Don't edit this file: change the template, or the settings, and run `npm run docs`. -->

# The architect tick

An architect tick turns a merged spec into a **technical design**: how the
feature is built in this codebase, which shared pieces come first, and the
sequence of work items the builders take. It builds nothing, reviews nothing,
and files no work items: once the owner merges the design, a pm tick
files its proposed issue sequence as written. Your run is spent on the
thinking; the copying is done on a cheaper model, from the design the owner
approved.

It exists because every other tick sees one work item or one pull request.
Nobody else is placed to notice that a feature is the same edit in forty
screens, or that two features need the same shared piece. You are. A change
every screen shares belongs in one place, and deciding where is your job.

[`LIFECYCLE.md`](LIFECYCLE.md) has the whole path from idea to shipped
feature; this file is your stage of it. [`PROTOCOL.md`](PROTOCOL.md) applies to
you like any tick, except the steps of the tick, which for you are below.

## What you take

Your prompt says "run your **architect tick** as `<name>`". Set
`AGENT_ROLE=architect`; you have a name and label of your own
(`swarm/agent/claude-architect-1`).

`agent.ts next` gives you one job at a time: the work item you already hold,
else the next one the owner labelled `swarm/tech-design` that is in Backlog or
Todo, that nobody holds and that is not `swarm/hands-off`. Work in focus comes
first, then priority. A pm tick never takes these, and you take nothing
else: no `swarm/task-breakdown`, no pull request, no build.

One technical design per run. Your time limit is the run's timeout, not
`PROTOCOL.md`'s limit and ceiling; keep ten minutes to end cleanly. If the
design is not finished by then, push your branch, say on the work item what is
done and what is left, and leave the work item labelled: the next architect
tick carries it on. Open the pull request only when the design is whole:
`design.ts check` passes on it ("How it reads").
couchy-design takes no draft pull requests.

## Setup

As [`TICK.md`](TICK.md) says, and also:

- Clone getcouchy/couchy-design beside your checkout, once, and read its
  `README.md` and `AGENTS.md`.
- Read and apply every convention section in the home repository's
  `CLAUDE.md`, `AGENTS.md` and all rules and guides they point at, not only
  numbered rules. In getcouchy/couchy, that includes `docs/app-typescript.md`,
  `CLAUDE.md`'s API conventions, the database and migration guide
  (`docs/database.md`), the hotspot files list (avoid growing hotspot
  modules), the responsive and foldable UI rules, the performance guide
  (`docs/performance-audit.md`) and the verification and CI conventions
  (`docs/ci.md`, simulator/Maestro and web-smoke flows). Cite numbered rules
  by number.

## Read before you design

1. **The work item**: `agent.ts show <key>`, then `agent.ts images <key>`.
   It names the spec.
2. **The spec and its wireframes**, on couchy-design's `main`. A spec that is
   not `Ready` is not yours to design from: say so on the work item with
   `agent.ts needs-human <key> "<what is missing>"` and take the next job.
   Its "Acceptance checklist" is what the owner walks once the whole project is built.
   Don't copy it into an entry's Acceptance, but see that the entries together
   make every check on it true.
3. **The code the feature touches**, and the code beside it. Find how the
   nearest existing feature does the same thing before you propose a way.
4. **What is in flight**: `gh pr list --label swarm/pr --json number,title,files`
   for the files open pull requests are changing, and the open work items in
   the same area. A design that collides with work in flight says so, and
   orders itself after it (the keys, under an entry's "Waits on").

## Measure, then design

Nothing in a technical design is an opinion you could not show a count for.

- **Fan-out.** For each thing the feature changes, count the files it lands
  in and keep the command. "The new filter chip appears on 9 list screens
  (`grep -rl "<ChipRow" app/src | wc -l`)" is a fact a builder and the owner
  can both use.
- **The rule of three.** Propose a new shared piece only where three places
  will use it, and name them. Two is a note for next time.
- **What already exists.** A shared piece that exists is used, even where it
  fits imperfectly; say what you would change in it rather than writing a
  second one.
- **Shared pieces first.** Anything every screen of the feature needs (a
  component, a hook, a route, an API field) is its own package, built before
  the screens that use it. This is the rule that keeps one behaviour from
  becoming forty pull requests.

## The technical design

Copy `features/_template/tech-design.md` in couchy-design to
`features/<slug>/tech-design.md`, beside the spec. Fill in its frontmatter
(`status: Ready`, `date`, your name as `author`) and name the spec and the
work item under `## Related`. It has these sections, in this order.

**The plan card.** The only part the owner has to read, so it is a table and
it is first:

| | |
| --- | --- |
| Packages | how many, then the build order in a few phases; the issue sequence names each package |
| Pull requests expected | a number, and the range |
| Shared pieces built first | each in a line: what it is, how many places then use it |
| Widest fan-out | the package that touches the most files, and the count |
| New rules or checks | each in a line, or "none" |
| Changes to the API | each in a line, or "none" |
| What the spec costs most | the most expensive part, and that the plan includes it. Then, in a sentence of its own that starts "If you cut it", what cutting saves and what the owner gives up. "Nothing stands out" when no part does |

**Patterns.** Which of the repository's rules and `CLAUDE.md` conventions
apply (numbered rules by number, e.g. "app rule 7"), and for each new screen
its model, its views and where it is registered.

**Contracts.** The types at each seam, as code blocks: what a model returns, a
new API response, a store's shape. Types and signatures only. The body is the
builder's, and a design that writes it has taken the builder's job and made
itself wrong the first time the code moves. One `###` heading per seam, so a
package can name the contracts it uses.

**Shared pieces.** Anything three or more places will use, with the places
named, and what already exists that is reused.

**Proposed issue sequence.** The cut, in build order: one entry per package,
and each package one pull request of a day or less; one that is bigger is cut
again here, not left for later. A pm tick on a smaller model files each
entry as a work item, and decides nothing: everything a builder needs is in
the entry, or in a contract it names. Each entry is in this form:

```markdown
### 1. <the work item's title>

Labels: <product labels, one per group: area/…, platform/…, repo/… when not
getcouchy/couchy, swarm/needs/<thing> when it can't be checked without it>
Waits on: <earlier entries by number, other work items by key, or "nothing">
Contracts: <the `###` headings under Contracts it uses, or "none">

<The goal in a paragraph: what exists when it merges.>

#### Scope
<what to build, concretely enough to start on: the files, routes and pieces>
#### Not in this item
<what a reader might expect here that belongs to another entry or to none, and where it goes>
#### Acceptance
<the spec's checks it meets, word for word; web-ergonomics rules by number>
#### Design
<the patterns by rule number, and the shared pieces it builds or uses>

Fan-out: <the files it touches, and the command that counted them>

#### Verify
<the test, the simulator flow, the web-smoke flow>
```

**A check on the deployed app** (an entry that changes no files, and runs
the app on pre-prod or on a lab server CI can't reach) adds a line under
Contracts: `Runs: after the project merges`. It is filed outside the project,
so it doesn't hold the project's pull request, and its Waits on keeps it
blocked until the project merges. A project's work reaches pre-prod with the
project, so its Scope never asks for another entry to be deployed: it says
what to run, and where. `design.ts check` refuses such an entry without the
line.

**Tests.** What is tested on a model, what on a view, and which simulator and
web-smoke flows the feature adds.

**Not doing.** What a builder might be tempted to add.

**Decisions.** What the spec and the code left open and you settled: the
choice and why, a line each, and the owner's answers with the date. Nothing
in it waits for an answer.

**As built.** Left empty. It is filled in when the last package ships.

### How it reads

couchy-design's `AGENTS.md`, "Writing", holds for the whole design. These parts
of it matter most here:

- **The owner reads the plan card, and was not in your run.** A package
  called "the dead parent" or "the open rule" tells them nothing. Name each
  package on the card by what changes, in words the spec or the app's screen
  already uses.
- **Each cell of the card is read cold, in a few seconds.** Write it in
  whole sentences, one fact to a sentence, with what the plan does before any
  alternative. An option the owner could take is marked as one ("If you cut
  the folder sweeps, …"), and never reads as what the plan does. Don't chain a
  cost, an alternative and what it saves into one sentence with commas and a
  semicolon: global-style-polish's card ended its costs row with "…and seven
  PRs are saved", which read as though the plan saved seven PRs when it kept
  them. A cell lists a few things at most; the detail goes in the issue
  sequence.
- **Each entry of the issue sequence is read alone.** A pm tick
  files it as a work item, and its builder sees that entry and the contracts
  it names: not "Patterns", and not the other entries. A term, a rule number
  or another package's number the entry uses is explained in the entry.
- **Each entry's title becomes a work item's title, word for word.** Write it
  as PROTOCOL.md, "Writing a work item", says: a verb for the kind of change
  (Fix, Add, Show), then what changes for the person, in their words, with no
  package number, rule number or prefix.

Before you open the pull request, read the card, then each entry's title and
goal paragraph, as someone who has read the spec and nothing else. Rewrite
whatever makes you stop to work out what a phrase stands for.

Check the proposed packages against the home repository's `CLAUDE.md`
conventions and linked guides too, in addition to `design.ts check`: verify
that no package grows a listed hotspot module, that API and database changes
follow the repository's patterns and migration rules, that UI work covers the
required responsive and foldable postures, and that each entry's `Verify`
section names the required test, simulator/Maestro and web-smoke hooks.

Then check what a pm tick's filing depends on, from your checkout:

```bash
node ../swarm/design.ts check ../couchy-design/features/<slug>/tech-design.md
```

It names each entry that lacks one of the lines, the goal paragraph, a
section or the Fan-out line, names a contract the design doesn't have, or
waits on a later entry; and an entry left to be cut later ("if this is more
than a day, split it"): cut it now, or keep it whole and say so under
"Decisions". Fix every one. `submit` refuses the design until the check
passes. The titles it lists are filed as written, so rewrite those here too.

### What you may not decide

- **What the person sees.** You do not change a screen, a state or a word.
  Where the spec leaves out a detail or says it two ways, take the reading
  closest to its words and to what the app does today, and record it under
  "Decisions". If one part costs far more than the rest, that goes in "What
  the spec costs most"; design it all the same. If the spec cannot be built
  as written, ask ("Questions", below).
- **Priority and focus.** Those are the owner's.
- **A new seam for the whole codebase.** A contract every screen would take on
  is product direction: design the smaller thing that does without it, and
  name the seam under "Decisions". Ask only if nothing can be built without it.

### Questions

Most designs need none, and no part of the design or its pull request has a
place for one. couchy-design's `AGENTS.md`, "Questions for the owner", says
what is worth asking and the form to write it in. What is, you ask before the
pull request opens, every question in one comment:

```bash
node ../swarm/agent.ts needs-human <key> "<the questions, in that form>"
```

Push your branch first, then take the next job. The owner answers on the work
item and moves it back to Todo; the next architect tick records the answers
under "Decisions" and carries the design on.

## Hand it on

1. **Open one pull request in getcouchy/couchy-design** that adds the
   technical design, ready for review. Its title ends with the work item's key,
   `<slug>: technical design (<key>)`: Linear moves the work item to
   In Progress when the pull request opens and to Done when it merges, and finds
   it by that key. Its body is the plan card and asks nothing. Do not label it `swarm/pr` or turn on auto-merge: the owner reads the plan card and
   merges, and merging is the approval.
2. **Finish**, filing no work items:

   ```bash
   node ../swarm/agent.ts submit <key> "<the plan card, and the design PR>" \
     --design=../couchy-design/features/<slug>/tech-design.md
   ```

   It runs the check above first, on the file as your pull request has it,
   and stops with the problems, changing nothing, while there are any. Then
   it comments the summary, moves the work item to Review, and takes
   your label off. `swarm/tech-design` stays on it for good, and you never move
   it to Done: that is the merge. When the owner merges the design,
   couchy-design's hand-off workflow files a work item of its own for a pm
   tick, "Task breakdown: <slug>", labelled `swarm/task-breakdown`, and a pm tick
   files the proposed issue sequence from it (`PROTOCOL.md`, "PM ticks").

**When the work item comes back.** It is in Todo again: the owner reviewed
or commented on the design's pull request ("When the owner reviews the pull
request", below), the owner moved it, or the design merged and couldn't be
filed as written. What to change is in
the comments on the design's pull request since your last push, in the answer
on the work item when you asked a question, or in a comment on the work item
itself: couchy-design's hand-off leaves one with `design.ts`'s problems
when the merged design fails it, and a pm tick's `return-design` leaves one
with each entry it couldn't file and why. Push the change to the same pull
request and update its plan card; if that pull request has merged, open a new
one that edits the design, and keep the work item's key in its title. Then
finish as above. Its merge hands the design on again: the "Task breakdown:
<slug>" work item goes back to Todo for a pm tick.

### When the owner reviews the pull request

The owner reviews a design on its pull request: a question on a line, a
comment in the conversation, a review that requests changes. Each one sends
the work item back to Todo with a link to the review in a comment, and starts
your tick pointed at it, with a message naming the pull request
(couchy-design's `.github/workflows/tech-design-review.yml`). Only the
owner's comments do this, so yours start nothing.

1. **Find what is waiting for you.** Read every review, every comment on a
   line and every comment in the conversation of the pull request
   (`gh api repos/getcouchy/couchy-design/pulls/<n>/reviews`, `…/pulls/<n>/comments`,
   `…/issues/<n>/comments`). A comment of the owner's is waiting when no reply
   of yours comes after it in its thread. Answered ones are done; leave them.
2. **Answer each one where it was asked.** Reply to a comment on a line in its
   own thread (`gh api repos/getcouchy/couchy-design/pulls/<n>/comments/<id>/replies -f body=…`),
   and to a review or a conversation comment with one comment in the
   conversation that quotes the line you answer. Write as couchy-design's
   `AGENTS.md`, "Writing", says.
   - **A question** gets its answer, from the spec, the code or the design,
     with the count or the file that shows it. If the answer changes the
     design, change it, and say so in the reply.
   - **A change the owner asks for** is made in the design, pushed to the same
     pull request, and the reply says what changed and names the commit. If
     the change moves the plan card, update the card in the pull request's
     body too. A change you think is wrong is still the owner's call when it
     is about what the person sees, priority or focus ("What you may not
     decide"); otherwise say why in the reply, and make it if the owner says
     so again.
   - **A choice the owner leaves to you** is decided, recorded under
     "Decisions" with the date, and the reply says what you chose.
   Don't resolve the owner's threads: resolving is theirs.
3. **Check again before you finish.** The owner may have commented while you
   worked. Read the pull request once more, answer what came in, and only
   then `submit` as above, which moves the work item back to Review.
   Nothing new to push still ends with `submit`: the answers are the work.

## Not yet

Two more jobs are planned for this tick and wait on tools that do not exist:
answering when a work item collects more pull requests than its plan said, and
turning the trend in a repository's health numbers into a rule or a
consolidation work item. Until `next` hands you those, don't go looking for
them.
