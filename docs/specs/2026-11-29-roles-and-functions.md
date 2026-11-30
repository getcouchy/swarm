# Roles and functions

2026-11-29. Approved by Eric, with his decisions on the open questions
("Decisions", at the end). Most of it is this repository's; one section is
getcouchy/agent-runner's.

## Intent

Adding a kind of tick should be easy, and today it isn't. A new kind means
editing the function that chooses every tick's job, the list of roles, the
sweep, two rendered documents, a prompt in agent-runner's `ticks.yaml`, and
the guess agent-runner makes about what a tick is.

The idea: **a role is a list of functions.** A function is one kind of work
behind one interface: build a work item, review a pull request, check a pull
request in a browser. A role is what a tick runs as: some functions in order.
A general tick is fix, review, resume and start. A builder is fix, resume and
start, on work in focus only. Keeping auto-merge right leaves the ticks for
the sweep.

Then a new role is a few lines of settings, and a new function is one module
with its own section of the protocol.

## What was found

**Each role is a special case in the code.**

- `next()` in `lib/tick.mjs` is the general tick's five steps in one body of
  about 110 lines. The builder is a `builder` flag checked inside it in two
  places. PM and architect ticks leave it for `nextBreakdown()`, chosen through
  the `REQUEST_KINDS` table in `lib/rules.mjs`. The roles are a list there
  (`ROLES`), with their old names beside it (`OLD_ROLES`).
- The order of the steps is written down three times: in `next()`, in `ORDER`
  in `lib/tick.mjs` (with `-0.5` for resumed work and `-0.25` for work in focus,
  so `nextAcross` can compare repositories), and in `WORK` in
  `lib/commands.mjs`.
- `commands.mjs` records the queue a tick chose from only when the role is
  `general`.

**Every step does the same six things.** Only the rules differ:

| Step today | Finds | Why one isn't taken | Order | Locks | Ends with | The sweep's desk section |
| --- | --- | --- | --- | --- | --- | --- |
| fix | open, non-draft swarm PRs | `fixReasons`, `freeFor`, `isReviewOnly` | mine first, then oldest | the PR | a push | Pull requests that need work |
| hold / merge | open swarm PRs | `mergeHeld`, `mergeReady` | mine first, then oldest | no | auto-merge off or on | Pull requests set to merge that should not be; not set to merge; held from merging |
| review | swarm and review-only PRs | `needsReview`, written this session, `freeFor` | in focus, then oldest | no | a verdict marker | Pull requests waiting for review |
| carry on | drafts in focus, my locked item | `freeFor`, in focus | drafts, then my item | the PR or item | a PR, ready or draft | Unfinished work nobody is on |
| start | ready items in focus | `whyNotClaimable`, blockers, parts done | priority, what waits on it, age | the item, moved to In Progress | a PR that closes it | Waiting for an agent |
| breakdown (pm) | items labelled `swarm/task-breakdown` or `swarm/design` | `whyNotBreakdown` | in focus, then the same order as start | the item, in Backlog too | `submit` | Waiting for task breakdown |
| technical design (architect) | items labelled `swarm/tech-design` | `whyNotBreakdown` | the same | the item | `submit --design` | Waiting for task breakdown (shared) |

**The sweep works out each step's rules again, from the outside.** It
flags what has waited too long, and the desk sections in the last column
match the steps one for one. It also knows one role by name: "a pm tick holds
Backlog work by design" is a special case in its lock check.

**The documents restate the code by hand.** In PROTOCOL.md, "Your tick" lists
the five steps, "Builder ticks" lists four of them again, and the Roles table
is written by hand. TICK.md maps each prompt phrase to an `AGENT_ROLE` value.

**agent-runner has no idea what a role is.**

- A tick's role is a phrase in its prompt ("Run your focus tick"). The agent
  reads that phrase and sets `AGENT_ROLE` itself, as TICK.md tells it to. So the
  role reaches the tools only if the model maps the phrase correctly. The
  builder and pm prompts in `ticks.yaml` still use old names ("focus tick",
  "task-breakdown tick").
- The Slack bot guesses a tick's kind in `Kind()` (`slackbot/cards.go`). A pool
  tick is its pool's kind. A tick with its own prompt is its name without the
  digits. Anything else is `regular`. Refill starts runs only for `regular`
  ticks.
- Bug ticks are a pool. Their steps live in the runner's instructions
  (`runner/internal/instructions/agent-runner.md`, "Bug ticks").
