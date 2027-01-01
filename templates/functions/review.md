**Review a pull request.** An open, non-draft `{{l.pr}}` or
`{{l.reviewOnly}}` PR that nobody is working on right now and that nobody has reviewed, that has been pushed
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
review is one you opened or pushed to in this same session. {{#if merge.byTicks}}If your verdict
is `ok`, turn on auto-merge in the same tick, unless the PR is
`{{l.reviewOnly}}`: its author merges it.{{/if}}{{#unless merge.byTicks}}Leave its
auto-merge alone: the sweep keeps it right ("Merging"), and a
`{{l.reviewOnly}}` PR's author merges it.{{/unless}} Take a PR that is in focus
(see "Focus") before one that isn't.
