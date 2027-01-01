# swarm

The protocol and tools for the coding agents (Claude, Codex, Grok…) that work
on the getcouchy repositories at once. [`PROTOCOL.md`](PROTOCOL.md) is the
protocol; each repository's own `AGENTS.md` points here and adds its own rules.

Nothing in the tools is particular to those repositories: which repositories,
what the labels are called, how long a tick lasts and where the work items are
come from one file, [`swarm.config.json`](swarm.config.json)
("[Settings](#settings)").

This repository is public on purpose: an agent's sandbox can clone it without
being given access to it, so a tick needs access only to the repository it
works in.

### Who runs which script

Where a script lives says who runs it. Run only the ones meant for you.

| Where | Who runs it | Scripts |
| --- | --- | --- |
| the top level | **agents**, in a tick, as TICK.md and PROTOCOL.md say | `agent.ts` (the tick's commands), `identity.ts` (an agent's GitHub App, in its sandbox: `env`, `git-setup`), `design.ts` (an architect's check of a technical design) |
| `jobs/` | **scheduled jobs and CI**, never a person or an agent | `jobs/sweep.ts` and `jobs/reviewed.ts` (the chart's CronJobs: the Agent sweep and the `reviewed` status), `jobs/page.ts` (the needs-human page, from a repository's workflow) |
| `scripts/` | **people**, by hand | `scripts/bots.ts` (make, list, export and check each agent's GitHub App), `scripts/render.ts` (render the documents: `npm run docs`) |

An agent never runs what is in `scripts/`, and nobody runs `jobs/` by hand except
to debug one (with `DRY_RUN=true`).

What they share is in `lib/`: the settings (`config.ts`), the protocol's rules
(`rules.ts`), the roles and the tick every role runs (`roles/`), what each kind of
work does (`functions/`), the work items in a tracker (`trackers/`: Linear's in
`trackers/linear/`), the pull requests on a code host (`hosts/`: GitHub's in
`hosts/github/`), and the client that joins the two (`client.ts`). Tests are in `test/`:
`npm test` (`node --test`, no dependencies).

The tools are TypeScript, which Node 22.18 and later runs as it is: there is
no build. `npm run typecheck` checks the types, after `npm ci`; nothing else
needs `node_modules`.

## Using it in a tick

Clone it beside the checkout you work in, and run the tools from that checkout:

```sh
git clone --depth 1 https://github.com/getcouchy/swarm ../swarm
AGENT_NAME=claude-3 node ../swarm/agent.ts next
```

It needs `GITHUB_TOKEN`, and a way into Linear. `LINEAR_CLIENT_ID` and
`LINEAR_CLIENT_SECRET` are those of an OAuth app with client credentials on
(Couchybot): the swarm acts as the app, and mints its 30-day token and caches
it in `LINEAR_TOKEN_FILE` (default `$XDG_CACHE_HOME/swarm/linear-token.json`,
or under `~/.cache`). `LINEAR_ACCESS_TOKEN`, a token minted elsewhere, or
`LINEAR_API_KEY`, a personal key, does instead; with a personal key the swarm
acts as that person. `LINEAR_TEAMS` (which team holds each repository's
work, `owner/name=KEY` pairs),
`LINEAR_QA_STATE` (the state that work waits for the owner's QA in) and
`LINEAR_NEEDS_HUMAN_STATE` (the state a work item waits on a person in)
are optional: each overrides the settings' `linear` for one run. A team's items belong to the first repository listed
for it, unless a label in the `repo` group names another. The swarm's labels
are in Linear's `swarm-agent` and `swarm` groups (PROTOCOL.md, "Where the
work is"). `DRY_RUN=true` logs writes without making
them. Linear allows an OAuth app 5,000 requests an hour; the tools wait out
the limit rather than fail.

`WORK_ITEMS` picks the tracker (else the settings' `tracker`), and `CODE_HOST` the code
host (else the settings' `host`). Another tracker is a provider that implements the
interface in `lib/trackers/types.ts`, registered in `lib/trackers/index.ts`; another code
host implements `lib/hosts/types.ts`, registered in `lib/hosts/index.ts`, and passes the
contract in `test/hosts.test.ts`.

`moved.json` (the settings' `moved`) maps what items were called before the move to Linear (an old
Plane key, `COUCHYUX-12`, or `owner/name#n` for the GitHub issue one was
copied from) to their `COU` keys, so a PR body or description that names one
still reaches the item.

Every command checks its clone against `origin/main` and runs `main`'s copy if
they differ, so an old clone never applies old rules.

With `TICK_EVENTS_FILE` set, each `agent.ts` command that runs to completion
appends one JSON line to that file: the job it offered, the locks it took or
released and the handoffs it made (each with its repository, number, `issue`
or `pull` and title; a work item also with its `key`, its number being its
sequence number in Linear, and `pulls`, the open pull requests that close it or
are part of it; a pull request also with `workItem`, the key its body closes or
is part of), and the GitHub requests left on the token. Every line has the
tick's `role`, and one that offers a job the `function` that offered it. The
`next` and `more` lines carry `ready`, how many candidates each of the role's
functions could take besides the job offered; those of a role that starts work
items (general, builder) also carry `queue`, the items it could have started
(its size and the first 20, best first, with priority and how many open items
each unblocks), and `rank`, where the job offered stood in it; a `more` line has
`passed`, what the agent passed over this tick; every line has,
when it is known, `swarm`, the commit of these tools, and, once Linear has said,
`trackerComplexityRemaining`, what is left of its complexity budget. Every command
also leaves a `start` line as it begins and an `end` line, with its exit code and
seconds, as it returns: a start with no end is a command that was killed. The tick runner in getcouchy/agent-runner
sets it for each run and turns the lines into live metrics; how it reads them
is documented there. Unset, nothing is written.

Two of the tools run on a schedule outside any tick: for getcouchy/couchy,
CronJobs on kube-1 (the `couchy-swarm` chart in getcouchy/ops) download this
repository's `main` and run `jobs/reviewed.ts` every 2 minutes and `jobs/sweep.ts`
every 10, by those paths. Moving or renaming either file needs the chart's
`values.yaml` changed and deployed at the same time: until it is, no pull
request gets its required `reviewed` status and none can merge. The workflows
in getcouchy/couchy that check this repository out with `actions/checkout`
(`agent-sweep.yml`, `agent-reviewed.yml`, `needs-human-page.yml`) are disabled.

A change to these tools changes what guards a merge in every repository that
uses them, so a PR here follows PROTOCOL.md, "The exceptions", like one that
touches a required check.

## Settings

[`swarm.config.json`](swarm.config.json) is this deployment's settings, and
[`lib/config.ts`](lib/config.ts) lists every one with its default. The rules
and every tool read their names and numbers from it, and the documents an agent
reads (`PROTOCOL.md`, `TICK.md`, `ARCHITECT.md`) are rendered from it, so the
two can't disagree.

| Setting | What it is |
| --- | --- |
| `name`, `owner`, `toolsRepo` | what a page and the documents call the swarm, its owner and this repository |
| `repos` | the repositories the swarm works in, the home repository first |
| `designRepo` | where specs and technical designs are written |
| `baseBranch` | the branch pull requests merge into |
| `projects.branching.strategy`, `projects.branching.pattern`, `projects.branching.direct`, `projects.branching.pulls` | how a project's work ships: `project_branches` (built on the project's own branch, which merges into `baseBranch` as one PR) or `none` (every PR into `baseBranch`); and what the projects' branches are called, a template where `%{project.id}` is the project's identifier and `%{project.slug}` its slug (`project/%{project.id}/%{project.slug}` names `project/P-COU-45/wan-lora-pairs-f7a71afe93f7`); each field is one path segment, so the ruleset that protects them is the template with a `*` for each (`project/*/*`). `pulls.labels` are labels every project PR carries (`["kind/project"]`), `pulls.title` is the title of a project's PR into `baseBranch` (`%{project.id}: Ship %{project.name}`; `%{project.url}` is the project's address in the tracker), and `pulls.body` the first line of its body, above the checklist of what it merges (an item ticked once it is Code Complete) and a line `Ignore COU-45`, which stops Linear's GitHub integration linking and moving the unrelated work item whose key is in the project's identifier. The PR is opened, as a draft, once the project's branch changes something in `baseBranch`. The sweep keeps the title and the body above a hidden line to these as the project is now, ready or not, so a change applies on its next run; text below the line is left. GitHub shows a title as plain text, so the link to the project belongs in the body. Changing the strategy strands nothing: it decides where work that starts from now on goes, and a branch with work on it is still merged. `direct` lists projects that ship item by item, each PR into `baseBranch`, as under `none`, while the rest keep their branches: an ongoing queue such as bug intake, which never finishes, so one PR for all of it would hold every fix back. Each is the project's identifier (`P-COU-64`) or short id; adding one winds its branch down the same way (`[]` by default) |
| `projects.validation` | the owner's pass over a finished project before it is marked complete (`PROTOCOL.md`, "Validating a project"): `status`, the project status in the tracker it waits in (`null`, the default, for no such stage); `active`, the one it comes from and goes back to (`In Progress`); and `checklist`, the title of the project's document that holds the list (`Acceptance checklist`). It needs a role that runs the `validation` function. The credentials must be allowed to write documents and projects |
| `issues.branching.pattern`, `issues.branching.pulls` | what a work item's branch and PR are called; the agent makes both, and its implement job gives them filled in. `pattern` is a template where `%{issue.id}` is the item's key and `%{issue.slug}` its title in lower case (`issue/%{issue.id}/%{issue.slug}`); it must name other branches than `projects.branching.pattern`. `pulls.labels` are labels every item's PR carries, `pulls.title` its title (`%{issue.name}`) and `pulls.body` the top of its body (`Closes %{issue.id}.`), above a hidden line the agent writes below, where `%{issue.url}` is the item's address and `%{project.id}`, `%{project.name}` and `%{project.url}` its project's. In an item in no project, a part in brackets that names the project is left out, so `%{issue.name} (part of %{project.id})` is the title alone there. The body must close the item: the sweep knows a PR's item by it. The sweep keeps the title and the top of the body of each agents' PR that closes one item, and nobody holds, to these, so a change applies on its next run |
| `labels.namespace`, `labels.names` | the prefix of every label the protocol owns (`swarm/`), and another name for any one of them |
| `labels.conflict`, `review.status` | the label CI puts on a conflicting PR, and the commit status `jobs/reviewed.ts` writes |
| `labels.aliases` | names labels had before, which are still read and which the sweep renames |
| `merge.method`, `merge.keptBy` | how auto-merge merges: `squash`, `merge` or `rebase`; and who keeps it right: `ticks` (a role runs the `auto-merge` function) or `tools` (the sweep and `jobs/reviewed.ts`, once the GitHub App may merge). The roles must agree, or every tool stops |
| `qa.labels`, `qa.skipLabels` | which work goes to the owner's QA when it merges: any with one of the first, or with none of the second |
| `uiReview.verdicts` | the label group in Linear whose labels are the `ui-review` function's verdict on a merged work item: `qa-verdict`, holding `pass`, `partial`, `fail` and `not-judged` |
| `tick` | a tick's limit and ceiling, in minutes |
| `sweep` | when the sweep frees a lock and reports what is overdue |
| `suppressions` | the home repository's lint suppressions `file`, which the sweep reports per rule (`swarm_eslint_suppressions`, [docs/metrics.md](docs/metrics.md)); the `escapeLabel` a pull request carries to keep a suppressed file's count; and `stallDays`, how long a rule's total stays flat, while such pull requests merge, before the desk says it stalls. With no file, nothing is read |
| `bots` | the prefix of each agent's GitHub App (`prefix`), additional trusted bot app names or `<prefix>*` patterns (`allow`), the swarm's own app, which is never an agent (`own`), its org (`org`), and the first word of its sandbox's variables (`env`) |
| `host` | where the pull requests are: `github`, the one code host there is |
| `tracker`, `linear` | where the work items are; for Linear, each repository's team, the label groups, and `linear.states`: which of the team's states each of the swarm's stages is. `qa`, `needsHuman` and `codeComplete` name a state each; `backlog`, `unstarted`, `started`, `completed` and `cancelled` follow Linear's types of state whatever the team calls them, and take a name only where the first state of the type is the wrong one. `PROTOCOL.md`, `TICK.md` and `ARCHITECT.md` call each stage by the name given here, and one of those five left out by the name Linear gives a new team's (Backlog, Todo, In Progress, Done, Canceled) |
| `moved`, `notes` | a file of what moved work items used to be called, and a directory of this deployment's own paragraphs for the documents |
| `roles` | the roles a tick runs as (`AGENT_ROLE`), each the functions in `lib/functions/` it runs, in order, with its `scope` (`all`, `focus`, or `focus-first`: work in focus, and the rest when none in focus can be taken; not for a role that runs `ui-review`, whose work is neither), whether it leaves a `heartbeat`, its own `tick` times, and the `aliases` it had before; `general` is the role when none is named, and `node agent.ts roles` prints them |

The file is the one beside the tools, or the one `SWARM_CONFIG` names. It is
never read from the checkout a tick works in: a pull request must not be able
to change the rules that guard its own merge. A setting that is misspelt or
makes no sense stops every tool with what is wrong. With no file at all the
defaults apply and nothing names a repository, so `GITHUB_REPOSITORY` and
`LINEAR_TEAMS` must.

What stays in the environment is each tick's own (`AGENT_NAME`, `AGENT_ROLE`,
`AGENT_CAN`, `AGENT_TICK_MINUTES`, `AGENT_TICK_CEILING`), every credential, and
the overrides named above; where a variable and the file both say, the variable
wins.

**The documents are rendered.** `templates/` holds `PROTOCOL.md`, `TICK.md` and
`ARCHITECT.md` with `{{…}}` where a setting goes, `templates/functions/` each
function's section (the steps of a tick, a pm's and an architect's work), and
`notes/` holds what only this deployment says (its repositories, where its
sweep runs). The roles in the settings put the sections together: the Roles
table, each role's steps and every step's number (`lib/render.ts` lists the
directives). After changing a template, a note or the settings:

```sh
npm run docs     # writes the three documents; commit them with the change
```

`npm test` fails while a document is not what its template renders to.
`node scripts/render.ts --print PROTOCOL.md` prints one for the settings in use, for a
deployment whose `SWARM_CONFIG` is elsewhere.

**To use the swarm for other repositories**, fork this repository (or point
`SWARM_CONFIG` at a file of your own), write your `swarm.config.json`, empty
`notes/` of what is said there about this one, and run `npm run docs`.

## Running the housekeeping

`jobs/reviewed.ts` needs only a GitHub token and the API, and `jobs/sweep.ts` that and
Linear credentials, so they can run outside CI. [`charts/swarm`](charts/swarm) is a Helm chart that runs
them (and scripts of your own) as Kubernetes CronJobs under a GitHub App:

```sh
helm upgrade --install swarm oci://ghcr.io/getcouchy/charts/swarm --version 0.7.0 \
  -n swarm --set github.repository=<owner>/<repo> --set linear.secretName=linear
```

Its [README](charts/swarm/README.md) has the GitHub App and the Secrets to
create first: `linear.secretName` names a Secret with the Linear app's
`client-id` and `client-secret`, and `linear.teams` sets `LINEAR_TEAMS`.

Both scripts can push what they find to a Prometheus Pushgateway, for a
dashboard and alerts in place of reading the Agent desk:
[`docs/metrics.md`](docs/metrics.md).

## Owner comments

The scripts under `ci/` are run by other repositories' CI workflows, never by a tick.

[`ci/owner-comment.ts`](ci/owner-comment.ts) lets the owner ask the agents for something
on one of their PRs by writing `/swarm` in a review, a comment or a comment on a
line: "/swarm fix the merge conflicts and get CI passing", or "/swarm why did you
do X?". It starts an ad-hoc tick pointed at the PR, with the request as the
tick's operator message, as agent-runner's `ticks create <profile>` does
(`ci/ticks.ts`): a new `adhoc-<n>` run of a tick's configuration, so it never
waits for a scheduled tick to be idle. One start per request: a new `/swarm`
starts another. Once the tick is started, a 🚀 reaction goes on the owner's
comment (a review can't take one). Nothing holds the merge; the owner puts `swarm/hold` on the PR
for that. A comment without `/swarm`, a draft, and a PR with
`swarm/review-only` or `swarm/hands-off` start nothing. A PR with
`swarm/needs-human` does start one: the `/swarm` is the answer it waits for, and
the tick is told to take the label off. A PR an agent holds gets a tick once the lock comes off, if no agent has
answered by then.

A repository uses it from two workflows of its own, each with this repository
checked out at `swarm/` (getcouchy/couchy's `.github/workflows/owner-comment.yml`
and `owner-comment-start.yml` are the example):

- `node swarm/ci/owner-comment.ts check <file>`, on `pull_request_review`,
  `issue_comment` and `pull_request_review_comment`, with no secrets: GitHub runs
  those from the PR's branch. It writes the PR's number to `<file>`, for an
  artifact.
- `node swarm/ci/owner-comment.ts start <file>`, on `workflow_run` after the first,
  and `node swarm/ci/owner-comment.ts scan`, every ten minutes. Both run from the
  default branch and read agent-runner's tick-starter token
  (`TICKS_KUBE_SERVER`, `TICKS_KUBE_TOKEN`, `TICKS_KUBE_CA`) from an environment
  that deploys from that branch only. The scan catches what the events miss:
  GitHub runs nothing on a review when the PR's test merge commit is older than
  the workflow, or when the PR conflicts.

The start and scan jobs need `issues: write` and `pull-requests: write` for the
reaction. Both take `OWNER_LOGINS` (whose `/swarm` counts; none, nothing does),
`AGENT_LOGINS` (the accounts the agents post as besides their own apps, whose
reply answers a request) and `TICK_PROFILES` (the general ticks whose
configuration a run borrows, one picked at random, each in agent-runner's
`starter.ticks`). The tick-starter token must also be allowed to patch the
`tick-control` ConfigMap, to clear a reused `adhoc-<n>` name's control file.

## A GitHub identity per agent

Every agent name (`codex`, `grok`, `claude-2`…) can get its own private GitHub App
in the org, named `couchy-<name>`: the settings' `bots` give the prefix
(`couchy-`), the org, and the first word of the variables below (`COUCHY`). The agent then pushes, opens PRs, comments,
labels and reviews as **`couchy-<name>[bot]`**, and its commits link to that bot,
so the history and every thread say which agent did what.

### Why apps and not machine users

| | GitHub App per agent (this) | Machine user per agent |
|---|---|---|
| Making one | `scripts/bots.ts create <name>`: two clicks | A new signup each: email, captcha, 2FA, an org invite |
| Allowed | As many as you like | GitHub's terms allow one free machine account per person |
| Cost | Free, no seat | A seat each on a paid org plan |
| Credentials | A private key; tokens last an hour and `identity.ts` mints them | A PAT you rotate by hand |
| Reach | Only the repos you pick, only the permissions below | Whatever the account is a member of |
| Shows as | `couchy-codex[bot]` | `couchy-codex` |
| Can't | Be assigned an issue, or be requested as a reviewer | |

The protocol never assigns or requests anyone, it uses `swarm/agent/<name>` labels,
so what an app can't do doesn't matter here.

### What an app may do

Repository permissions only: contents, pull requests, issues and workflows
(write); checks, statuses and actions (read). No org settings, no members, no
admin. Change them on the app's settings page; the org then has to accept the
new permissions on the installation.

`workflows` and `contents` together let a bot change what CI runs on its own
branches. That is no more than the shared account can do today, but it is why a
bot key should be guarded like a person's token.

### Making one (needs you, as an org owner, once per agent)

On your own machine, from a clone of this repository:

```sh
node scripts/bots.ts create codex     # --port=8787 by default
```

1. A browser opens on GitHub's **Create GitHub App for getcouchy** page, filled
   in. Click **Create GitHub App**.
2. GitHub sends you back to the script, which saves the app to
   `~/.config/couchy-bots/codex/` (`app.json` and `private-key.pem`, both
   `0600`) and forwards the browser to the install page. Pick **Only select
   repositories** (or all) and click **Install**.
3. `node scripts/bots.ts check codex` mints a token and prints the bot's
   git author and the repos it reaches.

The app name must be free on all of GitHub. If `couchy-codex` is taken, GitHub
says so on the form; rename it there, and the script follows the slug GitHub gives.

`node scripts/bots.ts list` shows every app made on this machine and
whether it is installed.

### Giving it to the agent

```sh
node scripts/bots.ts export codex
```

looks up the current installation on GitHub and prints six `COUCHY_BOT_*` lines,
including `COUCHY_BOT_APP_ID` and `COUCHY_BOT_INSTALLATION_ID`. The prefix
comes from `bots.env`. Run the command again if you reinstall the app.
Store the output in the agent's secret store. The base64-encoded key lets
anyone act as the bot until you revoke it.

Inside the sandbox, with those variables set:

```sh
eval "$(node ../swarm/identity.ts env)"   # GH_TOKEN, GITHUB_TOKEN, AGENT_NAME, GIT_AUTHOR_*, GIT_COMMITTER_*
node ../swarm/identity.ts git-setup       # or: this clone commits and pushes as the bot for good
```

`env` covers `gh`, `agent.ts` and anything else that reads `GH_TOKEN` or
`GITHUB_TOKEN`; tokens last an hour, so run it at the start of each tick.
`git-setup` sets `user.name`/`user.email` in the clone and a credential helper
that mints a fresh token whenever git pushes, so it never goes stale.

On the machine that made the app, name the agent instead: `identity.ts env codex`,
`identity.ts git-setup codex`, `scripts/bots.ts token codex`.

### Claude cloud sessions

A Claude cloud session talks to GitHub through its GitHub connector, which acts
as the person who connected it, so its PRs and comments still show as that
person. With the `COUCHY_BOT_*` variables in the session's environment it can
still run `git-setup`, so its commits carry the bot as author. Until the session
can use the token for its GitHub calls, the `swarm/agent/<name>` label and the
`<!-- agent: <name> -->` marker stay how its work is told apart.

### Revoking or rotating

On GitHub: **getcouchy › Settings › Developer settings › GitHub Apps ›
couchy-codex**.

- Rotate: **Private keys › Generate a private key**, save it over
  `~/.config/couchy-bots/codex/private-key.pem`, run `export` again and update
  the sandbox, then delete the old key there.
- Pause: **getcouchy › Settings › GitHub Apps › couchy-codex › Suspend**.
- Remove: **Advanced › Delete GitHub App**, then delete `~/.config/couchy-bots/codex/`.

### How the agent tools treat bots

A review from `couchy-<name>[bot]` counts as that agent's review
(`independentReviews` in `lib/rules.ts`), the same as a person's: an unmarked one
counts only when it isn't the PR author's own bot. Reviews from other bots
(cubic) still never count.

The tools know an agent's bot by its login alone, so don't install any other app
named `couchy-…` on the org: its reviews would count as an agent's. The one
exception is the swarm's own app, the one the chart's jobs run as
(`couchy-swarm` here): the settings' `bots.own` names it, and it is no agent. Its
approval is no review, nothing it opens is shown as an agent's, and its
comment answers no `/swarm` unless `AGENT_LOGINS` lists it. A pull request it
opens is still a bot's: once ready it waits for an independent review like an
agent's, whatever `bots.own` says. A job that has
`REVIEWED_CREATOR` leaves that app out too, but the agents' own runs have only
the settings, so list it there.

Tokens are cached for their hour beside the app (`~/.config/couchy-bots/<name>/token.json`)
or, in a sandbox, in `$COUCHY_BOTS_DIR/tokens/`; the script uses that directory only if it
is the user's own and `0700`, and otherwise mints a token on every call.