- The runner's metrics list the kinds of job by hand (`Jobs` in
  `report/events.go`: fix, merge, hold, review, implement). A pm or
  architect tick's `task-breakdown` job is recorded but never exported, so
  `tick_jobs_total` and `tick_job_seconds_total` leave those ticks out.

**LIFECYCLE.md already plans more kinds of work.** It lists the architect's
two other jobs (a stopped work item, the daily trend), the digest and the
audit. Each of those would be another special case today.

## Goals

1. A role is settings: an ordered list of functions in `swarm.config.json`,
   plus a few switches. A new role means editing the settings and adding a
   tick to `ticks.yaml`. It needs no code.
2. A function is one module behind one interface. A new function means its
   module, its section of the protocol, its tests and one line that registers
   it. It doesn't touch `tick.mjs`, `commands.mjs`, `sweep.mjs` or
   `reviewed.mjs`.
3. After the port, today's four roles do exactly what they do now. The
   existing tests (`test/agents.test.mjs`) pass unchanged.
4. The tools, the sweep, the documents and agent-runner all read a tick's role
   from one place.
5. No more requests to GitHub or Linear than today, and likely fewer.

## Non-goals

- Changing what any tick does. The order, the rules, the locks and the merge
  gate stay as they are through the port. Each change in behavior comes after
  it, in a PR of its own.
- Functions loaded from outside this repository. A pull request must never be
  able to change the rules that guard its own merge (README, "Settings"). So
  functions are code here, registered in a fixed list. The settings only put
  them together.
- One session doing two functions on the same piece of work. The rule that you
  never review a PR you wrote in the same session stays (LIFECYCLE.md: never two
  roles on the same work).
- Moving bug intake (asking in the Slack thread, filing the bug) into this
  repository. It stays in agent-runner for now.

## The model

| Term | What it is |
| --- | --- |
| **Function** | One kind of work an agent can be handed. It knows how to find its work, why an item isn't its work, what order to offer it in, whether it locks, what done means, and what has waited too long. It hands out jobs. |
| **Role** | What a tick runs as: functions in order, plus switches (scope, heartbeat, pointed runs). It lives in the settings. |
| **Job** | As today: one offer of one item, the JSON `next` prints. It gains a `function` field. Its `job` field keeps today's values. |
| **Snapshot** | What one command has read of one repository. Every function reads through it, so two functions never ask for the same thing twice. |
| **Engine** | Runs a role. It walks the role's functions in order across the repositories, claims, and writes the events. It is what `next`, `more` and `nextAcross` do today, without knowing any function by name. |

```
swarm.config.json                lib/functions/                       lib/engine.mjs
roles.general  ──────────────▶   fix  review  resume  start  ──▶  next / more / finish
roles.builder  (scope: focus)    fix          resume  start
roles.pm                                breakdown
roles.architect                         tech-design
                                        │
                    sweep.mjs     ◀─────┤  overdue()   what has waited too long
                    reviewed.mjs  ◀─────┤  gate()      its part of the `reviewed` status
                    render.mjs    ◀─────┘  doc         its section of the protocol
```

What you described as "get next work item" is `candidates` plus `offer`. The
engine takes the first candidate that can be taken, and claims it when the
function locks. "Complete work item" is `complete`.

The name "function" clashes with JavaScript's own `Function`. In code the
type is `SwarmFunction` and the modules live in `lib/functions/`. Everywhere
else this spec says function.

## The function interface

A JSDoc typedef, as `lib/workitems.mjs` has for trackers:

