# UI review after the merge

2026-11-30. Approved by Eric, with his decisions on the open questions
("Decisions", at the end). "Rollout" says what is built. It changes step 9 of
[Roles and functions](2026-11-29-roles-and-functions.md) (ui-review). Most of
it is this repository's; two sections are getcouchy/couchy's and one is
getcouchy/agent-runner's.

## Intent

An agent should click through nearly everything that changes the app, not
only the work someone remembered to label. Today ui-review checks a pull
request before it merges, when its work item is labelled `platform/web`. That
has two problems: the label misses most of the work, and checking every pull
request before its merge would cost more ui ticks than the swarm has.

The idea: **pull requests merge as they do today, and ui-review walks what
merged, in batches.** Its queue is the Review state, which already holds every
merged work item that changes what people see. A ui tick starts the app once
on `main` and walks item after item. A pass stays in Review for the owner with
screenshots. A fail goes back to Todo with the steps to reproduce it. The
tools work out the newest commit on `main` with nothing unwalked or failed
before it, and pre-prod's tag takes that commit.

## What was found

Counted on 2026-11-30.

**The label misses the work.** getcouchy/couchy had five open pull requests.
None was queued for a ui-review:

| Pull request | Work item's labels | Changes the app |
| --- | --- | --- |
| #3006 find's keyboard shortcuts | `area/app` | yes |
| #3002 Library › Lists | `area/app` | yes |
| #2997 Only when from the `{ \| }` key | `area/app` | yes |
| #2949 the result picks its desk view | `area/app`, `kind/refactor` | meant not to, which is worth a walk |
| #2980 update a server's couchy-agent | `repo/couchy` only | no |

Of the 250 most recently updated work items in progress or finished, 93 carry
`platform/web`, 55 carry `area/app` without it, and 61 carry neither an area
nor a platform. No pull request has ever carried `swarm/ui`, so ui-review has
not yet run for real.

**A gate on every pull request would need more ticks than there are.** `main`
took 538 merges in the week from 2026-11-23, about 77 a day, and about 450 of
them changed app source (a rough count by path). One ui agent taking one job
per 20-minute tick does at most 72 jobs a day, and a pull request needs a new
verdict after every push. Each job also checks out a branch and starts the app,
which takes about five minutes.

**The queue already exists.** When a pull request that closes a work item
merges, the sweep moves the item to Review unless its labels say it is backend
work (`needsQA` in `lib/rules.mjs`: it carries `swarm/qa` or one of
`qa.labels`, or none of `qa.skipLabels`). An item with no labels goes to
Review, so this rule already fails safe. Review held 80 items, the oldest
from 2026-11-23, and 55 of them had never been walked.

**The walk already exists.** getcouchy/couchy's `verify-review-queue` skill
starts the app on seeded data at `main`, clicks through each item's acceptance
at desk and phone width, posts a comment with screenshots and a `qa-verdict`
label (`pass`, `partial`, `fail`, `not-judged`), and sends a failure back to
Todo. It runs only when the owner asks, and never in a tick.

**`main` is already the branch nothing ships from.** Pre-prod runs the commit
someone tags `preprod-*` (`tools/ci/preprod-tag.sh` picks the newest commit on
`main` whose CI passed). Prod changes only on Promote, from a commit pre-prod
ran.

## Goals

1. Every merged work item that changes what people see is walked in a browser
   by an agent, with no label needed to ask for it.
2. No pull request waits for a ui tick. Builders, reviews and auto-merge work
   as they do today.
3. One start of the app serves many walks.
4. The owner's Review queue shows what an agent has walked and what it found.
5. Pre-prod's default commit has no unwalked or failed work in it.

## Non-goals

- A `dev` branch ("What was considered").
- Replacing the owner's QA. A pass stays in Review, and Done is still the
  owner's move.
- The iOS app itself. A ui tick walks the web app, whose phone layout stands
  in for the phone. A criterion only the simulator can show is `not-judged`
  and waits for the owner.
- Changing which work goes to Review. `needsQA` stays as it is.

## The change

### ui-review works on merged work items

| | Today | Proposed |
| --- | --- | --- |
| Works on | an open pull request (`on: 'pull'`) | a work item in Review (`on: 'item'`) |
| Which ones | the work item is labelled `platform/web` (`uiReview.labels`) | every item the sweep moved to Review |
| Checks out | the pull request's branch | `main` |
| Locks | no | yes, in Review (`holds: ['qa']`), so two ui ticks never walk the same item |
| Verdict | `ok` or `changes`, as a pull request review | `pass`, `partial`, `fail` or `not-judged`, as a comment and a label on the work item |
| Gates | the merge of a pull request labelled `swarm/ui` | nothing; it feeds the verified commit (below) |
| A failure | is the pull request's fix job | moves the item back to Todo, where `start` offers it as work that came back from QA |

