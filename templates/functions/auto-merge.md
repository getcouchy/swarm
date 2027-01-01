**Keep auto-merge right.** It is the default for every `{{l.pr}}` PR (see
"Merging"). Where `{{status}}` is a required check, turn auto-merge on for any
non-draft one that has it off. Where it isn't required, turn it on for a PR
whose latest review verdict is `ok` with nothing from the exceptions list holding it,
and turn it off for a PR that is now held (`{{l.needsHuman}}`, `{{l.hold}}`, a
later `changes` verdict, a change since its `ok`).
