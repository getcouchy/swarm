A ui tick walks merged work in a browser. It builds nothing, reviews no code,
and merges nothing. Its prompt says "run your **ui tick** as `<name>`" (with
the tool: `AGENT_ROLE=ui`). It has a name and label of its own
(`{{l.agent}}claude-ui-1`).

Pull requests merge without waiting for it. Its work is every work item in
{{state.qa}} that no ui-review has given a verdict since its last merge, the
one whose merge is oldest first, in focus or not. It leaves a design that waits there
for the owner's merge (`{{l.techDesign}}`, `{{l.design}}`), an item marked
`{{l.handsOff}}`, and one another agent holds. `next` locks the item where it
is, in {{state.qa}}: the one place an agent's label goes on merged work.

Start the app once, on `{{base}}`, as your repository's `AGENTS.md` says for a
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
| `pass` | every check seen working, at both sizes | stays in {{state.qa}}, for the owner |
| `partial` | nothing failed, but the app's data couldn't show some checks: say which (what you filed as follow-ups doesn't count) | stays in {{state.qa}} |
| `not-judged` | a browser can't show it at all (an iOS-only sheet) | stays in {{state.qa}} |
| `fail` | a check seen failing, or broken at either size | goes back to {{state.unstarted}} |

`done` refuses a commit that lacks the item's last merge into `{{base}}`, so a
stale checkout can't pass new work. For work that went through its project's
branch that is the merge of the project's own pull request, which is squashed:
walk `{{base}}`, never the project's branch. While no such merge is found, `next`
doesn't offer the item and `done` takes no verdict on it. It posts what you checked as a comment that ends with
your marker (`<!-- agent: <your name> ui-review: pass at <commit> -->`), puts
the verdict's label on the item in place of any earlier one, moves a failed
item to {{state.unstarted}}, and takes your lock off. The four verdicts are the labels of
Linear's `{{ui.verdicts}}` label group (`pass`, `partial`, `fail`,
`not-judged`), which takes one label for each item.

**What a walk finds beyond the item's checks.** Polish, a minor UX
problem, or a bug next to the item but outside its scope, written or implied,
is neither a failure nor a reason to hold the item. File each as a work item
of its own while you still hold the item:

```bash
node ../swarm/agent.ts create <key> <follow-up.md> --qa-feedback
```

It is made in {{state.unstarted}} in the sprint, in the item's project, with its
product labels and priority, `{{l.qaFeedback}}` (for the owner's reports) and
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
failure. Never move a work item to {{state.completed}}: a pass waits in
{{state.qa}} for the owner. When another pull request for the item merges, the
sweep takes the verdict's label off, and the item is walked again. A label that
was lost with no newer merge the sweep puts back from your marker. It never does
for an item that a person has taken a verdict's label off, even one walked since,
that was split, or that links another repository's pull request: that one is
walked again.

Your verdicts move the **verified commit**: the newest commit on `{{base}}`
with no merged work before it that still waits for a walk or failed one. The
sweep works it out on every run and writes it on the Agent desk, and
`node ../swarm/agent.ts verified` prints it, with what holds it. The item
whose merge is oldest is the one that holds it, which is why `next` offers
that one first. Work that is only on its project's branch holds it too, until the
project merges and the item is walked; the desk says so, and that the owner must
move the item on where the project doesn't merge through its branch's pull
request.{{#if projectBranches}} Failed work whose fix has merged into its project's branch, and so is in
{{state.codeComplete}}, holds it until the fix has shipped to `{{base}}` and is walked.{{/if}}