**Candidates.** Every work item in the `qa` stage, oldest last merge first.
One isn't taken when:

- it carries `swarm/tech-design` or `swarm/design` (a design that waits for
  the owner's merge, not shipped work);
- it carries `swarm/hands-off` or another agent's lock;
- it has a ui-review verdict newer than its last merged pull request;
- this session opened or pushed to a pull request that closes it (never two
  roles on the same work).

The order is by merge, not by focus, because the verified commit moves only
when the oldest unwalked merge is walked.

**The job.** It names the item, its merged pull requests, and any earlier
failure comment, which the walk checks first. It says to walk the item's
acceptance checks (`agent.mjs show <key>`) as the repository's `AGENTS.md`
describes, at 1440 × 900 and 390 × 844, on the app the tick already has
running if that app's commit contains the item's last merge.

**Done.**

```bash
node ../swarm/agent.mjs done COU-1088 --as=ui-review --verdict=pass --at=<commit walked> --body=<what you checked.md>
```

The tools then:

1. refuse it if `--at` doesn't contain the item's last merge, so a stale
   checkout can't pass new work;
2. post the body as a comment that ends with the marker
   `<!-- agent: claude-ui-1 ui-review: pass at 1a2b3c4 -->`;
3. set the item's verdict label, taking any earlier one off;
4. on `fail`, move the item to Todo;
5. take the lock off.

Screenshots go on the item with `agent.mjs attach`, as now.

| Verdict | When | The item |
| --- | --- | --- |
| `pass` | every check seen working | stays in Review for the owner |
| `partial` | nothing failed, but the seeded data couldn't show some checks | stays in Review |
| `not-judged` | a browser can't show it at all (an iOS-only sheet) | stays in Review |
| `fail` | a check seen failing | back to Todo, with the steps to reproduce it |

**A verdict is current** while its comment is newer than the item's last
merged pull request. When a fix merges and the sweep moves the item back to
Review, the sweep takes the old verdict label off, so a label always describes
what is on `main`.

**Batches are the tick's own loop.** A finished job doesn't end a tick. A ui
tick starts the app once and takes jobs until its time is spent. The `ui` role
gets a longer tick of its own (`"tick": { "minutes": 60, "ceiling": 90 }`,
which a role may already set), since each tick pays about five minutes to
start the app. Several ui ticks can run at once: each has its own app, and
the locks keep them apart.

**How to walk is the repository's.** The protocol says what a ui-review is
and what `done` takes. Starting the app, the seeded data, the people to sign
in as and the known traps are the repository's `AGENTS.md`, as today.

### The pre-merge gate goes

The `swarm/ui` label, ui-review's `gate`, the sweep's `tend` that puts the
label on, the note in `start`'s job that tells a builder to add it
(`uiNote`), and the `uiReview.labels` setting are removed. `reviewed` is
review's gate alone again. No pull request has ever waited on this gate, so no
merge behaves differently (decision 1).

### The verified commit

```bash
node ../swarm/agent.mjs verified --repo=getcouchy/couchy
```

prints the newest commit on the base branch that is older than every merge
still waiting, how many merges behind the head it is, and what holds it:

```json
{ "commit": "1a2b3c4", "behind": 23, "heldBy": [{ "item": "COU-1088", "pull": 3002, "why": "not walked" }] }
```

A merge waits while its work item:

- is in Review with no current verdict (`not walked`);
- came back from QA, the ui-review's or the owner's, and is in Todo, In
  Progress, In Review or Needs Human (`failed`);
- is back in Review after a fix, with no verdict since (`fix not walked`).

An item with `pass`, `partial` or `not-judged` doesn't hold it. Neither does
one in Done, Canceled or Backlog, so the owner can always let a commit
through by moving the item. Work that never goes to Review (backend work, the
parts of a split item) doesn't hold it either.

The sweep puts one line on the Agent desk: the verified commit, how far
behind `main` it is, and the item that holds it.

### The sweep

- **Merged work waiting for a UI review** is a new desk section: an item in
  Review with no current verdict for longer than `sweep.uiReviewHours`.
- **Waiting for your review** lists only the items with a current verdict,
  with the verdict in the line. Today it lists everything in Review.
- The lock check accepts a lock in Review, through ui-review's `holds`.

### Failed work comes first

`start` offers an item that came back from QA before new work, and a builder
takes it whether or not it is in focus (decision 4). The job already tells the
agent to fix only what the comment says failed (`returnedFrom` in
`lib/work.mjs`). Without this, one failure could hold the verified commit for
as long as the item waits in Todo.

### Settings

```json
"uiReview": { "verdicts": "qa-verdict" },
"sweep": { "uiReviewHours": 12 },
"roles": { "ui": { "functions": ["ui-review"], "tick": { "minutes": 60, "ceiling": 90 } } }
```

`uiReview.verdicts` names the tracker's label group that holds the four
verdict labels. `uiReview.labels` goes, and `config.mjs` says so when it meets
one.

### The documents

All through the templates, then `npm run docs`:

- `templates/functions/ui-review.md`: the section "UI ticks", rewritten for
  the above.
- "Where the work is": Review is "waiting on a ui tick's walk, then the
  owner's". "Nothing takes work out of Review but the owner" gains "and a
  ui-review that fails it". "In a tick, Review is off limits" becomes "only a
  ui tick takes work in Review".
- "The labels": the `swarm/ui` row goes.
- LIFECYCLE.md, step 8 (QA): a ui tick walks first, then the owner. "Who
  checks what" gains "It does not do what the work item said, in a browser:
  ui-review, 8". "Going back" gains "ui-review to Builder: a check fails,
  back to Todo with a comment".

This loosens a rule (what may take work out of Review), so its pull request
follows PROTOCOL.md, "The exceptions". The owner asked for it.

## getcouchy/couchy

- **`AGENTS.md`** says how a ui tick walks: the `verify-review-queue` skill's
  steps for starting the app, clicking through and judging.
- **The skill** gains a short section for ticks: one item at a time from
  `next`, the verdict through `agent.mjs done` in place of its own Linear
  calls, no report in chat, and the app stopped when the tick ends. Its line
  "never in a swarm tick" goes. Run by the owner, it works as it does today.
- **`tools/ci/preprod-tag.sh`** with no argument starts from
  `agent.mjs verified`'s commit and takes the newest commit at or before it
  whose CI passed. It prints what holds the verified commit. With a ref it
  tags that commit, as today, which is the way past a held commit (decision 3).

## getcouchy/agent-runner

`ticks.yaml` decides how many `role: ui` ticks run and how often. Two run
from the start (decision 5), each with a name and label of its own
(`claude-ui-1`, `claude-ui-2`). Change the number from what step 2 of the
rollout measures.

## What was considered

- **A `dev` branch that pull requests merge to, with passing changes merged
  on to `main`.** Changes can't be promoted one by one: with about 77 squash
  merges a day, many in the same files, a passing change usually sits on top
  of an unwalked or failing one. What can move is a point in history, and a
  commit says that as well as a branch does. A branch would also move the
  swarm's base branch, five workflows that trigger on `main`, the check that
  a migration on `main` never changes, `preprod-tag.sh`, Promote's guard,
  branch protection and auto-merge. And `main` already ships nothing by itself.
- **A ui-review before every merge.** It needs more ui ticks than the swarm
  has ("What was found"), and it never sees two pull requests working
  together.
- **Choosing the work by the paths a diff touches.** The Review state's rule
  already takes everything but labelled backend work, and unlabelled work
  goes to Review. A path rule would be a second rule for the same question.

The cost of walking after the merge: a failure is on `main` when it is found,
and later work builds on it. The verified commit keeps it out of pre-prod, and
"Failed work comes first" keeps it short.

## Testing

- The contract test covers ui-review as it covers every function: `candidates`
  writes nothing, its template exists, `holds` names a real stage.
- ui-review's own: each reason an item isn't taken; oldest merge first; a
  verdict older than the last merge doesn't count; `done` refuses an `--at`
  that lacks the last merge; `fail` moves the item to Todo and the other three
  don't; a second verdict replaces the first one's label.
- `verified`: nothing waiting gives the head; an unwalked item, a failed one
  and a fixed one not yet walked each hold their merge; Done, Canceled and
  Backlog release it.
- `agents.test.mjs` passes unchanged but for `start`'s order, which gets
  scenarios of its own in step 5.

## Rollout

Each step is a pull request of its own.

1. **ui-review on work items** (this repository; PROTOCOL.md, "The
   exceptions"). The function, its template, its tests, the settings, and the
   pre-merge gate's removal. The sweep's two desk sections. Built, with these
   choices:
   - **Whether an item waits is read from its labels**, not from its
     comments and pull requests: it waits while it is in Review with no
     `pass`, `partial` or `not-judged` label. Finding the work then costs no
     request per item, where reading each item's merges and comments would
     cost about three, on every `next` and every sweep. The sweep keeps the
     label true: a merge takes it off, whoever moved the item to Review. A
     `fail` label on an item in Review is from before its fix, so that item
     waits.
   - **The order is the tracker's**: the item longest in Review first, by
     when it last changed, which is its merge unless someone has edited it
     since. Reading every item's merges to order them exactly would cost the
     same requests.
     Changed after the first ui ticks ran, on 2026-11-30: the order is now
     the sweep's record of each item's merge (step 3), oldest first, from one
     read of the desk. By the tracker's order, seventeen items were walked
     in the first hour while the one holding the verified commit (changed
     later, merged earlier) waited its turn, and the commit stayed 590
     merges behind.
   - **`done` checks `--at`** with GitHub's compare of the two commits, for
     the one item, and takes its verdict without the check where no merged
     pull request is linked to the item.
   - **A work item's own verdict marker** carries the commit:
     `<!-- agent: claude-ui-1 ui-review: fail at 1a2b3c4 -->`. A `fail` is
     among the feedback `start` hands the builder who takes the item back;
     an agent's other comments still are not.
   - **A ui tick's lock is on a closed item**, so `finish` and the sweep's
     lock checks read Review as well as the open items.
   - **The owner's desk section** leaves out what a ui tick takes first only
     where some role runs ui-review; elsewhere it lists all of Review, as
     before.
   - The sweep's `tend` hook, which only ui-review used, is gone with the
     pre-merge gate.
2. **The walk in a tick** (getcouchy/couchy). `AGENTS.md` and the skill. Then
   two ui ticks run for two days. Measure the items walked per tick, and read
   every `fail` by hand to see how often it is right.
3. **The verified commit** (this repository). `agent.mjs verified` and the
   desk line. Nothing reads it yet. Built, with these choices:
   - **The sweep works it out, and `agent.mjs verified` reads what the sweep
     last wrote** on the repository's Agent desk. The sweep is what sees
     every merge, so the command costs two requests and needs no
     `AGENT_NAME`. It exits 1 when no commit has been recorded.
   - **The sweep keeps one record for each item that waits**: the first pull
     request merged since a verdict last stood on the item, with its merge
     commit, in the desk's state. The commit then costs three GitHub
     requests a run and none of the tracker's. Work that was in Review, or
     failed, before the records began gets one from its links, once.
   - **An item that came back from QA holds the commit whoever sent it**: a
     record whose item is in Todo, In Progress or Needs Human again. So the
     owner's own send-back holds it too, with no label needed.
   - **An item the owner marked `swarm/hands-off` in Review holds it**: no ui
     tick walks it, but what is built from `main` still has it unwalked.
   - **An item in Review with no merged pull request linked** can't be
     placed. It holds nothing, and the desk and the command name it
     (`unplaced`).
   - Two metrics, on the dashboard: `swarm_verified_behind` and
     `swarm_verified_held_by`.
4. **Pre-prod takes it** (getcouchy/couchy). `preprod-tag.sh`, once the queue
   is under a day old, so the 55 items waiting today don't pin pre-prod to
   last week.
5. **Failed work comes first** (this repository). `start`'s order. Built,
   with these choices:
   - **An item is back from QA** when it carries the `fail` label, or the
     sweep holds a record for it (step 3) and it is in Todo or In Progress
     again. So the owner's own send-back counts, and telling costs one read
     of the desk's comments for each repository in a command, not a read of
     every ready item's links. A desk that can't be read leaves the label to
     say.
   - **It is taken in focus or not**, by every role that runs `start`, since
     `start` takes nothing else outside focus. Among several, the usual
     order decides: priority, what waits on it, age.
   - **Across repositories** one that came back anywhere comes before new
     work in the home repository.
   - **The queue a line records** counts them, first, so agent-runner's
     refill starts runs for them; and the desk's "Waiting for an agent"
     lists one that nobody has taken.

## Decisions

Eric's answers, 2026-11-30:

1. **The pre-merge gate goes.** It never ran, a function works on pull
   requests or on work items and not both, and a failure found after the
   merge is back in Todo within a tick.
2. **A pass stays in Review**, with its verdict, for the owner to move to
   Done from a view filtered by verdict. Sending a pass straight to Done is
   one change to make later, once step 2 shows how far a pass can be trusted.
3. **Unwalked or failed work holds pre-prod's default tag**, from step 4, with
   `preprod-tag.sh <ref>` as the way past it.
4. **Work that came back from QA comes before new work, for builders too.**
   It is the only thing that keeps one failure from holding the verified
   commit for days.
5. **Two ui ticks**, at 60 minutes each, until step 2's numbers say otherwise.