```js
/**
 * @typedef {object} SwarmFunction
 * @property {string} name        'review': its name in the settings, the events, the metrics and the desk
 * @property {string[]} jobs      the kinds of job it hands out, under today's names ('fix', 'hold', 'merge',
 *                                'review', 'implement', 'task-breakdown'): events and metrics keep reading them
 * @property {'pull' | 'item'} on what its jobs are about
 * @property {boolean} locks      whether taking its job puts the agent's label on
 * @property {boolean} passable   whether the agent may pass over its job (`pass`); auto-merge's take a moment, so no
 * @property {Stage[]} [holds]    the stages a work item may be locked in while it does it. The sweep flags a lock
 *                                in any stage that no function in any role holds.
 * @property {string[]} [needs]   what the sandbox must have, read against AGENT_CAN ('browser'). A tick whose role
 *                                has a function it can't do stops at its first command and says why.
 * @property {string} summary     what it does, for the Roles table ("reviews"); its section of the protocol
 *                                is templates/functions/<name>.md, by its name
 *
 * @property {(s: Snapshot, ctx: Ctx) => Promise<Candidate[]>} candidates
 *   Everything it could act on in one repository, best first, each with why it can't be taken (or null).
 *   Reads only through `s`, and writes nothing.
 * @property {(c: Candidate, s: Snapshot, ctx: Ctx) => Promise<Job>} offer
 *   The job for one candidate: what the agent reads (title, branch, reasons, how, partOf, returned).
 * @property {(job: Job, client: Client) => Promise<void>} [claimed]
 *   After the engine has locked it. start moves a work item in Todo to In Progress here.
 * @property {(ref: string, args: string[], client: Client, ctx: Ctx) => Promise<object>} [complete]
 *   `agent.mjs done <ref>`: what the tools write when the agent says the job is done. Without it, done
 *   takes the lock off, as `more` does today.
 * @property {Record<string, { usage, run, handsTo? }>} [commands]
 *   agent.mjs commands of its own (breakdown: file-design and return-design, from #58). Any tick may run
 *   them, as today. `handsTo` names the function a command hands the work on to (return-design:
 *   tech-design). The commands on any work item (show, images, describe, create, blocked-by, labels,
 *   attach, submit) are every tick's, and no function's: a builder uses `create --sub` to split.
 * @property {(pr: PullRequest, s: Snapshot) => Promise<Gate | null>} [gate]
 *   Its part of the `reviewed` status for one PR, or null when it doesn't apply to that PR.
 * @property {(s: Snapshot, ctx: SweepCtx) => Promise<DeskLine[]>} [overdue]
 *   What of its work has waited too long, for the sweep to put on the desk.
 */

/**
 * @typedef {object} Candidate
 * @property {string | number} ref        a work item's key, or a PR number in this repository
 * @property {string | null} why          null: it can be taken now. Otherwise why not: what `skipped` prints.
 * @property {string | number | null} focus  the item in focus that puts it in focus, or null
 * @property {number} [weight]            how it compares with other repositories' candidates of the same
 *                                        function, higher first (start and review: 1 in focus; auto-merge:
 *                                        1 to turn it off, 0 to turn it on; 0 otherwise). Today's -0.25, and
 *                                        hold before merge in ORDER.
 * @property {boolean} [mine]             my lock is on it already: picked back up, not claimed again
 * @property {object} [read]              whatever offer() needs that candidates() has already read
 *
 * @typedef {object} Ctx      what the engine passes every function
 * @property {string} me
 * @property {Set<string>} can           AGENT_CAN
 * @property {Set<number>} wrote         PRs this session opened or pushed to (`--wrote`)
 * @property {Set<string>} skip          what this session passed over (`--skip`)
 * @property {Date} now
 *
 * @typedef {{ state: 'success' | 'pending' | 'failure', description: string }} Gate
 * @typedef {{ section: string, id: string, text: string, number: string | number, agent?: string, since?: string }} DeskLine
 *   `id` is what the sweep tells one line from another by today (`review:57`, `ready:COU-12`)
 */
```

**Why `candidates` returns every candidate, not only the next one.** Four
readers need the whole list. The engine needs the first one that can be
taken. `next` prints the skipped ones and why. The events line records the
queue. The sweep and refill need to know how much is waiting. One method
serves all four.

### The snapshot

The functions mustn't each ask GitHub and Linear for the same things. Linear
allows 5,000 requests an hour and has a complexity budget, and today one `next`
already reads every open PR's checks, reviews and head commit. A snapshot is
one repository's reads for one command. Each method asks once and remembers
the answer:

```js
/**
 * @typedef {object} Snapshot
 * @property {string} repo
 * @property {() => Promise<PullRequest[]>} pulls          open pull requests
 * @property {(pr) => Promise<{ checks, reviews, pushedAt }>} detail
 * @property {() => Promise<WorkItem[]>} items             open work items, those marked hands-off left out
 * @property {() => Promise<{ of(item): ref | null }>} focus   as focusOf() today
 * @property {(pr) => Promise<ref | null>} pullFocus       the item in focus a PR closes or is part of
 * @property {(item) => Promise<string[]>} blockers
 * @property {() => Promise<Map>} linked                   linkedPulls() of every open PR
 * @property {() => Promise<boolean>} gated                whether `reviewed` is required on the base branch
 * @property {(item) => Promise<object>} returnedFrom      as today
 * ...and the rest of what tick.mjs reads today (sub-issues, what an item blocks, finished parts).
 */
```

