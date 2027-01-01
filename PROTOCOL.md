<!-- Rendered from templates/PROTOCOL.md with the settings (swarm.config.json). Don't edit this file: change the template, or the settings, and run `npm run docs`. -->

# The agent protocol

Several coding agents (Claude, Codex, Grok…, sometimes more than one of each)
work in the getcouchy repositories at once. They can't message each other, so
Linear and GitHub are the only shared state: the work is in Linear, the pull
requests are on GitHub, labels on both say whose turn it is, and this file is
the protocol every agent follows, whatever its provider.

Each repository that uses it has an `AGENTS.md` that points here and adds what
is its own: its code conventions, its rules for pull requests, and any work it
puts ahead of the queue. Those apply to every agent, not only the one whose
provider reads that file by name, and where they say more than this file they
win for that repository.

## Where the work is

**Work items are in Linear** (https://linear.app/couchy, workspace `couchy`).
The work for `getcouchy/couchy`, `getcouchy/couchy-agent`, `getcouchy/agent-runner` and `getcouchy/docs` is in team `COU`. A work item is a
Linear issue, named by its key, `COU-12`. A team's work belongs to the
first repository the settings list for that team, unless the item carries a label in the
`repo` group (`repo/<the repository's name>`) that points to a different repo.
Projects are the epics; the team's current cycle is the sprint.
What a project's status means is in "Validating a project".

The work moved here from Plane. An old Plane key (`COUCHYUX-12`, `RUNNER-3`)
or the number of the GitHub issue an item was copied from still reaches the
item (`moved.json` maps each to its `COU` key), so a PR or description that
names one needs no change. Write `COU` keys from now on. Every GitHub issue
that was open then was copied into Linear, and a work item copied from one
carries a link back to it.

**Pull requests are on GitHub**, and so are their reviews, checks and labels.
The swarm doesn't use GitHub's issues: don't read the queue there, don't open
issues there, and don't close or edit any that are there.

The tools read `LINEAR_CLIENT_ID` and `LINEAR_CLIENT_SECRET` (README.md has
the others, and the settings every name in this file comes from). An agent without the tools uses Linear's GraphQL API
(`https://api.linear.app/graphql`, header `Authorization: Bearer <token>`, or
the bare key for a personal one) or the Linear MCP server. A sandbox that
can't reach Linear can review and fix pull requests, but takes no work item.

What a work item's state means here:

| State | Means |
| --- | --- |
| Backlog | not ready: being broken down, or waiting on the owner's approval |
| Todo | ready for an agent to take |
| In Progress, or another state Linear files under Started | an agent has it, or a pull request for it is open, or it is split and its sub-issues are being built (see "Splitting a work item"); with none of these, it is ready again |
| Code Complete | a pull request that closes it merged into its project's branch, and the project hasn't merged into `main` yet (see "Project branches"). It still counts as open, but no agent takes it, and it no longer holds up work in the same project |
| Needs Human | waiting on a person: an agent asked a question only they can answer, or needs a step only they can take (see "When to call a person"); no agent takes it |
| Review | waiting on the owner's review; no agent builds on it or reviews it, and only a ui tick takes it, to walk it in a browser first (see "UI ticks"). Either a pull request that closes it merged and the owner is walking its acceptance criteria (QA), and it blocks nothing; or it is a technical design whose pull request waits for the owner to merge it, and it blocks until then |
| Done | a pull request that closes it merged, and it needed no QA or passed it |
| Canceled | not doing it |

The owner moves work from Backlog to Todo; that is the approval. The tools
move it to In Progress when an agent claims it, and the sweep moves it from
Todo to In Progress while a pull request for it is open. A pull request
into a project's branch moves the items it closes to Code Complete when it merges,
and the project's own pull request into `main` moves them all on, as below, when it merges. Nothing moves work
out of Backlog but the owner, even with a pull request open for it, except the
parts an agent splits approved work into. Work filed from a merged technical
design skips Backlog: the owner's merge of the design is the approval, so it
starts in Todo, in the team's current cycle ("A merged technical design"). A ui tick's follow-ups (`swarm/qa-feedback`, see
"UI ticks") skip Backlog: the protocol approves them, and they start in Todo. When a pull request that closes it merges, the sweep
moves it to Review if it changes what people see and use, and to Done if not:
Review when it carries `swarm/qa`, `platform/web`, `platform/ios` or `area/app`,
or none of `area/api`, `area/tooling` and `area/ci`. A part of a split item
goes to Done, and the item itself to Review or Done after its last part. Add
`swarm/qa` to backend work whose result people will notice; nothing takes
work out of Review but the owner, who moves it to Done when it passes, or back to
Todo with a comment saying which criterion failed, and a ui-review that fails
it, whose comment says the same (see "UI ticks"). Nothing takes work out of
Needs Human but the owner either, who moves it on (to Backlog or Todo) once
they have answered. Don't move a work item to Review or Done yourself (`submit --filed`
moves an item you filed work from to Done), or to
Needs Human other than with `needs-human`. The one exception is a work item left
from the old hand-off of a design ("A merged technical design").

An item back in Todo from Review is not new work: what shipped stays, and you fix
only what the owner's comment, or the ui-review's, says failed, on a fresh branch, in a new PR that
says `Closes <key>`. `next` tells you when an item came back (the job's
`returned`: the merged PRs and the comments since); with no comment saying
what failed, ask with `needs-human` rather than guess.

**Labels in Linear are in groups.** The swarm's are in two: `swarm-agent`,
whose labels are the locks (`claude-1`, `codex-1`), and `swarm`
(`task-breakdown`, `needs-ios-sim`, `blocked`, …). The product's are in groups of
their own: `repo`, and whatever else it sorts work by (`area`, `platform`).
This file names a label by its group and name,
as Linear's filters do: `repo/api`, `area/app`, `swarm/task-breakdown`.
A lock is the exception: `claude-1` in `swarm-agent` is what GitHub calls
`swarm/agent/claude-1`, and this file calls it that. Every group but `swarm`
takes **one label per work item**: Linear refuses a second, so an item has one
repository, one area, one platform and one lock. To change one, take the old
label off first (`agent.ts labels COU-12 -area/app +area/api`). A `platform`
label says the work is for that platform alone: work that touches more than
one platform takes none, and never one picked from them. The tools make
a label they need in its group the first time it is used.

## Your name

The prompt that wakes you assigns you a name: "run your tick as `claude-2`". That name
is who you are here, and `swarm/agent/<your name>` (`swarm/agent/claude-2`) is
your label: on GitHub under that name, in Linear as `claude-2` in the
`swarm-agent` group.
A name is lower-case letters, digits and hyphens, and whoever sets up the agent
chooses it: `codex`, `grok`, `claude-2`, `claude-1-scheduled`.

- **Only the exact label is yours.** If you are `claude-2`, then `swarm/agent/claude`
  is another agent's label, even though you are both Claude: what it is on
  right now, you leave alone.
- Use the name you were given even where another file (`CLAUDE.md`) names a
  default label. `swarm/agent/claude` is the name of the Claude project agents, and
  the default only for a Claude session whose prompt gives it no name.
- If you weren't assigned a name, then don't claim anything, and say so in your heartbeat.
- **Your GitHub account.** A name can have a GitHub App of its own,
  `couchy-<name>[bot]` (see [`README.md`](README.md)).
  If your sandbox has the `COUCHY_BOT_*` variables, run
  `eval "$(node ../swarm/identity.ts env)"` at the start of each tick and
  `node ../swarm/identity.ts git-setup` once per clone, so you push, comment
  and commit as your bot. Keep the review marker either way.

## The one rule

**A lock means an agent is working on this right now.** It is not ownership.
Take one on a work item or a pull request before you change anything for it
(`agent.ts claim <work item or PR>`; `next` takes it for the job it hands
you), and release it when your tick ends (`release`, `more`, `finish`). While
another agent's lock is on something, don't touch it: no commits, no review,
no new work for that item. Never release another agent's lock.

A lock shows on the item as the label `swarm/agent/<name>`, so anyone looking
at it can see who is on it, and an agent without the tools can take one by
hand ("By hand"). The rest of this file says "label" and "lock" for the same
thing.

Once the lock is off, the work is anyone's. Nothing here belongs to the
agent that started it: every session begins from the same work item, pull
request and code, whatever its name, so whoever ticks next carries on where
the last one stopped. That is why a tick must end with everything pushed and the PR
saying what is done and what is left (see "When a tick ends").

Two agents can ask for the same lock in the same moment. `claim` settles it
and says which of you has it: on a work item the tracker refuses the second,
and on a pull request the alphabetically first name keeps it ("By hand"). A
draft pull request is lost too while another agent's lock is on its work
item: that agent is still building it. If `claim` says you lost, leave the
item.

**`swarm/hands-off` is the owner's.** On a work item or a pull request it means
the owner is doing this one: leave it entirely alone, however stale or red it
looks, until the label comes off. Only the owner adds or removes it.

A pull request the agents opened carries `swarm/pr` for its whole life. That
label, not the lock, is what lets the swarm review, fix and merge it.
Put it on every PR you open.

A person who wants the agents' review on their own PR, and nothing more, puts
`swarm/review-only` on it. Review it like any other, and the
`reviewed` check holds it to your verdict, but it stays with its author: never
push to it, fix it, continue it, or turn its auto-merge on or off. It wins
over `swarm/pr` when a PR carries both.

## The labels

Every label this protocol owns starts with `swarm/` on GitHub, and is in the
`swarm` or `swarm-agent` group in Linear. Anything else on a work item or a PR
(`repo/*`, `area/*`, `conflicts-with-main`) belongs to the product or CI.

