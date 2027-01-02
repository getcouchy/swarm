# Design PR review round limits

This document is the single source of truth for autonomous review-round limits
and escalation rules on pull requests in `getcouchy/couchy-design`. Reviewer
bots' `SOUL.md` files and Orca automations point here and read this file before
deciding whether to hand off another autonomous fix round.

Identity, credentials, and review-posting mechanics live in each bot's own
configuration, not here.

## Summary

| Reviewer | PR type and repository | How rounds or checks are counted | Autonomous fix-round limit |
| --- | --- | --- | --- |
| `design-reviewer` | `[design-spec]` PRs in `getcouchy/couchy-design` | Prior `design-reviewer` review rounds requesting changes on the PR (current pass = prior count + 1) | **4** |
| `architect-reviewer` | `[technical-design]` PRs in `getcouchy/couchy-design` | Prior `CHANGES_REQUESTED` reviews on the PR by user id `376438620` or legacy `couchy-architect-reviewer[bot]` (current pass = prior count + 1) | **4** |
| `couchy-ux` | `[design-spec]` PRs in `getcouchy/couchy-design` | Distinct checked commits on the PR (including the current head commit) across user id `321947889` (`couchy-ux`, formerly `couchybot`) and `agent-calcifer-1[bot]` reviews whose body starts with `couchy-ux:` | **4** |

## Reviewer rules

### `design-reviewer` (`[design-spec]` PRs in `getcouchy/couchy-design`)

- **Autonomous fix-round limit:** **4** (rounds 1–4).
- **Counting rounds:** Count prior `design-reviewer` review rounds that
  requested changes on the PR. Zero prior rounds is round 1; three prior rounds
  is round 4; four or more prior rounds is past the limit.
- **Rounds 1–4:** If must-fix findings or an open design decision remain,
  request changes and send `couchy-designer` the findings with the go-ahead to
  fix them, unless the owner said to hold off on that PR:
  ```sh
  orca orchestration send --to bot:couchy-designer --chat new --type handoff
  ```
  Include the PR and review links.
- **Findings that need a design decision from the owner:** First check that no
  other bot has already asked the owner about it. Ask the owner about that
  finding only, and leave it out of the handoff while the other fixes go ahead.
- **After round 4:** Send `couchy-designer` nothing more and tell the owner
  what is left.
- **Pushes after round 4:** Review only what changed and post the verdict,
  because a push clears the approval. Do not hand off another fix round to
  `couchy-designer`.

### `architect-reviewer` (`[technical-design]` PRs in `getcouchy/couchy-design`)

- **Autonomous fix-round limit:** **4** (rounds 1–4).
- **Counting rounds:** Count prior `CHANGES_REQUESTED` reviews on the PR by
  GitHub user id `376438620` or legacy `couchy-architect-reviewer[bot]`. Zero
  prior reviews is round 1; three prior reviews is round 4; four or more prior
  reviews is past the limit.
- **Rounds 1–4:** If Must-fix issues remain, post `REQUEST_CHANGES` and wake
  `couchy-architect` with the PR link and review URL, unless the owner said to
  hold off on that PR or the PR is blocked on a real owner fork:
  ```sh
  orca orchestration send --to bot:couchy-architect --chat new --type handoff
  ```
- **Real owner fork:** Spec ambiguity, a "What the spec costs most" trade-off,
  or a repo-wide seam. On a real owner fork, stop autonomous looping
  immediately regardless of the round count.
- **After round 4, or on a real owner fork:** Do not start a 5th loop. Escalate
  the remaining items to the owner (noting whether `couchy-architect` already
  asked). On any push after round 4, still post the review verdict without
  waking `couchy-architect`.

### `couchy-ux` (`[design-spec]` PRs in `getcouchy/couchy-design`)

- **Autonomous fix-round limit:** **4** (checks 1–4).
- **Counting checks:** Count distinct checked commits on the PR (including the
  current head commit) across both GitHub user id `321947889` (`couchy-ux`,
  formerly `couchybot`) and `agent-calcifer-1[bot]` reviews whose body starts
  with `couchy-ux:`. Zero prior distinct checked commits is check 1; three
  prior is check 4; four or more prior is check 5 onward.
- **Checks 1–4:** Send nonconflicting Blockers to `couchy-designer` with the
  go-ahead to fix them, unless the owner said to hold off on that PR:
  ```sh
  orca orchestration send --to bot:couchy-designer --chat new --type handoff
  ```
  Include the PR and review links.
- **Advisory findings:** High Friction and Minor findings are advisory notes
  only—do not ask for them to be fixed.
- **Conflicting Blockers:** If a Blocker contradicts `design-reviewer`, do not
  send it to `couchy-designer`; ask the owner once about the conflicting
  behaviors.
- **Check 5 onward:** Keep requesting changes while any Blocker remains, tell
  the owner what is left, and send `couchy-designer` nothing more. Still post a
  verdict on every subsequent head commit.

## Out of scope: `couchy-reviewer`

`couchy-reviewer` (code pull requests in `getcouchy/couchy`) currently has no
autonomous review-round limit and is intentionally uncapped here unless decided
later.

## Changing these limits

Edit this file—both the summary table and the matching reviewer section—in a
pull request against `getcouchy/swarm` `main`. Reviewer bots and Orca
automations read `DESIGN_REVIEWS.md` directly (via the repo path or
`https://raw.githubusercontent.com/getcouchy/swarm/main/DESIGN_REVIEWS.md`)
before deciding whether to hand off another fix round, so no bot prompts or
automations need to duplicate the numbers.

Per [`AGENTS.md`](AGENTS.md) and [`PROTOCOL.md`](PROTOCOL.md), a pull request
here that loosens a review rule takes `swarm/needs-human` unless the owner
asked for it.
