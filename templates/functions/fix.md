**Fix a pull request that needs it.** An open, non-draft `{{l.pr}}` PR
that no other agent is on, with a failed check, the `{{conflict}}`
label, `{{l.asked}}`, or a review whose verdict is `changes` since its last push. It
doesn't matter who opened it. Lock it, check out its branch, fix it, push.
A held PR doesn't count: with `{{l.needsHuman}}` leave it until the person
answers, and with `{{l.hold}}` a failed check or a conflict waits for what
the PR is held for. Only a `changes` verdict on a `{{l.hold}}` PR is work.

**When the owner commented** (`{{l.asked}}`; the job's reasons say "the
owner's comments wait for an answer"), answer before anything else. Read
the PR's reviews, comments on lines and comments in the conversation, and
take each comment of the owner's that no agent has replied to after it.
Reply to a comment on a line in its own thread, and to a review or a
conversation comment with one comment that quotes what you answer. A
question gets its answer, with the file or the count that shows it. A
change the owner asks for is pushed to the PR, and the reply names the
commit. Don't resolve the owner's threads. Read the PR once more for
comments that came in while you worked, then run
`agent.mjs answered <PR>`, which takes `{{l.asked}}` off and lets the
merge go on once the rest of the PR is ready. A push means the PR needs
reviewing again, as any push does.