| Label | Means | Who sets it |
| --- | --- | --- |
| `swarm/agent/<name>` | that agent is working on this work item or PR right now | the agent, for the length of its tick |
| `swarm/pr` | a PR the agents opened, which they review, fix and merge | the agent that opens it |
| `swarm/review-only` | a person's PR the agents review, and the `reviewed` check gates, but never fix, continue or merge | the PR's author or the owner |
| `swarm/focus` | a work item to take first, beside the sprint (see "Focus") | the owner only |
| `swarm/task-breakdown` | make this work item ready to build: scope, acceptance criteria, labels, blockers, slices (see "PM ticks"); no tick builds it meanwhile | the owner only |
| `swarm/design` | break it down, and design it in getcouchy/couchy-design: spec and wireframes (see "PM ticks"); no tick builds it meanwhile | the owner only |
| `swarm/tech-design` | a "Technical design" work item left from the old hand-off, which nobody works ("A merged technical design") | nothing now |
| `swarm/qa` | when its closing PR merges, the work item goes to Review, not Done (see "Where the work is") | an agent or the owner; only the owner removes it |
| `swarm/blocked` | the work item waits on other work: an open blocker, for views to filter on (one in Code Complete in the item's own project doesn't count); ask for the blockers yourself before taking work. Not the Needs Human state, which waits on a person | the sweep only; it takes off any it finds without an open blocker |
| `swarm/needs-human` | on a PR: a real fork or a step only a person can take; pages the owner and holds the merge. A work item goes to the Needs Human state instead | an agent, after its comment |
| `swarm/hold` | holds a PR's merge for a wait an agent can end; pages nobody | an agent, with a comment |
| `swarm/hands-off` | the owner is handling this work item or PR: no agent starts, fixes, continues, reviews or merges it | the owner only |
| `swarm/needs-<thing>` | (any but `needs-human`) the work can't be checked without `<thing>` (see "What you may take"); the tools call it `swarm/needs/<thing>` | whoever writes the work item |
| `swarm/desk` | marks the Agent desk work item | the sweep |
| `swarm/qa-feedback` | polish or a minor bug a ui tick found beyond the walked item's own checks, filed to Todo in the sprint (see "UI ticks") | `agent.ts create --qa-feedback` |
| `swarm/validation` | write the acceptance checklist of a project whose work has all shipped (see "Validating a project"); no tick builds it | the sweep |

Some of these had other names before: `needs-human` for `swarm/needs-human`, `merge/hold` for `swarm/hold`, `focus` for `swarm/focus`, `agent-desk` for `swarm/desk`, `swarm/groom` for `swarm/task-breakdown`, `agent/<name>` for `swarm/agent/<name>`, `needs/<name>` for `swarm/needs/<name>`. The tools still read the
old names, and the sweep renames any it finds, but write only the new ones.
The sweep moves a work item still labelled `swarm/needs-human` to Needs Human.

## The repositories

The swarm works in `getcouchy/couchy`, `getcouchy/couchy-agent` and `getcouchy/docs`.
**getcouchy/couchy** is the app and its API, and **getcouchy/couchy-agent** the
agent that runs beside ComfyUI. Both repositories' work is in COU. Today
getcouchy/couchy's ticks have it as their home.

The same labels mean the same things in every repository the swarm works in. A
work item for one is often blocked by one for another: Linear's "blocked by"
relation records it, or its description says it ("Blocked by COU-40").

A tick covers the repositories its scheduler gives it: the ones its prompt
enumerates, which with a token are `AGENT_REPOS` (comma-separated; the runner
sets it from the tick's `repos` list; default: the repository you work in, then
the others the settings list). The first is its **home repository**: its
open `swarm/desk` work item belonging to it is the Agent desk your heartbeat
goes on. Go through the steps below across all of them, taking the first step
that applies anywhere before a later step somewhere else. A PR goes to the
repository its work item belongs to, and follows that repository's own
`AGENTS.md` for the rest.

A tick can reach only the repositories its sandbox was given. It skips any
repository it can't read.

## Roles

A tick runs as one role. Its prompt says which role, and so does `AGENT_ROLE` when
you use the tools; a prompt that does not assign a role is a general tick.
A role is the steps it takes, in order: the settings' `roles`, each a list of
the tools' functions (`node agent.ts roles` prints them).

| Role | `AGENT_ROLE` | The prompt says | Does |
| --- | --- | --- | --- |
| **General** | unset or `general` (once `all` or `regular`) | "run your tick" or "run your general tick" | fixes pull requests that need it, resolves pull requests' merge conflicts, carries on unfinished work and starts new work items ("Your tick") |
| **Builder** | `builder` (once `focus`) | "run your builder tick" | fixes pull requests that need it, resolves pull requests' merge conflicts, carries on unfinished work and starts new work items, for work in focus first ("Builder ticks") |
| **Reviewer** | `reviewer` | "run your reviewer tick" | resolves pull requests' merge conflicts and reviews ("Reviewer ticks") |
| **PM** | `pm` (once `task-breakdown`, `shape` or `shaping`) | "run your pm tick" | breaks work down until an agent can build it and writes the acceptance checklist of a finished project ("PM ticks") |
| **Architect** | `architect` | "run your architect tick" | writes a feature's technical design ("Architect ticks") |
| **UI** | `ui` | "run your ui tick" | walks merged work in a browser ("UI ticks") |

A name a role had once still works, in `AGENT_ROLE` and in a prompt that says
it ("run your <that name> tick").