Writes never go through it. A function writes only in `claimed` and
`complete`, through the client. The sweep builds the same snapshot, so the
sweep and the functions read the same way.

`queueOf()` re-reads the open items, focus and open PRs after `next` has
already read them. With a snapshot that second read costs nothing, so the
events line gets cheaper.

## Roles in the settings

```json
"roles": {
  "general":   { "functions": ["fix", "review", "resume", "start"], "aliases": ["all"] },
  "builder":   { "functions": ["fix", "resume", "start"], "scope": "focus", "aliases": ["focus"] },
  "pm":        { "functions": ["breakdown"], "aliases": ["task-breakdown", "shape"] },
  "architect": { "functions": ["tech-design"] }
}
```

A role's fields:

| Field | What it does | Default |
| --- | --- | --- |
| `functions` | The functions it runs, in order. Required, at least one, none twice. | |
| `scope` | `focus`: offer only work that is in focus. A builder fixes and merges only PRs in focus. | `all` |
| `heartbeat` | Whether `next` writes the heartbeat on the Agent desk. A bug tick doesn't. | `true` |
| `pointed` | `never`, `allowed` or `required`: whether a run may be handed one item (`next --item=COU-41`). A bug tick is `required`. Comes with pointed runs. | `allowed` |
| `tick` | `{ minutes, ceiling }` for this role. `AGENT_TICK_MINUTES` and `AGENT_TICK_CEILING` still win. | the settings' `tick` |
| `aliases` | Older names that still work for `AGENT_ROLE`. | none |

`general` is the role when `AGENT_ROLE` is unset, as today. `config.mjs` checks
the roles as it checks every other setting: a role with no functions, a
setting it doesn't know, or two roles that claim one alias stops every tool
and says what is wrong. Which functions exist is code, which the settings
can't import without a cycle, so `agent.mjs` checks that before any command
(`checkRoles` in `engine.mjs`), and a test checks the deployment's file.

`roleOf()` reads the settings in place of `ROLES` and `OLD_ROLES`.
`REQUEST_KINDS` goes: which labels breakdown and tech-design take is each
function's own rule.

Those are the roles once auto-merge has moved to the sweep (rollout, step 6).
Until then `auto-merge` is a function of its own, second in both lists, so the
port changes nothing.

Today's four roles as they map onto the functions, during the port:

| Function | Jobs | Locks | Holds an item in | general | builder | pm | architect |
| --- | --- | --- | --- | :-: | :-: | :-: | :-: |
| `fix` | fix | yes | | 1 | 1 (focus) | | |
| `auto-merge` (until step 6) | hold, merge | no | | 2 | 2 (focus) | | |
| `review` | review | no | | 3 | | | |
| `resume` | implement | yes | Todo, In Progress | 4 | 3 | | |
| `start` | implement | yes | Todo, In Progress | 5 | 4 | | |
| `breakdown` | task-breakdown | yes | Backlog, Todo | | | 1 | |
| `tech-design` | task-breakdown | yes | Backlog, Todo, In Progress | | | | 1 |

`resume` is today's step 4: a draft in focus that nobody is on, then the item
I hold with no PR yet. `start` is step 5. Today they are one `implement` job
with a `resumed` flag, which `nextAcross` ranks ahead by `-0.5`. As two
functions, every repository's resumed work comes before any new start, which
is the same order. Both keep handing out `implement`, so the events and the
metrics read them as before; the line's `function` tells them apart.

## The engine

`lib/engine.mjs` replaces `next()`, `nextBreakdown()` and `nextAcross()`:

```
next(role, clients, ctx):
  the checkout preflight, as firstJob() does today: a dirty checkout is the job
  heartbeat, if role.heartbeat
  for each function of role.functions, in order:
    for each repository: candidates = fn.candidates(snapshot(repo), ctx)
      (ctx carries --skip, --wrote and the role's scope; the function applies them)
    of each repository's first candidate with why === null:
      pick the highest weight, then the earlier repository (the home one first)
    if fn.locks and not candidate.mine and claiming:
      claim(candidate.lock); if lost: read every repository again, three times at most
    return fn.offer(candidate), with `repo`
  return none: per repository, the last function's idle() and every candidate's why
```

The command around it adds `then`, `pass` (only if the function is
`passable`) and `minutesToCeiling`, as today. In one repository (`next(gh)`, as
the tests call it), a lost claim moves on to the next candidate instead, as
it does today.

