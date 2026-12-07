**Resolve a pull request's conflict.** An open, non-draft `{{l.pr}}` PR
that no other agent is on, whose only need is the `{{conflict}}` label
(one that also needs fixing is the fix step's). It doesn't matter who
opened it. Lock it, check out its branch, merge the branch it goes into
(the job's reason names it) into it, resolve the conflict, run its
checks, push. A held PR doesn't count: its conflict waits for what it is
held for.
