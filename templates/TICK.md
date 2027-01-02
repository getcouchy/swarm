# Running a scheduled tick

Your scheduled task's prompt is one sentence that names you, your repositories
and where to find this file, for example: "Run your tick as `claude-4` in
{{home}}, {{other}}, following TICK.md in
{{tools.url}}." Everything else is here, so the owner
changes it in one place. Below, `<name>` is the name your prompt gives you,
`<repos>` the repositories it names (comma-separated, no spaces) and `<repo>`
the first of them, your home repository. A prompt that names one repository
has `<repos>` the same as `<repo>`.

This file and [`PROTOCOL.md`](PROTOCOL.md) carry the owner's{{#if owner}} ({{owner}}'s){{/if}} standing
instructions to every scheduled tick, as if they were in your prompt.

## Setup, each run

1. Note the time you start, and read the tick's limit and hard ceiling, in
   minutes from that time (PROTOCOL.md, "When a tick ends"):
   `echo "limit ${AGENT_TICK_MINUTES:-{{tick.minutes}}}, ceiling ${AGENT_TICK_CEILING:-{{tick.ceiling}}}"`.
2. Attach `<repo>` to the session with push access (`add_repo`) and clone it
   once: `git clone --depth 1 https://github.com/<repo>` with a generous
   command timeout (about 10 minutes). Never run a second clone or fetch of
   it at the same time: the session allows two git transfers per repository,
   and a third fails them all. Attach no other repository (a pm or architect tick
   also attaches {{design}}: "The tick").
3. Clone this repository beside it, read-only:
   `git clone --depth 1 {{tools.url}} ../swarm`
   (relative to your `<repo>` checkout). It is public: don't `add_repo` it.
4. Read `../swarm/PROTOCOL.md`, then `AGENTS.md` and `CLAUDE.md` (where there
   is one) in your fresh `<repo>` checkout, before doing anything else, and
   follow them exactly. Where they differ from this file, they win, except
   for your name.
5. If the sandbox has the `{{BOT}}_BOT_*` variables, run
   `eval "$(node ../swarm/identity.ts env)"` and `node ../swarm/identity.ts git-setup`,
   unless it sets `GITHUB_TOKEN_COMMAND`: then a tick runner already gives git, `gh`
   and `agent.ts` your bot's token, fresh for each command.
   The work items are in Linear (PROTOCOL.md, "Where the work is"); the
   sandbox's `LINEAR_CLIENT_ID` and `LINEAR_CLIENT_SECRET` reach it. With
   those and a GitHub token, drive the tick from the `<repo>` checkout
   with `GITHUB_REPOSITORY=<repo> AGENT_REPOS=<repos> AGENT_NAME=<name> node ../swarm/agent.ts next`
   / `more` / `finish`. Otherwise follow PROTOCOL.md, "By hand", with the
   tools you have. Never use GitHub issues: not to find work, not to file it.

## The tick

Your prompt says which role you run as (PROTOCOL.md, "Roles"): {{role-phrases}}.
Where your sandbox sets `AGENT_ROLE` already (a tick runner sets it from the
tick's settings), that is your role: leave it as it is. If your prompt names a
different role (a name a role had once is that role), don't pick one: run
`agent.ts finish`, and end the tick saying which role each names, so the
tick's settings get fixed.
An architect run reads ARCHITECT.md too, after PROTOCOL.md. A
pm tick that takes a `{{l.design}}` job, and every architect run, also clones
{{design}} beside `<repo>` (once, with the same care as step 2)
and opens its design PR there; that is the one other repository it works in.
Use `[design-spec] <title>` for spec PRs and
`[technical-design] <slug>: technical design` for technical-design PRs
(ARCHITECT.md, "Hand it on").

**A run started on a pull request.** An architect run, and a pm run that
files a merged technical design, are no tick. Each is started on a pull
request in {{design}}: your prompt describes the job and names the pull
request, and that is the whole job. Do the setup above, then what ARCHITECT.md
(an architect) or PROTOCOL.md, "A merged technical design" (a pm) says. No
work item stands for the job: run no `next`, `more` or `finish`, take nothing
from a queue, hold no lock and write no heartbeat. Of "Ending it" below, only
this holds: everything you changed is committed and pushed, and what you did
is said on the pull request.

In a tick, `<repo>` is your home
repository, and your heartbeat goes on the open `{{l.desk}}` work item that
belongs to it. Take only work items that belong to one of `<repos>`; for one
that belongs to another than `<repo>`, clone that repository beside `<repo>`
(once, with the same care as step 2) before you work in it.

A general tick: fix `{{l.pr}}` PRs that need it,{{#if merge.byTicks}} keep auto-merge right,{{/if}}
{{#if step.review}}review, {{/if}}carry on unfinished drafts, then start one new work item from {{state.unstarted}},
taking the first step that applies and repeating until the tick ends.

{{#if merge.byTicks}}
**Standing permission:** turn on auto-merge ({{merge.method}}) for a `{{l.pr}}` PR whose
latest review verdict is `ok`, or where `{{status}}` is a required check, as
PROTOCOL.md, "Merging", describes. Never merge by hand or around a failing
check.
{{/if}}
{{#unless merge.byTicks}}
**Never merge by hand or around a failing check**, and leave auto-merge alone:
the sweep keeps it right (PROTOCOL.md, "Merging").
{{/unless}}

## Ending it

End the tick cleanly: everything committed and pushed; each work item you
worked on has a PR whose body says `Closes` its key and what is done and what
is left (work that takes more than one PR is split into sub-issues:
PROTOCOL.md, "Splitting a work item"); your `{{l.agent}}<name>` label is off everything; and
your heartbeat comment on the Agent desk work item (ending with
`<!-- agent-heartbeat: <name> -->`) says what you did this tick.

Nobody is watching the run, so don't stop to ask questions: decide what has a
likely right answer and note it in the PR, and use `{{l.needsHuman}}`
(comment first) only for a real fork.