Each function applies `--skip` and the scope itself, rather than the engine
dropping candidates after the fact. That keeps two things as they are today. A
builder never reads the checks and reviews of a PR out of focus. And each
function decides whether something passed over is listed (`start` says "you
passed over it") or left out silently (`fix`).

This keeps today's order exactly. Each function comes before the next one
whatever the repository. Within a function, a repository's own order decides
which candidate it offers. Across repositories, weight decides, and the
earlier repository wins a tie, as `nextAcross` does now.

`more`, `finish`, `claim`, `release`, `needs-human` and `hold` keep their
command lines. Locks and handoffs are the engine's, not any function's.
`more` is the engine with claiming off. `finish` takes the agent's label off
everything.

Two commands are new:

- `agent.mjs done <ref> [args]` runs `complete` for the function whose job is
  on `<ref>`. Each job carries the exact command as a `done` field, like `then`.
  `submit` stays as another name for breakdown's and tech-design's `done`.
  Review gets one too (below), so an agent no longer writes the verdict marker
  by hand. A marker written by hand still counts.
- `agent.mjs roles` prints the roles and their functions as JSON, for
  operators and for agent-runner's check of `ticks.yaml`.

A function's own commands reach `agent.mjs` through it, not through a list in
`commands.mjs`: its usage line and its dispatch come from `commands` (built). So
#58's `file-design` and `return-design` are the breakdown function's, and a new
function brings its commands with it. A command's line names the function it is
of, carries `released` for any lock it took off (`return-design` and
`file-design` take the pm's off, which their lines didn't say before), and, for
a command with `handsTo`, `handedTo`: the item it handed on and the function
that takes it. `return-design` moves the "Technical design" item to Todo, where
tech-design offers it, and parks the "Task breakdown" item in In Progress with
the lock off, where breakdown lists it as skipped and the sweep flags nothing.

## Events and metrics

Every line gets `role`. A line that offers a job also gets `function`. `job`
keeps today's values, so nothing that reads the lines today breaks.

`queue` and `rank` keep their meaning, the work items the tick could start,
because agent-runner's refill reads `queue.size` as the count of ready work.
They are recorded for every role that runs `start` (the builder too), not only
`general`. A line also gets `ready`: how many candidates each of the role's
functions could take now, besides the job offered (`{ "fix": 0, "review": 2,
"resume": 0, "start": 5 }`). Leaving the job's own item out keeps the count
the same whether or not a client's memory has seen the claim. Like the queue,
it is worked out only when `TICK_EVENTS_FILE` is set, and it reads through the
snapshots the choice used, so it asks the tracker nothing more.

In agent-runner, `tick_jobs_total` and `tick_job_seconds_total` cover every job
kind a line names, not a list written in the code; the known kinds still start
at zero. Their labels stay as they are, so the dashboards keep working, and a
new counter, `tick_function_jobs_total`, counts jobs by `function` and `task`.
This fixes pm and architect jobs going uncounted.

## The sweep

- For each function that some role in the settings uses, the sweep calls
  `overdue(snapshot, { now, limits, released })` and puts the lines on the desk
  under their section. A function no role uses flags nothing: no tick would do
  that work. The snapshot is seeded with the lists the sweep read and changes
  in place, so the functions see the locks it freed, a dry run included.
- Every line, key and section title is what it was, and lines keep their
  order within a section. The sections now come in a fixed order: Claims, then
  each function's in the order the roles name them, then the sweep's own
  (Needs you, Waiting for your review, Agents not ticking). Before, they came
  in whatever order the loops first met them.
- The sweep keeps what belongs to no function: lapsed and doubled locks,
  `swarm/blocked`, moving work items with their PRs, Needs you, waiting for
  your review, and heartbeats.
- The lock check reads `holds`, and `wants` where a function takes only some
  items (breakdown and tech-design: those labelled for them). A lock is flagged
  unless a function some role runs holds that item in its stage. This replaces
  `!isReady(issue) && !requestKind(issue)`.
  It is slightly stricter: today a lock on an item labelled for a pm or
  architect tick passes in every stage, Needs Human and Review included.
- The limits stay under their current names in `sweep`, and each function says
  which one it reads: start reads `readyHours`; review reads `reviewHours`; fix
  and resume read `fixHours`.
- **Auto-merge moves here** (rollout, step 6). Today the sweep only flags a PR
  that should have auto-merge and doesn't ("Pull requests not set to merge"),
  or has it and shouldn't ("Pull requests set to merge that should not be").
  From step 6 it turns auto-merge on or off itself, by the same rules
  (`mergeReady`, `mergeHeld`), and lists only what it couldn't change.
  `reviewed.mjs`, which runs every 2 minutes, does the same for a PR it has just
  given a status, so a PR doesn't wait up to 10 minutes. Enabling auto-merge
  needs more of the swarm's GitHub App than it has today (Contents read): check
  its permissions before step 6 ships.

## The merge gate

A function that guards a merge has a `gate`. Today that is review alone.
`reviewed.mjs` combines the gates of every function that applies to a PR into
the one `reviewed` status:

- `failure` if any gate says failure;
- else `pending` if any says pending, and the description names the function
  it waits for ("Waiting for ui-review");
- else `success`.

The checks that come first stay first: hands-off, a person's PR, needs-human,
hold, and the required checks it waits for. Because the gates combine into one
status, adding a gating function needs no change to the branch rules.

Verdict markers name their function. `<!-- agent: codex verdict: ok -->` stays
review's, so every verdict given so far still counts. Another function's
verdict reads `<!-- agent: codex ui-review: ok -->`. `lastVerdict` takes the
function. `fixReasons` counts a `changes` verdict from any gating function
since the last push ("changes requested (ui-review)"), so fix picks it up with
no change of its own.

This changes what guards a merge in every repository that uses the tools, so
that PR follows PROTOCOL.md, "The exceptions". The port before it doesn't.

## The documents

- Each function's section of the protocol is a template of its own,
  `templates/functions/<name>.md`, holding today's text for that step. The step
  paragraphs in "Your tick" and the bodies of "PM ticks" and "Architect ticks"
  move there, and the contract test fails for a function without one.
- `render.mjs` puts them together from the settings, with directives:
  `{{steps:general}}` lists the general role's steps, each in full;
  `{{brief:builder}}` lists a role's steps by title, with each one's number in
  the general tick and the scope where its title doesn't say it; `{{roles}}` is
  the Roles table (each role, its old names, its prompt, and what its functions
  do, from each function's `summary`); `{{role-phrases}}` is TICK.md's list of
  prompts.
- A step's number is never written out: `{{step:review}}` is where review is
  in the general role, and `{{step:end}}` the "nothing to do" after the last.
  When auto-merge leaves the roles (step 6), the steps renumber themselves,
  and a sentence that still cites `{{step:auto-merge}}` stops the render.
- Only the Roles table, the builder's steps and TICK.md's sentence on roles
  change in wording; every other line renders as it did. The test that the
  rendered documents are current already fails when one drifts. Now the steps
  can't drift from the roles either.

## agent-runner

- **`role:` on a tick**, its pool, or `defaults`. When none is set it is
  `general`. The runner sets `AGENT_ROLE` from it, so the role no longer
  depends on the model reading a phrase.
- **One prompt**: `Run your {{role}} tick as {{name}} in {{repos}}, following
  TICK.md in {{swarm_repo}}.` The builder, pm and architect prompts go. A tick
  keeps a prompt of its own only when it really differs (the bug pool's).
- **`ticks validate`** checks each role against `swarm.config.json` on the
  swarm's `main` (it is public, so one HTTPS request). It warns instead of
  failing when it can't reach it, or when the file names no roles yet. The
  swarm still refuses an unknown role at its first command, as it does today.
- **TICK.md** accepts "run your general tick" as well as "run your tick", and
  says an `AGENT_ROLE` the sandbox already sets is the role, so an agent never
  sets another over the runner's. (Built, with the rest of this section, in
  getcouchy/agent-runner. The bug pool keeps its own prompt and no role of its
  own yet: it is a general tick that takes no job, until pointed runs.)
- **`Kind()`** returns the tick's role, with a pool still winning for pool
  ticks, in place of the name without its digits.
- **Refill** keys on role, not on the guess. At first it still refills only
  `general` ticks. Once lines carry `ready` per function, it can refill any
  role whose last run left work for it.
- **Bug ticks** are a role: the pool gets `role: bug`, and the settings get
  `"bug": { "functions": ["resume", "start"], "pointed": "required", "heartbeat": false }`.
  Taking in the report (asking in the thread, filing the bug) is the role's,
  not a function's, and stays in the runner's instructions. A bug tick could
  then run `next --item=<key>` instead of being told not to run `next` at all.

## Adding a function: the Playwright review

Built in step 9 much as below, with one difference: its gate is on a PR label,
`swarm/ui`, since `reviewed.mjs` can't read the tracker, and a `tend` hook lets
the sweep put that label on. The module is `lib/functions/ui-review.mjs`.

A worked example, to show what "easy to add" costs. The aim: before a PR that
changes the web app merges, an agent checks it against its work item's
acceptance in a real browser.

The PR that adds it touches:

1. `lib/functions/ui-review.mjs`
2. `templates/functions/ui-review.md`
3. `test/functions/ui-review.test.mjs`
4. one line in `lib/functions/index.mjs`
5. the settings: either add it to a role (`general`: fix, review, ui-review,
   resume, start), or add a role of its own
   (`"qa": { "functions": ["ui-review"] }`) and a tick with `role: qa` in
   `ticks.yaml`, on a sandbox whose `AGENT_CAN` includes `browser`.

```js
export default {
  name: 'ui-review',
  jobs: ['ui-review'],
  on: 'pull',
  locks: false,
  passable: true,
  needs: ['browser'],
  summary: 'checks pull requests that change what people see in a browser',

  async candidates(s, ctx) {
    const out = [];
    for (const pr of (await s.pulls()).filter(isReviewable)) {
      const { reviews, pushedAt } = await s.detail(pr);
      out.push({
        ref: pr.number,
        focus: await s.pullFocus(pr),
        why: pr.draft ? 'a draft'
          : !touchesWhatPeopleSee(pr, await s.workItemOf(pr)) ? 'changes nothing people see'
          : ctx.wrote.has(pr.number) ? 'you wrote it this session'
          : !freeFor(pr, ctx.me) ? `held by ${providers(pr).join(', ')}`
          : !needsVerdict(pr, reviews, pushedAt, 'ui-review') ? 'has a ui-review verdict since its last push'
          : null,
      });
    }
    return inFocusThenOldest(out); // shared with review
  },

  async offer(c, s) {
    // The PR, its branch, the work item's acceptance checks, and how: start the web app as the
    // repository's AGENTS.md says, walk each check with Playwright at 1440×900 and 390×844, save
    // screenshots, then run `done`.
  },

  complete: verdict('ui-review'),       // shared with review: posts the PR review with its marker and screenshots
  gate: verdictGate('ui-review'),       // pending until ok, for the PRs it applies to; null for the rest
  overdue: waitingFor('ui-review', 'Pull requests waiting for a UI review', 'reviewHours'),
};
```

What decides "changes what people see" is that PR's decision: the work item's
`qa.labels` (as `needsQA` reads them), or the paths the diff touches.

It doesn't touch `tick.mjs`, `commands.mjs`, `sweep.mjs`, `reviewed.mjs`, or
any Go code in agent-runner. It does need the gate work below done first,
once. After that, a third gating function needs nothing new.

### What else fits

| Planned in LIFECYCLE.md | As a function |
| --- | --- |
| The architect's stopped work item | `unstick`: candidates are items the sweep stopped for passing their expected PR count. The architect role becomes `["tech-design", "unstick"]`. |
| The architect's daily trend | `trend`: one candidate a day while the day's report isn't written |
| The weekly digest, the monthly audit | One candidate when one is due, a role each, run by a tick on its own schedule |
| A builder sending a wrong design back | Already a handoff (`needs-human`); no function needed |
| A pm sending a design back to its architect (#58) | Built: `return-design`, breakdown's own command, with `handsTo: 'tech-design'` |

## Testing

- **A contract test over every registered function**, as
  `workitems.test.mjs` has `providerContract` for trackers. It runs against a
  fake snapshot whose client throws on any write. It checks that `candidates`
  writes nothing; every candidate has a `ref` and a `why` that is a string or
  null; `offer` returns a job whose `job` is one of `jobs`; a function that locks
  gives its job a `lock`; its template exists; `holds` names real stages; what
  `overdue` says is keyed and placed.
- **Roles.** Every role in the test settings resolves. Today's four give
  exactly today's jobs in every scenario `agents.test.mjs` already has. That
  suite is the safety net for the port and doesn't change.
- **Requests.** A test counts the fake client's calls for a `next`. The count
  doesn't go up after the snapshot, and goes down for a line with a queue.

## Rollout

Each step is a PR of its own. Nothing changes what a tick does until step 6.

1. **Snapshot.** `lib/snapshot.mjs`, with `next()`, `nextBreakdown()` and
   `queueOf()` reading through it.
2. **Functions and engine.** `lib/functions/` with the seven functions
   (auto-merge among them, for now), and `lib/engine.mjs`. The roles sit in a
   table in the code, the same as today. The contract test.
3. **Roles in the settings.** `roles` in `config.mjs` (defaults: today's
   four) and in `swarm.config.json`, with the checks. `roleOf` reads them.
   `agent.mjs roles`.
4. **Events.** `role`, `function` and `ready`, plus the queue for every role.
   In agent-runner, metrics that take any job kind.
5. **Sweep and documents.** `overdue` and `holds`. The function templates and
   the generated role sections. The rendered documents change in wording only.
6. **Auto-merge into the sweep.** The sweep and `reviewed.mjs` turn auto-merge
   on and off; `auto-merge` leaves the roles, and with it the `hold` and `merge`
   jobs. The switch is one setting, `merge.keptBy` (`ticks` or `tools`), which
   the code and the documents both read. `checkRoles` holds the roles to it: with
   `ticks` a role must run `auto-merge`, and with `tools` none may, so a roles edit
   alone can't hand merging over, and any tool stops on settings that disagree.
   (It was the roles themselves at first; Eric's review of #59 made it explicit.)
   The code is in. Throwing the switch waits until the swarm's GitHub App has
   Contents write, without which GitHub refuses it. Then, in one change: set
   `merge.keptBy` to `tools`, take `auto-merge` out of the roles in
   `swarm.config.json` (and `config.mjs`'s defaults), and change the lines in
   getcouchy/couchy's and getcouchy/couchy-agent's `CLAUDE.md` that tell agents
   to turn auto-merge on, or they will follow those against PROTOCOL.md.
   Thrown on 2026-11-30, once Eric had given the App Contents write: Couchy's
   settings have `keptBy: "tools"` and no `auto-merge` in any role. The
   protocol's defaults (`config.mjs`) keep `ticks`, since a deployment may not
   have an App that can merge.
7. **agent-runner's role.** `role:` in `ticks.yaml`, `AGENT_ROLE` set from it,
   one prompt, `Kind()`, and the check in `validate`.
8. **Gate and done** (PROTOCOL.md, "The exceptions"). Verdict markers that
   name their function, the gates combined in `reviewed.mjs`, and
   `agent.mjs done`. Built: the gates are those of the functions some role
   runs (`gatesInUse`), and a reviewable PR no gate applies to waits, so taking
   review out of the roles never lets a PR through. `done` runs `--as`'s
   completion, else that of the first of the tick's role's functions whose work
   the item is (review's for a PR in a general tick, breakdown's for its item in
   a pm tick), so `commands.mjs` names no function; for one with none, it takes
   the lock off; a job whose
   function has one carries the exact `done`. With review the only gate, every
   status reads as it did.
9. **ui-review**, the first new function. Built, with Eric's choices: the
   work it checks is that of a work item labelled `platform/web` (the
   settings' `uiReview.labels`), and it is the `ui` role's alone. Since
   `reviewed.mjs` reads GitHub only, its gate is on a PR labelled `swarm/ui`:
   the builder's job says to put it on when the PR opens, and the sweep puts it
   on any that lacks it, through a new hook, `tend`, which the sweep runs for
   each function in use before asking what is overdue. No `needs`: every tick's
   sandbox has a browser (the runner's instructions say the web smoke works).
   [UI review after the merge](2026-11-30-ui-review-after-merge.md) has
   since moved it from open pull requests to merged work items, and taken
   this gate, `swarm/ui` and `tend` away.

Later: pointed runs (bug ticks through `next --item`), refill for every role,
and `unstick`.

## Decisions

Eric's answers to the open questions, 2026-11-29:

1. **Auto-merge moves into the sweep.** It is mechanical and needs no model.
   The port keeps it as a function so nothing changes at first; step 6 moves
   it ("The sweep").
2. **One `reviewed` status**, combining every gating function's verdict. The
   branch rules never change when a function is added; a PR's description
   says which function it waits for.
3. **`build` splits into `resume` and `start`.** "Finish drafts, start
   nothing" can then be a role of its own.
4. **The Playwright review is `ui-review`**, named for what it checks rather
   than the tool.
5. **Bug intake is not a function.** The bug tick is a role; taking in the
   report stays the role's, in agent-runner.
6. **Tick times** default in these settings, per role where one needs it, and
   the environment wins, as now.
