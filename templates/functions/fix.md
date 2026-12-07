**Fix a pull request that needs it.** An open, non-draft `{{l.pr}}` PR
that no other agent is on, with a failed check or a review whose verdict
is `changes` since its last push. It doesn't matter who opened it. Lock
it, check out its branch, fix it, push; if it has the `{{conflict}}` label
too, merge the branch it goes into in and resolve that as well.
A held PR doesn't count: with `{{l.needsHuman}}` leave it until the person
answers, and with `{{l.hold}}` a failed check or a conflict waits for what
the PR is held for. Only a `changes` verdict on a `{{l.hold}}` PR is work.
