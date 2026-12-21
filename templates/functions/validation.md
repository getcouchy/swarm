**Write the acceptance checklist of a finished project.** The sweep files a work item for it, labelled
`{{l.validation}}` ("Validating a project"), and it is a job of its own: change
no code, and walk nothing.

1. **Read what there is.** `agent.ts checklist <key>` gives the project, every
   item it shipped, and the checklist already on it, if any, with the notes
   {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} left (`failed`). Read each shipped item with its comments
   (`agent.ts show <key>`): its acceptance checks{{#if role.ui}}, and what the ui-review saw or
   couldn't show{{/if}}. Read the feature's spec in {{design}}: the project's
   "Technical design" item or its other items name it.
2. **A note under a check is a failure to fix first.** File each as a work item,
   unless its fix has shipped already (an item in `shipped` that the checklist
   doesn't name):
   `agent.ts create <key> <fix.md> --labels=<area, platform…>`, written as
   "Writing a work item" says, with the check in its own words, the note, and
   the item that shipped it. It goes in the project, in {{state.unstarted}} in the sprint: the note
   is the approval. Then end with
   `agent.ts submit <key> "<what failed, and what you filed>" --filed=<their keys>`.
   The project stays in {{validation.active}}, and the sweep asks for the checklist
   again once they ship.
3. **Otherwise write the checklist.** Take the checks from the spec's
   "{{validation.checklist}}" section, on {{design.name}}'s `{{base}}` as it is now.
   {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} approved them there before anything was built. Where the
   project has no spec, or its spec has no such section, write the checks
   yourself from the work items. Then finish:

```bash
node ../swarm/agent.ts done <key> --as=validation --body=<checklist.md> --spec=<the spec.md, where it has the section> --seen=<the `seen` that checklist printed>
```

It puts the list on the project, moves the project to {{validation}}, and the work item
to {{state.completed}}. It refuses while the project has work that hasn't shipped, when a
shipped item isn't named, when a check of the spec is missing or reworded, and
when the list has changed since you read it.

**The spec's checks are copied, not improved.** Each keeps its words and its
place, and you add none. What you add:

- **"Before you start"**, at the top: the build or address, the accounts, the
  devices and the data one walk needs.
- **The items each check covers**, in brackets at its end.
- **What {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} should know before trusting it**, after the check's own words:
  - "Not seen by an agent yet"{{#if role.ui}}, where no ui-review could show it (a `partial` or
    `not-judged`){{/if}}. Those matter most.
  - "The build differs: <what it does instead, and the item that decided so>",
    where what shipped isn't what the spec says. The spec's words stay, and
    {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} ticks the check to accept the build as it is, or writes a note to have it changed.
  - "Not found in the code", where nothing in the project built it. Done isn't
    proof that it was: for an item with no merged pull request, look for the
    thing itself.

An item that no check covers goes under "Left out" with why: there is nothing
to see, or it adds something the spec's list doesn't mention, and then say what
a person would see. So every item is in the list once, and {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} can tell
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
spec's do. Each item was reviewed{{#if role.ui}} and walked{{/if}} on its own, so the list is for what
nobody has looked at, the project as a whole:

- **A check is something a person does in the app and what they then see**, in
  the words on the screen. No code, route, table, flag or test, and nothing that
  needs a terminal. One line each: anything under a check is {{#if owner}}{{owner}}'s{{/if}}{{#unless owner}}the owner's{{/unless}} note.
- **Follow what a person came to do**, across items: "make a collection, give it
  to a team, and see it from a member's account" is one check, not three.
- **Put them in the order one walk takes**, each starting where the last ended.
- **5 to 12 checks**, about 20 minutes. Past that, merge checks, and leave out
  wording, spacing and rare states that an item's own review saw.

Where nothing a project shipped can be seen by a person (tooling, CI), write a
line that starts "Nothing to check:" with why, in place of the checks.