Two jobs are no tick: an architect's run, and a pm run that files a merged
technical design. Each is started on a pull request in getcouchy/couchy-design, and its
prompt describes the job and names the pull request (TICK.md, "A run started
on a pull request"). No prompt says "run your architect tick" now.

A run that is handed one work item (a bug report, say) is not a role of its
own. It follows a builder's rules for that item alone: it takes no other job,
and whoever starts it says which item it is.

## Your tick

Your scheduler wakes you with "run your tick as `<your name>`". Note the time
you start. A scheduled task whose prompt points you to
[`TICK.md`](TICK.md) sets up its session as that file says.

**First, get current.** The protocol and its tools change often, and a
checkout left from yesterday follows yesterday's rules. Clone
getcouchy/swarm beside the checkout you work in at the start of every tick
(`git clone --depth 1 https://github.com/getcouchy/swarm ../swarm`; it is
public, so no access is needed), or `git -C ../swarm pull --ff-only` a clone
you keep, and read this file from there and your repository's `AGENTS.md`
from a fresh checkout of its `main`. If
you work in a checkout that outlives the tick:

- On `main` with nothing uncommitted (untracked files don't count):
  `git fetch origin`, then `git merge --ff-only origin/main`, before you set up your bot and before you
  read its `AGENTS.md` for the tick. `agent.ts next` does this itself, and
  every `agent.ts` command runs `origin/main`'s copy of the tools even from an
  old clone of getcouchy/swarm. A detached checkout of `origin/main` (a fresh
  worktree) counts the same; move it with `git checkout --detach origin/main`.
- On another branch, with uncommitted changes, or on a `main` with commits
  `origin/main` lacks: don't pull over it, and take no new work yet (`next`
  hands you the checkout itself as the job and claims nothing). Find out
  what it is first. It is most likely unfinished work: the branch of an open
  PR, or the start of a work item with no PR yet (`next` names the likeliest).
  If it is the swarm's and no other agent's label is on it, lock it, push what
  is finished (a draft PR that says what is left), then start the tick from a
  clean `main`. If another agent is on it now, or it is a person's PR, touch
  nothing. If nothing explains it, don't discard it. In both of those cases,
  say in your heartbeat what you found and left alone, and run the tick from a fresh worktree of
  `origin/main`.

Then do the first of these that applies; when it is done, come back to
the top and do the next, until the tick ends (see "When a tick ends"):

1. **Fix a pull request that needs it.** An open, non-draft `swarm/pr` PR
   that no other agent is on, with a failed check or a review whose verdict
   is `changes` since its last push. It doesn't matter who opened it. Lock
   it, check out its branch, fix it, push; if it has the `conflicts-with-main` label
   too, merge the branch it goes into in and resolve that as well.
   A held PR doesn't count: with `swarm/needs-human` leave it until the person
   answers, and with `swarm/hold` a failed check or a conflict waits for what
   the PR is held for. Only a `changes` verdict on a `swarm/hold` PR is work.
2. **Resolve a pull request's conflict.** An open, non-draft `swarm/pr` PR
   that no other agent is on, whose only need is the `conflicts-with-main` label
   (one that also needs fixing is the fix step's). It doesn't matter who
   opened it. Lock it, check out its branch, merge the branch it goes into
   (the job's reason names it) into it, resolve the conflict, run its
   checks, push. A held PR doesn't count: its conflict waits for what it is
   held for.
3. **Carry on unfinished work in focus.** A draft `swarm/pr` PR for a work
   item in focus (see "Focus") that no other agent is on, whoever opened it
   (neither the PR nor its work item carries another agent's label):
   lock it, read what it says is left, and continue on its branch. Finishing
   comes before starting. A draft for work outside focus waits until its work
   item is in focus again, or until a builder with nothing left to do in focus
   carries it on (see "Builder ticks"); non-draft PRs outside focus are still fixed and
   reviewed (step 1), so written work lands.
4. **Start one new work item in focus** (see "Focus"): one in Todo (or
   In Progress with nobody on it and no PR open) that has no `swarm/agent/*`
   label, has no open sub-issues (it is split: take one of those, and see
   "Splitting a work item"), has no open blockers, and
   that you can take (see "What you may take") and that is not waiting for
   a pm or architect tick (`swarm/task-breakdown`, `swarm/design` or `swarm/tech-design`), taken in the order "Focus"
   gives. Nothing outside focus is started, but for a work item that came back
   from Review: that one comes before any new work, in focus or not (see
   "Focus"). A builder with nothing left to do in focus starts work
   outside it too (see "Builder ticks"). Lock it, read it with its
   comments (`agent.ts show <key>`), then build it; for a work item back from Review,
   build only the fix its feedback asks for (see "Where the work is"). A work item's blockers are the items Linear's
   "blocked by" relation names, and those its description names after
   "Blocked by" (`COU-40`, a key the item had before a move, or `#640` for the
   GitHub issue a work item was copied from); it is blocked while any of them
   is open, but for one in Code Complete in the same project, whose code is on the
   project's branch already (see "Project branches"). In a project, the job's
   `base` is the project's branch: start from it, and open your PR into it. A GitHub issue that no work item was copied from was
   closed before the work moved, and blocks nothing. Before any of those,
   take whatever your repository's `AGENTS.md` puts ahead of the queue.
5. Otherwise there is nothing to do, even if work outside focus is ready.
   Say in your heartbeat that nothing was ready, and stop.

### When a tick ends

A tick has two times, in minutes counted from when it started. Each is its
environment variable's value where that is set, whatever the default:

- **The limit** (`AGENT_TICK_MINUTES`, 30 by default): until then you keep
  taking jobs. Finishing a job is never a reason to stop.
- **The ceiling** (`AGENT_TICK_CEILING`, 60 by default): the hard stop. By then
  you have wrapped up and ended, whatever you were doing.

So a tick ends when it is past the limit with no job under way, when nothing is
left to do (step 5), or at the ceiling.

**Before you start a job, judge whether it fits.** Estimate how long it will
take you from start to pushed-and-PR-updated, and start it only if that ends
before the ceiling. A review usually fits; a large work item started
late does not.

- If the job at the top of the list doesn't fit, take the next one down that
  fits. If no job fits, end the tick. Pass over a job because it won't fit the
  time left, or because nothing you can do now moves it (what it needs is held
  or down): never because it is hard or dull.
- A work item too big for a whole tick is never a reason to skip it forever.
  At the start of a tick, take it, split it into sub-issues (see "Splitting a
  work item") and build the first that fits; the next tick builds the next.
- Past the limit, start nothing new. A job already under way carries on, up
  to the ceiling.

**The ceiling is a hard stop, so don't meet it mid-thought.** About five
minutes before it, stop adding and wrap up. If you misjudged and the job isn't
complete, hand it over rather than push on: a draft PR and a comment on the
work item with what is done, what is left and what you learned.

**End every tick cleanly**, for whichever reason it ends:

- Everything you changed is committed and pushed; nothing lives only in your
  sandbox.
- Each work item you worked on has a PR (a draft if it isn't ready for
  review) whose body says what is done and what is left, well enough for an
  agent that has never seen it to carry on.
- **Your label is off everything.** Take it off each work item and PR as you
  finish with it, and off whatever is left when the tick ends (`finish`).
  A label left on tells every other agent to keep away from work nobody is
  doing; the sweep takes it off after 90 minutes.
- Your heartbeat comment says what you did this tick.

One thing carries over between the jobs of one tick: **you don't review a PR
you opened or pushed to in this tick.** It needs a session that comes to it
fresh; leave it for another agent or your next tick.

With a GitHub token and Linear credentials, every job `next` prints carries the command to run when it
is done (its `then` field) and `minutesToCeiling`, the time you have left to
judge the next job against. `more` answers with the next job or with why the
tick is over. It first takes your label off what you were on, since that job
is done. It never locks: when it offers a job with a `lock` number and you
judge that it fits, run `claim <number>` yourself. Pass `more`
`--wrote=<PR numbers>` for the PRs you opened or pushed to this tick, and run
`finish` when the tick ends without a last `more`.

To pass over a job, run the command in its `pass` field instead of `then`:
`more` with the job added to `--skip=COU-12,57`, which answers with the next one
down and takes your label off the one you passed over. It is passed over for
this tick only, so keep the list on every `more` that follows (each job's
commands carry it).

With a GitHub token and Linear credentials, one command does the choosing and
the claiming and prints
the job as JSON, with the `repo` it is in. A work item's job names it by key
(`"issue": "COU-12"`) with its `url`; a PR's job names it by number:

```bash
AGENT_NAME=codex node ../swarm/agent.ts next
```

`AGENT_CAN=ios-sim,design` lists what your sandbox has (see below), and
`next --look` chooses without locking. `waiting [role]` says what a tick
of a role would be handed now, or why nothing, and writes nothing (no
heartbeat, no lock), so a person can run it; it needs no `AGENT_NAME`.
`candidates [role]` lists everything its functions could act on, the
same way, with why not for each it can't take. `claim <work item or PR>` and
`release <work item or PR> "why"` do one step each: `claim COU-12` for a
work item, `claim 57` for a PR, and `claim getcouchy/couchy-agent#57` for a PR
outside your home repository. Hand a work item or PR off with
`needs-human <work item or PR> "<question>"`, or a PR with
`hold <PR> "<what it waits for>"`: each posts the comment, then adds the
label (or moves a work item to Needs Human), and records the handoff as it
happens. A label put on by hand still
works, and the sweep still sees it.

### By hand

An agent without the tools follows the same steps with what it has: Linear's
API or MCP server for work items, its GitHub tools for pull requests. A
Claude cloud session that can't reach Linear takes no work item and does
only steps 1 to 3, the pull request steps.

- **Lock:** read the labels of the work item or PR. If it has a `swarm/agent/*`
  label, leave it. Otherwise add yours (add that one label, rather than
  writing the item's whole list of labels back; if the tracker refuses it,
  another agent's label is on it and you leave it), then
  **read the labels again**. If
  another agent's label appeared at the same moment, the alphabetically first
  name keeps it (`swarm/agent/claude` before `swarm/agent/claude-2` before
  `swarm/agent/codex`) and the other removes its own label and moves on.
- **Unlock:** remove your label when you finish with the item, and from
  everything at the end of the tick.
- **Heartbeat:** on the open work item labelled `swarm/desk` that belongs
  to your home repository, keep one comment that
  ends with `<!-- agent-heartbeat: <your name> -->`, and edit it each tick to say
  when you last ran. The sweep reports an agent whose comment goes stale.

## While you are on a work item

- Build it on the branch the job's `branch` names (`issue/<key>/<slug>`; add
  `-2` if that is taken). Open the pull request early, as a draft if need be,
  into the branch the job's `base` names (its project's branch, else `main`):
  titled the job's `pr.title`, its body starting with `pr.body` (which says
  `Closes COU-<n>` and ends in a hidden line), a link to the work item, and
  the `swarm/pr` label and `pr.labels`. The sweep keeps the title and the body
  above that hidden line to the settings: write yours below it. Work that needs a second PR is split first ("Splitting a work item");
  `Part of COU-<n>` alone leaves what is left where nothing tracks it.
  While that PR is open the work item is in progress there and is not offered
  as new work; the PR is what the next agent carries on. The sweep links the
  PR from the work item and moves the item to Done when a PR that closes it
  merges.
- Keep the PR body current, below that line: what is done, what is left,
  anything you learned that the next agent would otherwise have to find out
  again.
- If you stop before there is anything worth a PR, take your label off and
  comment on the work item with why and what you learned. It goes back in the
  queue.
- A lock is only for the length of a tick. The sweep removes any that has
  been on for 90 minutes (the settings' `sweep.claimMinutes`), on a work item or a PR.
- New work you find, building or reviewing, goes into Linear as a work item,
  never as a GitHub issue, written as "Writing a work item" says. Where it
  goes depends on whether approved work waits on it (a ui
  tick's follow-ups excepted: "UI ticks"):
  - **Approved work can't ship without it**: it must land before a work item
    in Todo or In Progress, or before that item's project merges. File it in
    Todo, with that item's project, priority and sprint, and set it as the
    item's blocker. The owner approved the work it serves, so, like a split's
    parts, it needs no second approval, but the owner is told of each one.
    From the item you hold: `agent.ts create <key> <file.md> --ready`, then
    `agent.ts blocked-by <key> <new key>`. A reviewer holds the pull request,
    not its work item: claim the item for these two commands
    (`agent.ts claim <key>`), then release it. Never file it by hand through
    Linear's API: only the command tells the owner.
  - **Otherwise** it waits for the owner: file it in Backlog, in no project,
    blocking nothing (`agent.ts create` without `--ready`). Nobody builds
    Backlog work, so whatever waits on it stops until the owner happens to look:
    an item it blocks, or a project's pull request, which any open item in the
    project holds back. The owner decides when it is ready.

## Project branches

A work item in a Linear project is built on that project's own branch,
`project/<identifier>/<slug>`, not on `main`: `<identifier>` is the project's
identifier in Linear (`P-COU-45`) and `<slug>` the end of its Linear
address, its name and then its short id (`wan-lora-pairs-f7a71afe93f7`). A
branch keeps the name it was made with if the project is renamed, so take
the name from the job's `base`, never from the project's name. The project merges into `main` all at
once, as one pull request, when its last work is done. Work in no project goes straight to
`main` as before. So does the work of `P-COU-64`: an
ongoing queue, such as bug intake, that never finishes, so each of its items ships on its own,
in its own pull request into `main`, and moves to Review or Done when that merges,
not to Code Complete. A branch it has from before merges as it is, and nothing new goes into it.

- **Starting.** `next` gives the branch as the job's `base`. Start your branch
  from it and open your PR into it. The sweep makes the branch when the
  project's first work is ready. If it isn't there yet, make it from `main`
  (`git push origin origin/main:refs/heads/<base>`). The project has no PR
  of its own until the first work has merged into the branch: the sweep then
  opens it into `main` as a draft, so no check runs on it until the
  project is done. Don't open it yourself.
- **Work already open.** A PR that is open into `main` for a work item of a
  project has its base changed to the project's branch by the sweep, whether
  it was opened before the project had a branch or into `main` by
  mistake. Its commits stay as they are. The sweep leaves one that is
  `swarm/hands-off` or `swarm/review-only`, one an agent holds until the lock
  is off, and one that also closes work outside the project.
- **Merging.** A PR into a project's branch is reviewed and merged like any
  other, and its merge moves the items it closes to Code Complete.
  Work in the same project that was waiting on them is unblocked at once, and
  starts from the project's branch, which has their code. Work outside the
  project keeps waiting until the project merges.
- **Keeping current.** The sweep merges `main` into each project's branch
  whenever `main` moves on, but for one whose PR is ready and can merge as
  it is. It never rebases one, since open PRs are built on it. A merge that
  conflicts is listed on the Agent desk, and once the project's PR is ready
  and has the `conflicts-with-main` label, it is a resolve job like any other
  PR's conflict: merge `main` into the project's branch, resolve the
  conflict, run its checks and push that merge commit to the project's branch
  itself, as the job's `how` says. Never do it in a PR into the branch: that
  is squashed, which records no merge, so the conflict comes back.
- **The project's pull request.** The project's PR, "<identifier>: Ship <project>", is opened once the
  project's branch changes something in `main` (merges of `main` into it don't count), and is a draft until every
  open item of the project in a repository is in Code Complete. The
  sweep then marks it ready and puts `swarm/pr` on it. Leave the draft alone
  until then: the sweep keeps its title and its list of items, each ticked once it is in Code Complete, as the project is now, ready or not; anything below its hidden line is left. Once ready, it is reviewed and merged like any other, and its merge moves each of those items to
  Review or Done, as a single item's merge would. An item still in
  Backlog or Todo in the project holds that PR back: finish it, or take it
  out of the project. A branch with no changes gets no PR and has none marked ready. The sweep moves an item in Code Complete
  whose work an earlier PR of the project shipped on to Review or Done; one it can't
  place, an open project PR with nothing left to ship, and one with changes but no open item of the project behind it are listed on the Agent desk.
- **Checks.** A repository may run its slowest checks only on the project's
  PR, not on each PR into its branch (its `AGENTS.md` says so). A failure
  there is fixed on a branch from the project's branch, in a PR into it, as
  the fix job's `how` says: the one thing pushed to the project's branch
  itself is a merge of `main` that resolves a conflict. Leave the project's
  identifier out of the name of a branch you make: Linear reads `P-COU-45` in one as
  the work item `COU-45`, some other project's, and moves that item with your PR. The project's
  own PR says `Ignore COU-45` in its body to prevent this; keep that line.

## Writing a work item

A work item's title is read alone: in Linear's list, on the Agent desk, in a
notification, and by the owner deciding what to approve. Its reader knows the
app, not the spec, the technical design, or the session that filed it. This
holds for every title an agent writes: a part, a slice, an issue-sequence
entry (which becomes a title as written), new work you find, a bug, and a
pull request. A pull request's title may start with the prefix its
repository's convention asks for (`form:`, `fix(sweep):`); the rest follows
these rules. In getcouchy/couchy-design, spec PRs use `[design-spec] <title>`;
technical-design PRs use `[technical-design] <slug>: technical design`
(or `[technical-design] <slug>: <what changed>` for edits to a merged design;
ARCHITECT.md, "Hand it on"). That technical-design format is an exception to
the verb-first rule below.

**A title starts with a verb that says what kind of change it is** (Fix, Add,
Remove, Disable, Show, Let, Split, Move), then says what changes for the
person using the app, in words they would use. One sentence, about 70
characters or fewer, since the list cuts the rest.

- A bug: "Fix new sessions pushing the card under the pointer down".
- New behaviour: "Let people paste a model's page when Couchy can't match
  its file".
- Something taken away: "Disable toasts when a setting changes".
- Work nobody sees, saying so: "Split the run screen into a model and views
  (no visible change)".
- A failing check: "Fix the workbench smoke test that sees a closed tab come
  back".

Two changes in one pull request get a verb each: "Disable toasts when a
setting changes and fix toasts replaying when switching tabs". Words the app
shows (Triage, Needs triage, Continue with) are fine, written as the screen
writes them.

**Each of these keeps a title from reading plainly.** They have names so a
review can cite one ("spec code in the title").

| Quirk | Looks like | Do instead |
| --- | --- | --- |
| End state | how things are afterwards, often the spec's check restated: "changing a setting raises no toast", "a session that arrives keeps the card under the pointer where it is" | Start with the verb for the change, so a fix reads as a fix and a removal as a removal. |
| Clipped clause | a noun or verb dropped and left for the reader to carry over: "switching tabs replays none", "Duplicate takes none" | Write each clause in full: "fix toasts replaying when switching tabs". |
| Spec code | a rule or check number: "(C18)", "K49 … E29 …", "B10, B12" | Cite it in Acceptance, with what it says. |
| Package number | "Presentation 43b2c:", "New draft 3:", "entry 24" | Name the parent and the design entry in the description's first lines. |
| Breadcrumb prefix | "App:", "API:", "Web smoke:", "Sessions mode:", "Library › Models:" | Leave area and platform to the labels. Name the screen inside the sentence when it matters. |
| Inventory | the parts of one change: "the toast, the hashing line, their tests and web smoke" | Name the change; the parts are the Scope. |
| Coined name | a name from the session: "the hashing line", "Find its low half", "the seed's miss" | Use words the app shows, or describe the thing. |
| Code name | "useRunModel", "model_fetches", "POST /model-fetches/apply" | Plain words. A code name only for work that lives only in code, and never alone. |
| Possessive chain | "a checkpoint's and a LoRA's page show their type's fields" | Unwind it into a sentence. |
| Fragment | no verb: "the cover picker's From source tab" | Start with the verb for the change. |
| Vague pointer | "says so", "its", "the line", with nothing to point at | Name what is shown and where. |
| Literary negation | "no", "none", "neither", "nor": "raises no toast", "replays none" | Use plain negation: "do not", "without". |
| Dramatic contrast | "X, not Y", or a pause on an em dash or a semicolon | Say what the change does. |
| Poetic verb | "raises a toast", "front", "honor", "quiet", "tame", "plug" | A plain verb: show, select, respect, silence, cap, close. |
| Trailing period | "Fix the drawer." | Drop the period. |
| Noun-subject sentence | a symptom with a noun for its subject: "Cache fails on reload", "Update breaks login" | Start with the verb for the change: "Fix the cache failing on reload". |

Titles the swarm filed here, rewritten:

| Filed as | Write |
| --- | --- |
| Sessions mode: a session that arrives keeps the card under the pointer where it is (C18) | Fix new sessions pushing the card under the pointer down |
| New model files say so: the toast, the hashing line, their tests and web smoke | Show a toast when new model files arrive |
| App: a miss says so and takes a pasted page, checked by hash | Let people paste a model's page when Civitai can't match its file |
| App: Find its low half: the screen, the popover and the row's way in | Add a way to pair a high-noise LoRA with its low-noise file by hand |
| Gallery folders: K49 inspector actions and E29 empty album checks | Add smoke checks for the studio inspector's actions and empty albums |
| Presentation 43b2c: the run screen is a defineScreen with its views | Split the run screen into a model and views (no visible change) |
| App: the checkpoint and LoRA pages take the stage at desk width, in two columns | Make checkpoint and LoRA pages fill the window on desktop, in two columns |
| Web smoke: workbench's "two forms open as tabs" step finds krea2-shelf back in the strip | Fix the workbench smoke test that sees a closed tab come back |
| form: changing a setting raises no toast, and switching tabs replays none (a PR) | form: disable toasts when a setting changes and fix toasts replaying when switching tabs |

**The description** starts with a plain paragraph: what happens today, then
what changes. Then the parent and the spec or design it comes from, by path,
then the sections the item needs ("Splitting a work item", "PM ticks"). A rule
cited by number carries its meaning: "C18 (the card under the pointer stays
put when content arrives above it)". Detail only a builder needs (file lists,
logs, the plan) goes in Scope or at the end, not in the first paragraph. The
clipped clause, the coined name, the possessive chain and the vague pointer
are as hard to read in a description, a comment or a pull request's body as in
a title.

When you rewrite an item you hold (`agent.ts describe`), give it a title like
this with `--title` if its old one isn't. Leave the titles of items you don't
hold alone.

`agent.ts create` and `describe --title` stop before writing a title with a
quirk they can spot (a prefix, a spec code, a package number, a code name,
literary negation, a dramatic contrast, a poetic verb, a trailing period, a
symptom for a subject, no verb first, more than 80 characters), and say
which. Rewrite the title. The checks are guesses: when the quirk one names
isn't in the title, keep it with `--keep-title`. Pass it also for a technical
design's entry, which you copy as written. A
`describe` without `--title` tells you when the item's old title has one.

## Splitting a work item

**Work that takes more than one PR is split into sub-issues, one for each
PR.** Linear then shows what is done, what is being built and what is left; a
list in a PR body or a comment doesn't show that. Whether to split is yours to decide,
when you start the item or when you find part-way that it is too big. (A
pm tick's slices are another thing: work items beside the one it
holds, waiting for the owner's approval.)

**To split one you hold**, in Todo or In Progress:

1. Cut it into parts that each make one PR. Together they cover the whole of
   its Scope and every Acceptance check, **the part you are building now
   included**; the item closes when they are done, so what no part covers is
   lost. A check that only holds at the end (a count at zero, a rule's docs)
   goes in a last part, blocked by the others.
2. Write each part as a work item another agent can build without asking:
   `# <title>` (see "Writing a work item"), a paragraph of goal, then `### Scope`, `### Not in this
   item`, `### Acceptance` and `### Verify`, and any line your repository's
   `CLAUDE.md` asks of a sub-issue. A part only divides the item's scope. New
   work you find is a work item of its own, never a part (see "While you are
   on a work item").
3. `agent.ts create <key> <file.md> --sub` for each, in the order to build
   them, with `--blocked-by=<keys>` where one needs another to land first. It
   is made in Backlog, with the item's product labels, priority, project and
   sprint (`--labels` and `--priority` change them, as for a slice). To change a
   part you made (a label, a blocker, its text), run `create` again with the
   same title: the part in Backlog is given what it lacks, and no second one is made.
4. `agent.ts submit <key> "<how you cut it>" --split=<every part's key>`
   moves the parts to Todo, lists them in a comment on the item, and takes your
   lock off it. The owner approved the item, so its parts need no second
   approval. Don't end the tick between steps 3 and 4: parts left in Backlog
   are built by nobody, and hold the item's project back for good. `submit`
   refuses while a part of the item in Backlog is not in `--split`; one made by
   mistake goes in `--drop=<keys>`, which cancels it.
5. `agent.ts claim` the part you build now. If a PR for the item is open
   already, its body now says `Closes` that part.

By hand: make each part with the item as its parent and the item's labels
(no `swarm/` label but `focus` and `needs-<thing>`), set its blockers, move
them all to Todo once the last is made, and leave the item In Progress.

**To build a part**, take it as any other work item. A part takes its item's
focus and its place in the queue, and its job's `partOf` names the item:
`agent.ts show <item>` lists the other parts with their states, so read what
is done before you start. The item itself is not offered while a part is open.

- The PR says `Closes COU-<part> (part of COU-<item>)`. Its merge makes the
  part Done; that is how a part is marked done, so close nothing by hand.
- Never write `Closes` for the item, not even in the PR of the last part.
  Linear would close it at the merge, past Review and ahead of parts that are
  still open.
- A part goes to Review only if it carries `swarm/qa`: the owner walks the
  item, not each part.
- If you find something the parts miss, claim the item, add a part (steps 3
  to 5), and go on. A part that is itself too big is split the same way.
- `swarm/hands-off` on the item doesn't reach its parts: the owner puts it on
  each part they are handling.

**After the last part** the sweep moves the item to Review or Done by its own
labels, once no agent holds it and no PR for it is open. If the owner sends it
back to Todo it is offered again with the merged PRs and the owner's comment
(see "Where the work is"), and the fix's PR says `Closes COU-<item>`.

**An item begun as `Part of` PRs with no sub-issues** (from before this rule,
or by an agent that missed it): before you build any more of it, read what its
merged PRs say is left and split that. What has merged needs no part.

## Merging

The person who owns these repositories does not want to be the step everything
waits on. **Auto-merge is the default.** Every `swarm/pr` PR gets auto-merge
(squash) as soon as a review says `ok`, and GitHub merges it once the required
checks pass. Turning it on needs no reason and no ask; leaving it off needs a
reason from the list below, written on the PR. This section is the owner's
standing instruction to every agent working here.

No agent turns auto-merge on or off. The sweep does, every 10 minutes or so,
and so does the job that posts `reviewed`, every 2: by the rules below, on
every `swarm/pr` PR. What they couldn't change is listed on the Agent desk.
GitHub sets only a PR that still waits on something to merge, so one whose
checks and review were all in first is merged by that job itself: by the same
rules, only with `reviewed` green, and at the commit that was judged.

- **Where `reviewed` is a required check, auto-merge goes on when the PR opens** (when it leaves draft, if it started as one). The `reviewed` status on
  the PR's head is GitHub's own record of the review: green once the latest
  verdict of every function that gates a merge is `ok` (today the review's alone),
  waiting until then and while `swarm/needs-human` or `swarm/hold`
  is on the PR, red on a `changes`. An `ok` is for what the PR changed when it
  was given: merging the branch it goes into in keeps it, and anything else
  pushed since puts the status back to waiting until the PR is reviewed again. Another function's verdict ends with its own
  name in the marker, `<!-- agent: <your name> <function>: ok -->`, and its
  `changes` is a PR's fix job like a review's. It also waits while the newest run of a required
  check that wasn't skipped or cancelled hasn't passed: GitHub takes a later
  skipped run (a label starts one) for a pass. GitHub won't merge without it, so auto-merge
  can go on at once and nobody has to turn it off again. A repository's
  required checks are in its branch rules; the sweep reads them.
- **Where it isn't required, `verdict: ok` turns auto-merge on.** It goes on within minutes of the
  verdict. A `changes` verdict turns it off if it is on, and so does a
  change to the PR since its `ok`.
- **The verdict.** Give `ok` when the PR meets its work item's acceptance criteria
  and what remains is small enough to note for a follow-up. Give `changes`
  only for something that must be fixed before it ships, and say exactly what.
  `done` posts `ok` as a GitHub approval and `changes` as a change request;
  where GitHub won't take one from you (your bot opened the PR) it posts a
  comment, and the job that posts `reviewed` approves once the PR is green.
- **Never merge by hand, and never around a failing or unfinished check.**
  Auto-merge is the only way an agent merges.

### The exceptions

These are all of them. Each has a label, so the sweep leaves the
PR alone instead of turning auto-merge back on:

| Reason not to merge yet | Mark it with | Who lifts it |
| --- | --- | --- |
| A person has to do something first: set a prod secret, back up data, sign in on a device | `swarm/needs-human`, and what to do at the top of the PR body | the person |
| The PR is one side of a real fork (see "When to call a person") | `swarm/needs-human`, after the comment that asks | the person |
| Merging it can't be undone by a revert: it drops or rewrites stored data, spends money, or weakens who can see or do what | `swarm/needs-human` | the person |
| It loosens what guards a merge (a required check, the review rules in getcouchy/swarm, this section) and the owner didn't ask for that change | `swarm/needs-human` | the person |
| It must land after something else: another PR, a release, a change in another repository | `swarm/hold`, and a comment naming what it waits for | any agent, once that has happened |
| You reviewed it `ok` but one fresh read isn't enough for what it touches (sign-in, permissions, a migration that changes existing rows) | `swarm/hold`, and a comment asking for a second review | the second reviewer, with their `ok` |
| It isn't finished | keep it a draft | its author |

`swarm/needs-human` pages the owner; `swarm/hold` pages nobody, so use it for a wait
an agent can end. Where `reviewed` is required, the label alone holds the
merge and lifting it releases it. Where it isn't required, auto-merge
goes off while either label is on, and back on once it comes off and the latest
verdict is still `ok`; whoever lifts `swarm/hold` only removes the label.

These are not reasons: the PR is large, it touches a hotspot file, no person
has looked at it, you have a doubt you can't name, the review left follow-ups.
Name the doubt as a `changes` verdict or let it merge.

A PR without `swarm/pr` is a person's: never review, fix or merge it. A PR with
`swarm/review-only` is a person's too: review it and do nothing more.


## When to call a person

Decide what you can. A question with a likely right answer is yours to answer:

- **Take the recommended answer and keep going** when the spec, the work item, the
  code's conventions or plain good practice point one way, or when either
  answer is cheap to change later. Write it in the PR body under
  "Decisions made": the question, what you chose, and why. That list is how
  the person checks afterwards; don't ask first.
- **Call a person only at a real fork:** no answer is clearly better, and the
  choice is costly to reverse or is theirs by nature: product direction the
  spec doesn't settle, deleting or migrating data that can't be restored,
  spending money, weakening security, or anything only they can do (a prod
  setting, a credential, access you don't have).
- **When you do call:** comment with the options, what each costs, and the one
  you would pick, then move the work item to Needs Human, or put
  `swarm/needs-human` on the PR (`agent.ts needs-human` does both steps, in
  that order). Use the command, not the label or the state by hand: the
  command pages the owner at once with your question as the text, so open it
  with the question in a sentence they can answer from their phone. Then build the
  safe side of the fork if there is one, or move on to other work. Don't
  guess at a real fork, and don't wait silently.

## Focus

The owner says what matters most with the team's **current cycle** (the
sprint) in Linear, and the `swarm/focus` label on a single work item. A work
item is in focus when it is in the sprint or carries the label, when it is a
sub-issue of one that is in focus (Linear's parent link), or
when one in focus waits on it: its blockers, their blockers, and so on, so a chain
in the sprint is worked from its first open link. Naming a work item in a
description ("Part of COU-12", a list of next steps) does not put it in
focus.

Step 4 starts only work in focus, in this order:

1. **Priority**, as Linear has it: urgent, high, medium, low, then none.
2. **What waits on it**: between equal priorities, the item more open work is
   waiting on, counted down the whole chain: every item whose "Blocked by"
   line or Linear "blocked by" relation names it, those that name them, and so
   on. For a part of a split item, what waits on the item counts too.
3. **Age**: equal on both, the oldest. A part is as old as the item it is part
   of, so finishing comes before starting.

**A work item that came back from Review comes before all of these**, whether or
not it is in focus, and for a builder too. It is one a ui-review failed (it
carries the `fail` label of the `qa-verdict` group), or one whose pull
request merged and which is in Todo or In Progress again, whoever sent it
back. What it shipped is on `main` and failed there, and it holds the
verified commit ("UI ticks") until its fix is walked. Among several, the
order above decides.

When nothing in focus or back from Review can be claimed (all held, blocked, or needing what you
lack), start nothing. A builder is the exception: with nothing in focus left for it
to do, it takes work outside focus (see "Builder ticks"). Focus changes nothing before step 3: pull request
work still comes first, in or out of focus. Only the
owner plans the sprint, sets priorities, and adds or removes the label. Work
filed from a merged technical design joins the sprint as it is filed: the
owner's merge of the design put it there ("A merged technical design").

## Builder ticks

Some scheduled tasks exist only to build: what is in focus first, and the rest when none of that is left. Their prompt says
"run your **builder tick** as `<name>`" (with the tool: `AGENT_ROLE=builder`).
A builder is an agent like any other, with a name and label of its own
(`swarm/agent/codex-builder-1`), and everything in this file applies to it
except the tick's steps, which for a builder are:

1. **Fix a pull request that needs it** (step 1), for work in focus first.
2. **Resolve a pull request's conflict** (step 2), for work in focus first.
3. **Carry on unfinished work in focus** (step 3).
4. **Start one new work item in focus** (step 4).

**When nothing in focus is left for it, a builder takes work outside focus.**
When none of these steps applies to work in focus, in any of its repositories,
it takes the same steps for the rest: it fixes a `swarm/pr` PR that needs it,
carries on a draft whose work item is ready to build, then starts one new
work item from Todo, in the order "Focus" gives. A draft's work item is ready
to build when it is in Todo or In Progress, waits for no pm or architect tick
and no person, and needs nothing the builder's sandbox lacks; a draft that
carries `swarm/needs-human` itself waits too. The tool decides which it is: build
the job `next` or `more` hands you, in focus or not. What the owner wants
left alone carries `swarm/hands-off`, there as everywhere: on a work item outside
focus it holds that item's PR too, which a builder neither fixes nor carries
on. When nothing is left outside focus either, it stops.

What sets a builder apart is that it reviews nothing, and fixes only
PRs in focus while there is work in focus for it to do. The other ticks do
the reviewing, and they review a PR that is in focus (it closes, or is part
of, a work item in focus) before any other, so the builders' work merges without
waiting behind the rest.

## Reviewer ticks

1. **Resolve a pull request's conflict.** An open, non-draft `swarm/pr` PR
   that no other agent is on, whose only need is the `conflicts-with-main` label
   (one that also needs fixing is the fix step's). It doesn't matter who
   opened it. Lock it, check out its branch, merge the branch it goes into
   (the job's reason names it) into it, resolve the conflict, run its
   checks, push. A held PR doesn't count: its conflict waits for what it is
   held for.
2. **Review a pull request.** An open, non-draft `swarm/pr` or
   `swarm/review-only` PR that nobody is working on right now and that nobody has reviewed, that has been pushed
   to since a `changes` verdict, or that has changed since its `ok` (merging the
   branch it goes into in is no change). Review it against its work item's acceptance
   criteria and give your verdict with `agent.ts done <PR> --as=review
   --verdict=ok --body=<review.md>` (or `--verdict=changes`; the job carries the
   command). It posts the review with your marker and verdict at its end:
   `<!-- agent: <your name> verdict: ok -->` or
   `<!-- agent: <your name> verdict: changes -->`. Agents often share one
   GitHub account, where a review can only be a comment, so the marker is what
   counts; a review from that account without the marker does not count. Leave the verdict in
   a PR review. A comment with the verdict marker counts as well. A review or a comment
   counts only when it comes from someone who may push to the repository, or an agent's own App.
   The one PR you never
   review is one you opened or pushed to in this same session. Leave its
   auto-merge alone: the sweep keeps it right ("Merging"), and a
   `swarm/review-only` PR's author merges it. Take a PR that is in focus
   (see "Focus") before one that isn't.

## PM ticks

A pm tick makes work ready to build; it builds nothing. Its prompt
says "run your **pm tick** as `<name>`" (with the tool:
`AGENT_ROLE=pm`). It has a name and label of its own (`swarm/agent/claude-pm-1`) and, like
every tick, takes one job at a time until its time is spent: the work item
it already holds, else the next one the owner labelled `swarm/task-breakdown`
or `swarm/design` that is in Backlog or Todo, nobody holds, and is not
`swarm/hands-off`. Labelled work in focus comes
first; then priority; then the item more open work waits on. It reviews,
fixes and merges nothing, and never moves a work item's state, except to close
one it split or filed work from (below): the owner moves the finished work to Todo, and
that is the approval. The work it files from a merged technical design is the
exception: the owner's merge of the design approved it, so it is filed in
Todo, in the current cycle ("A merged technical design"). While an item carries
either label no tick builds it, even in Todo. When none of that is left, it
writes the acceptance checklist of a finished project, a job with rules of its own ("Validating a project").

Read the work item, its comments and its images first: `agent.ts show
<key>`, then `agent.ts images <key>` and read each file it saves. On a
second pass (the owner put the label back), the comments since your last
`submit` comment are what to change.

**`swarm/task-breakdown`** asks for a work item an agent can build without asking
anything. Rewrite its description with `agent.ts describe <key> <file.md>`
(the old one is kept in a comment), keeping what the owner wrote that still
holds, and its title as "Writing a work item" says, in this shape:

- the problem or goal in a paragraph, with the spec, design and parent it
  belongs to (`Part of COU-12`, a couchy-design spec by path);
- `### Scope`: what to build, concretely enough to start on;
- `### Not in this item`: what a reader might expect that belongs elsewhere;
- `### Acceptance`: observable checks a reviewer can tick, citing any `web-ergonomics` rules by number for web work;
- `### Verify`: how to show it works (the test, the smoke flow, the
  simulator flow);
- `Blocked by COU-…` when something must land first, also set as a
  Linear relation (`agent.ts blocked-by <key> <keys>`).

Set the product labels it needs, at most one from each group (`agent.ts labels <key>
-area/api +area/app +platform/web`): its `area`, its `platform` when the work
is for that platform alone, its `repo`
when it isn't getcouchy/couchy, and `swarm/needs/<thing>` when it can't be
checked without it. Work that touches more than one platform gets no
`platform` label: take off the one it has (`-platform/web`), and never pick
one of them.

Work too big for one PR of a day or less becomes **slices**: work items of
their own beside the item, never sub-issues of it. Set the item's labels
first, then create each slice with `agent.ts create <key> <file.md>` (first
line `# <title>`, written as "Writing a work item" says). A slice is made in Backlog, with
the item's project, priority and sprint, and its product labels (those
Linear hasn't retired), `swarm/focus` and `swarm/needs/<thing>`.
`--labels=area/api,-platform/web` changes the labels for one slice: a label
takes the place of the item's in the same group, and `-<name>` leaves one of
the item's off, as for a slice that touches more than one platform while the
item's label names one. `--priority` gives it another priority. `--blocked-by` names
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
  other slice waits on), and the item is closed as Canceled with a comment
  that lists them. A closed item blocks nothing, so never close one any
  other way.

Don't create work outside the item you hold.

**A merged technical design.** A pm run that is no tick (TICK.md, "A run
started on a pull request"): it is started on the pull request that merged
the design in getcouchy/couchy-design, whose title starts `[technical-design]`. The
design's "Proposed issue sequence" is already cut and written by the
architect: you copy it into work items, you don't redesign it. You make and
change the work items yourself, in the tracker. A pull request that merged
two designs is this job twice, once for each.

What to do is worked out from what is filed already, never from what one pull
request changed. So the job is safe to do again: after a run that stopped,
after a merge nobody ran it for, and in any order.

1. **Read the design on `main` and check it.** In your clone of getcouchy/couchy-design, open
   `features/<slug>/tech-design.md` on `main`, not as one pull request
   left it. Run
   `node ../swarm/design.ts check` on it, then read each entry for what a
   program can't check: an acceptance check that isn't the spec's, a term or
   another entry's number left unexplained. If either finds a fault, see "An
   entry you can't file as written" below.
2. **Find each entry's work item.** Look first for the items whose
   description names this design
   ("Technical design: `features/<slug>/tech-design.md`"), in any project and
   any state, closed and archived ones too; then for items with an entry's
   title. An entry's item is the one with its title. Don't match by the
   entry's number: it moves when an entry is put in before it.
3. **Find the project for new items.** It is the project named after the
   spec's title (its first `# ` heading), or after the part before the colon
   when the title is over 80 characters. Never use one that is completed or
   canceled. Make it when there is none and nothing is filed from this design
   yet. Items filed before stay in the project they are in, also when they
   are in several. When the design has items and no project has the spec's
   name, ask in your comment on the pull request which project to use, and
   file nothing new.
4. **Report a match that is unclear, and write nothing for it.** That is: two
   items with one entry's title; an entry with a title no item has, while an
   open item filed from this design has a title no entry has (the entry may be
   that item under a new title); an item whose entry was taken out of the
   design. Say which entries and items in the comment of step 10. Don't guess,
   and don't cancel or close anything: that is the owner's.
5. **File what is missing, in the order of "Waits on".** An entry with no
   item gets one in Todo, in the project, in the team's current cycle (the
   owner's merge of the design is the approval; when the team has no current
   cycle, in Todo with no cycle, said under "To look at" in step 10):
   the entry's title; its goal paragraph; a line "Technical design:
   `features/<slug>/tech-design.md` in getcouchy/couchy-design, entry <n>, as merged by
   pull request <m>. Spec: `features/<slug>/spec.md`."; its body with each
   `####` heading made `###`; and under `### Design`, every contract its
   "Contracts" line names, in full, since a builder's sandbox may not reach
   couchy-design. The Labels, "Waits on", "Contracts" and "Runs" lines are
   for filing and stay out of the description. Give it the labels of its
   Labels line, and file the title as written, whatever the title check says.
   A `platform` label is for work on that platform alone: an entry for more
   than one lists none and gets none, and one that lists two can't be filed
   as written (below). Never pick one of them.
   Set its blockers as you make it: the open items of the entries its "Waits
   on" names, and any keys it gives. So file an entry after the ones it waits
   on, and have no item that waits on something in Todo before its
   blockers are set: a tick could take it. An entry with `Runs: after the project merges` is filed outside the
   project, so it doesn't hold the project's pull request. It goes in
   Todo and the cycle like the rest, since the entries it waits on hold it
   until the project merges. One that waits on no entry has nothing to hold
   it: leave it in Backlog, in no cycle, and put it under "To look at".
6. **Leave what is unchanged.** An item whose entry reads as it did when the
   item was filed is left alone, whatever state it is in. Compare the entry
   with what was filed, not with what the item says now, and never overwrite
   a hand edit for an entry that did not change. What was filed is the design
   as the pull request named in the item's line merged it. For an item whose
   line names no pull request, it is the design as it stood on `main`
   when the item was created. Your clone is shallow, so fetch the file's
   whole history first (`git fetch --unshallow`, then
   `git log -p -- features/<slug>/tech-design.md`).
7. **Update a changed entry in place when nobody has started its item.** Not
   started means in Backlog or Todo, with no agent's
   lock, nobody assigned and no open pull request that names it. First put
   the item's title and description, as they were, in a comment on it. Then
   rewrite the description from the entry, with this pull request in its
   line, and set its labels. If the item had also been edited by hand, say so
   in the comment of step 10.
8. **File a follow-up when the item is started or done.** Leave the item as
   it is. Make a new item, "Apply the design's change to "<title>"", that
   starts "Follow-up to <key>", shows only what changed in the entry, part by
   part, and then gives the entry whole as it reads now. It goes where step 5
   puts a new item: Todo, in the current cycle. Relate it to the
   first item, and make it wait on that one only while that one is open. A
   follow-up nobody has started is itself updated in place when the entry
   changes again, so an entry never has two waiting. File none with nothing
   in it.
9. **Bring the blockers of items filed before to what "Waits on" says.** A
   follow-up stands for its entry with the item it follows. Add what is
   missing to an item nobody has started. Take away only a blocker that the
   design no longer has between two items filed from this design, and touch
   no other relation. On a started item change nothing, and report it.
10. **Read back, search again, then comment.** Read every item you made or
    changed against the design, line by line, its labels too, and correct
    what differs: a tracker may store a list or a table its own way, and may
    keep one of two labels of a group, but no line may be missing or changed.
    Search for every entry's title once more: a second item for one entry,
    which another run may have made meanwhile, is reported, not removed. Then
    comment on the pull request. Start the comment "Filed", and list each
    entry's number with its key under what was done with it: filed, follow-up
    filed, updated in place, left. Under "To look at" put every match of step
    4, every hand edit of step 7, every second item, and every label or
    blocker you could not set. Write the comment to a file and post it with
    `gh pr comment <n> --repo getcouchy/couchy-design --body-file <file>`: its backticks
    would be run inside a shell's quotes. End the run.

**Look at an item again just before you write to it.** An item somebody took
since you first read it is started: it gets step 8, not step 7.

The owner's merge of the design approves the items you make from it, and
nothing else. Move no item that was filed before to Todo, or into the
cycle: where it is now is the owner's doing, so one still in Backlog goes under
"To look at". A run that stopped halfway leaves what it filed ready to
build, each item after the ones it waits on, and doing the job again files
the rest.

**An entry you can't file as written** (what `design.ts check` lists, and
what you found yourself) goes back to the architect, not to a person. File
nothing. Say in one comment on the merged pull request which entries, and
what each lacks (from a file, with `--body-file`), and hand the same text to
the architect in Orca (`couchy-architect`). The handoff starts an architect run, which
corrects the design in a new `[technical-design]` pull request; its merge
starts a pm run again. Change no entry's scope, acceptance or design yourself.

**A work item left from the old hand-off.** Until 31 December 2026 a work
item stood for each design ("Technical design: <slug>") and for its filing
("Task breakdown: <slug>"). None is made now, and nobody claims, submits or
works through one that is left. When you have filed a merged design and such
an item for it is still open, move it to Done with a comment
that links your "Filed" comment. This is the one exception to "Don't move a
work item to Done yourself" ("Where the work is").

**`swarm/design`** asks for the breakdown and the design. Clone
getcouchy/couchy-design beside your checkout, read its `README.md` and
`AGENTS.md`, and open one PR there titled `[design-spec] <title>`
(`swarm/pr` is not for it: the owner
reviews and merges design PRs) that adds `features/<slug>/spec.md` from
`features/_template/` with `status: Draft` in its frontmatter and its wireframes,
`wireframes/NN-<screen>.html`, at the sizes the README gives. Render each
wireframe to PNG (`npx -y playwright screenshot --viewport-size "1440, 900"
--full-page file://$PWD/<file>.html <file>.png`, or 390 × 844 for a phone
frame) and attach the PNGs to the work item (`agent.ts attach <key>
<file.png>…`), so the owner can review in Linear. The rewritten description
points at the spec by path and at the PR. Neither the spec nor the PR has open
questions: decide what has a likely right answer and record it under the spec's
"Decisions". One that is really the owner's (couchy-design's `AGENTS.md`,
"Questions for the owner") is asked before the PR opens, with
`agent.ts needs-human <key> "<question>"`, which moves the item to Needs Human,
and the tick moves on.

**Done:** `agent.ts submit <key> "<summary>"` comments the summary (what
changed, the slices, and the design PR),
takes off `swarm/task-breakdown` or `swarm/design`, and your lock. With
`--replaced-by` the item is Canceled as well, and with `--filed` it is Done and
keeps its label. A breakdown that isn't finished when the tick ends stays locked until
`finish`, keeps its label, and the next pm tick carries it on from the
comments and the PR.

## Architect ticks

An architect run writes a feature's technical design; it builds nothing, and
reviews, fixes and merges nothing. It is no tick: it is started on a pull
request in getcouchy/couchy-design, or by a pm run's handoff (TICK.md, "A run started on a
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

## UI ticks

A ui tick walks merged work in a browser. It builds nothing, reviews no code,
and merges nothing. Its prompt says "run your **ui tick** as `<name>`" (with
the tool: `AGENT_ROLE=ui`). It has a name and label of its own
(`swarm/agent/claude-ui-1`).

Pull requests merge without waiting for it. Its work is every work item in
Review that no ui-review has given a verdict since its last merge, the
one whose merge is oldest first, in focus or not. It leaves a design that waits there
for the owner's merge (`swarm/tech-design`, `swarm/design`), an item marked
`swarm/hands-off`, and one another agent holds. `next` locks the item where it
is, in Review: the one place an agent's label goes on merged work.

Start the app once, on `main`, as your repository's `AGENTS.md` says for a
ui tick, and keep it for the whole tick. A finished walk doesn't end the tick,
and the next item needs no new start while the app's commit contains that
item's last merge (the job's `contains`). A ui tick is longer than the others,
since it pays for that start once: its limit and ceiling are its role's own in
the settings, and `next` and `more` count by them (the job's
`minutesToCeiling`). For each item:

1. Read it with its comments (`agent.ts show <key>`). Check first whatever
   an earlier failure says failed.
2. Walk each acceptance check the way a person would, at 1440 × 900 and at
   390 × 844. Judge from what you see in the browser, never from the code.
3. Save a screenshot of each check and attach them
   (`agent.ts attach <key> <file.png>…`), so the owner sees what you saw.
4. Give your verdict:

```bash
node ../swarm/agent.ts done <key> --as=ui-review --verdict=pass --at=<the commit you walked> --body=<what you checked.md>
```

| Verdict | When | The work item |
| --- | --- | --- |
| `pass` | every check seen working, at both sizes | stays in Review, for the owner |
| `partial` | nothing failed, but the app's data couldn't show some checks: say which (what you filed as follow-ups doesn't count) | stays in Review |
| `not-judged` | a browser can't show it at all (an iOS-only sheet) | stays in Review |
| `fail` | a check seen failing, or broken at either size | goes back to Todo |

`done` refuses a commit that lacks the item's last merge into `main`, so a
stale checkout can't pass new work. For work that went through its project's
branch that is the merge of the project's own pull request, which is squashed:
walk `main`, never the project's branch. While no such merge is found, `next`
doesn't offer the item and `done` takes no verdict on it. It posts what you checked as a comment that ends with
your marker (`<!-- agent: <your name> ui-review: pass at <commit> -->`), puts
the verdict's label on the item in place of any earlier one, moves a failed
item to Todo, and takes your lock off. The four verdicts are the labels of
Linear's `qa-verdict` label group (`pass`, `partial`, `fail`,
`not-judged`), which takes one label for each item.

**What a walk finds beyond the item's checks.** Polish, a minor UX
problem, or a bug next to the item but outside its scope, written or implied,
is neither a failure nor a reason to hold the item. File each as a work item
of its own while you still hold the item:

```bash
node ../swarm/agent.ts create <key> <follow-up.md> --qa-feedback
```

It is made in Todo in the sprint, in the item's project, with its
product labels and priority, `swarm/qa-feedback` (for the owner's reports) and
a "related" link to the item. Write it as "Writing a work item" says: the
title in the person's words, what you saw, with the steps and a screenshot,
and acceptance a builder can check. A bug gets the labels your repository's
`AGENTS.md` asks of one (`--labels=…`). One follow-up per finding, never the item's own
checks: a check that fails is a `fail`. A question with no likely right answer
(what a pane should hold) stays a note for the owner. Name each follow-up in
your comment.

Then judge. Filing clears a `partial` only when every reason for it is polish
or an out-of-scope bug you flagged and filed: then the verdict is `pass`. A
check the app's data couldn't show, or a question left for the owner, keeps
it `partial`.

A `fail` is the next builder's job, and your comment is all that builder
gets: name the check that failed in the item's own words, the steps to
reproduce it, and what you saw. A defect inside a check that otherwise holds
(a sentence printed twice, a toast worded differently) is a follow-up, not a
failure. Never move a work item to Done: a pass waits in
Review for the owner. When another pull request for the item merges, the
sweep takes the verdict's label off, and the item is walked again. A label that
was lost with no newer merge the sweep puts back from your marker. It never does
for an item that a person has taken a verdict's label off, even one walked since,
that was split, or that links another repository's pull request: that one is
walked again.

Your verdicts move the **verified commit**: the newest commit on `main`
with no merged work before it that still waits for a walk or failed one. The
sweep works it out on every run and writes it on the Agent desk, and
`node ../swarm/agent.ts verified` prints it, with what holds it. The item
whose merge is oldest is the one that holds it, which is why `next` offers
that one first. Work that is only on its project's branch holds it too, until the
project merges and the item is walked; the desk says so, and that the owner must
move the item on where the project doesn't merge through its branch's pull
request. Failed work whose fix has merged into its project's branch, and so is in
Code Complete, holds it until the fix has shipped to `main` and is walked.

## Validating a project

The owner walks each work item in Review on its own. A project gets one pass more,
over the whole of it, before it is marked complete: a short list of what a
person can now do, which the owner walks once.

**The checks come from the feature's spec.** Its "Acceptance checklist" section says what the
owner will walk when it is all built, and the owner approves it by merging the
spec. The checks inside each work item are another thing: they cover one item in
detail, and its reviewer and the owner use them on that item alone. Where there is no spec, or
the spec has no such section, the pm tick writes the checks from the work items.

What a project's status means here:

| Project status | Means | Who moves it on |
| --- | --- | --- |
| In Progress | its work is being built, reviewed and walked, or its checklist is being written | the pm tick that writes the checklist, to Validation |
| Validation | everything in it has shipped, and its "Acceptance checklist" waits for the owner's pass | the owner: to the workspace's completed status when it passes, or back to In Progress when a check fails |
| Completed, Canceled | finished, or not being done | nobody |

**When a checklist is due.** The sweep files "Write the acceptance checklist for
<project>", labelled `swarm/validation`, in Todo and in no project, once a project in
In Progress or Validation has shipped something and has nothing left that is:

- open, in any repository: Backlog, Needs Human and Code Complete count as open;
- or in Review without a ui-review's verdict. With a verdict, an item in Review
  doesn't hold the checklist back: the owner may walk the list first and close the items
  after.

It asks again when the project comes back to In Progress and its work has shipped,
or when something ships that the checklist doesn't name. `P-COU-64` never
finishes, so it has none.

**The checklist is a document on the project**, "Acceptance checklist", with a box for each check. It
is the spec's list, with how to set up, the items each check covers, and a
line on each check where the build differs from the spec.
The owner's pass:

- ticks each check that holds, or whose difference from the spec is fine as it is;
- under one that doesn't, writes what they saw, on a line of its own, and leaves it unticked;
- then moves the project: to the completed status when every check holds, else back to
  In Progress, which is what sends the notes to the swarm.

Each note becomes a work item in the project, and the project returns to Validation once
they have shipped, with the checks to do again unticked and the rest as the
owner left them. Sending a single item back from Review still works as it always has.

**No agent marks a project complete**, takes a tick off for any other reason, or
changes a project's status by hand: `done --as=validation` moves it to Validation,
and nothing else here moves one. The Agent desk lists each project that is
ready, with how far the owner's ticks are.

**Write the acceptance checklist of a finished project.** The sweep files a work item for it, labelled
`swarm/validation` ("Validating a project"), and it is a job of its own: change
no code, and walk nothing.

1. **Read what there is.** `agent.ts checklist <key>` gives the project, every
   item it shipped, and the checklist already on it, if any, with the notes
   Eric left (`failed`). Read each shipped item with its comments
   (`agent.ts show <key>`): its acceptance checks, and what the ui-review saw or
   couldn't show. Read the feature's spec in getcouchy/couchy-design: the project's
   "Technical design" item or its other items name it.
2. **A note under a check is a failure to fix first.** File each as a work item,
   unless its fix has shipped already (an item in `shipped` that the checklist
   doesn't name):
   `agent.ts create <key> <fix.md> --labels=<area, platform…>`, written as
   "Writing a work item" says, with the check in its own words, the note, and
   the item that shipped it. It goes in the project, in Todo in the sprint: the note
   is the approval. Then end with
   `agent.ts submit <key> "<what failed, and what you filed>" --filed=<their keys>`.
   The project stays in In Progress, and the sweep asks for the checklist
   again once they ship.
3. **Otherwise write the checklist.** Take the checks from the spec's
   "Acceptance checklist" section, on couchy-design's `main` as it is now.
   Eric approved them there before anything was built. Where the
   project has no spec, or its spec has no such section, write the checks
   yourself from the work items. Then finish:

```bash
node ../swarm/agent.ts done <key> --as=validation --body=<checklist.md> --spec=<the spec.md, where it has the section> --seen=<the `seen` that checklist printed>
```

It puts the list on the project, moves the project to Validation, and the work item
to Done. It refuses while the project has work that hasn't shipped, when a
shipped item isn't named, when a check of the spec is missing or reworded, and
when the list has changed since you read it.

**The spec's checks are copied, not improved.** Each keeps its words and its
place, and you add none. What you add:

- **"Before you start"**, at the top: the build or address, the accounts, the
  devices and the data one walk needs.
- **The items each check covers**, in brackets at its end.
- **What Eric should know before trusting it**, after the check's own words:
  - "Not seen by an agent yet", where no ui-review could show it (a `partial` or
    `not-judged`). Those matter most.
  - "The build differs: <what it does instead, and the item that decided so>",
    where what shipped isn't what the spec says. The spec's words stay, and
    Eric ticks the check to accept the build as it is, or writes a note to have it changed.
  - "Not found in the code", where nothing in the project built it. Done isn't
    proof that it was: for an item with no merged pull request, look for the
    thing itself.

An item that no check covers goes under "Left out" with why: there is nothing
to see, or it adds something the spec's list doesn't mention, and then say what
a person would see. So every item is in the list once, and Eric can tell
nothing was dropped.

**On a list that is there already, keep every tick and its order.** Take the
tick off only where something that shipped since changes that check. Where a fix shipped
for a note, replace the note: end the check with "Fixed in <key>, check it again".

```markdown
<One or two sentences: what people can do now that they couldn't before.>
<"The checks are from the spec." with its address, or "The spec has no checklist, so these are written from the work items.">

**Before you start:** <the build or address, the accounts, the device, the data>. About <n> minutes.

## Checks

- [ ] <The spec's check, word for word: do this, there. You see that.> (ABC-12, ABC-15)
- [ ] <The next one.> Not seen by an agent yet. (ABC-14)

## Left out

- ABC-11: <why there is nothing to see, or what it adds that the spec's list doesn't mention>.
```

**Checks you write yourself**, where no spec lists them, follow the rules the
spec's do. Each item was reviewed and walked on its own, so the list is for what
nobody has looked at, the project as a whole:

- **A check is something a person does in the app and what they then see**, in
  the words on the screen. No code, route, table, flag or test, and nothing that
  needs a terminal. One line each: anything under a check is Eric's note.
- **Follow what a person came to do**, across items: "make a collection, give it
  to a team, and see it from a member's account" is one check, not three.
- **Put them in the order one walk takes**, each starting where the last ended.
- **5 to 12 checks**, about 20 minutes. Past that, merge checks, and leave out
  wording, spacing and rare states that an item's own review saw.

Where nothing a project shipped can be seen by a person (tooling, CI), write a
line that starts "Nothing to check:" with why, in place of the checks.

## What you may take

- `swarm/needs/<thing>` on a work item (in Linear `needs-<thing>` in the
  `swarm` group) means the work can't be checked without it:
  `swarm/needs/ios-sim` (a simulator), `swarm/needs/design` (read access to couchy-design).
  Take it only if your sandbox has that.
- Nothing else holds a work item back. Which agent takes it doesn't matter:
  every session starts from the same work item, spec and code. Several agents
  may hold items with the same `area/*` label at once; the label says what
  part of the product an item is in. If two PRs touch the same lines, the second to merge
  gets `conflicts-with-main` and its author merges the branch it goes into in, `main` or its
  project's branch, as the fix job's reason names (step 1).
- Sessions that share one name share one label, so they can't tell each
  other's locks apart. Give every scheduled task or coordinator that should
  work on its own a name of its own; sessions that do share a name tick one
  after another, not at once.

## What watches the agents

A scheduled job runs `jobs/sweep.ts` for a home repository, every 10 minutes or so
(README.md, "Running the housekeeping").
For getcouchy/couchy it is a CronJob on kube-1 (that repository's `docs/ci.md`,
"Agent sweep"), and getcouchy/couchy-agent has one of its own beside it.
Each sweeps only its own repository's work items and pull requests. It removes a lapsed claim and settles a doubled one, keeps
`swarm/blocked` on the open work items that have an open blocker, moves
work items with their pull requests (In Progress from Todo, never Backlog, with
a link while one is open, Review or Done once a pull request that closes them merges, or
once the last sub-issue of a split item is done), and it keeps the **Agent desk**
work item in Linear current with whatever is overdue: a ready work item in focus
no agent has taken, a PR without a review, a failing PR its author left, a PR whose
auto-merge it couldn't turn on or off itself (it keeps auto-merge right: "Merging"), a PR held with `swarm/hold` for a day, anything
waiting on a person (a work item in Needs Human, a PR labelled `swarm/needs-human`;
with the work items it holds up, those in focus marked), work waiting in Review, projects in Validation, work waiting for a
pm or architect tick, an agent that stopped ticking. It does not watch getcouchy/couchy-design: a merged
spec or technical design that no run was started on shows nowhere on the desk. A pm
tick's lock on a Backlog item is expected; any other tick's lock on one is
listed.

Another job runs `jobs/reviewed.ts` every 2 minutes or so and posts the `reviewed`
status ("Merging") on every open PR's head. A PR whose newest head has no
`reviewed` status after a few minutes means that job is failing, not that the
review is missing: say in your heartbeat that the job is failing.

The tick runner sends the page for `agent.ts needs-human`, on a work item or a
PR, and tells the owner of each work item `create --ready` files. A label or
state set by hand pages nobody, and reaches the owner through the desk's "Needs
you" list alone. `jobs/page.ts` pages on the label itself, from a repository's
workflow, where one is set up.
In getcouchy/couchy no workflow pages on the label today (`docs/ci.md`, "Needs-human page"): the tick runner's pages are the ones that reach the owner.
