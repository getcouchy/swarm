**Write the acceptance checklist of a finished project.** The sweep files a work item for it, labelled
`{{l.validation}}` ("Validating a project"), and it is a job of its own: change
no code, and walk nothing.

1. **Read what there is.** `agent.ts checklist <key>` gives the project, every
   item it shipped, and the checklist already on it, if any, with the notes
   {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} left (`failed`). Read each shipped item with its comments
   (`agent.ts show <key>`): its acceptance checks{{#if role.ui}}, and what the ui-review saw or
   couldn't show{{/if}}. Read the feature's spec in {{design}}, when the items
   name one.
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
3. **Otherwise write the checklist**, in the shape below, and finish:

```bash
node ../swarm/agent.ts done <key> --as=validation --body=<checklist.md> --seen=<the `seen` that checklist printed>
```

It puts the list on the project, moves the project to {{validation}}, and the work item
to {{state.completed}}. It refuses while the project has work that hasn't shipped, when a
shipped item isn't named, and when the list has changed since you read it.

**The checklist is one pass, not every item's checks again.** Each item was
reviewed{{#if role.ui}} and walked{{/if}} on its own. What nobody has looked at is the project as a
whole, and that is what the list is for:

- **A check is something a person does in the app and what they then see**, in
  the words on the screen. No code, route, table, flag or test, and nothing that
  needs a terminal. One line each: anything under a check is {{#if owner}}{{owner}}'s{{/if}}{{#unless owner}}the owner's{{/unless}} note.
- **Follow what a person came to do**, across items: "make a collection, give it
  to a team, and see it from a member's account" is one check, not three.
- **Put them in the order one walk takes**, each starting where the last ended,
  with the accounts, devices and data it needs once, at the top.
- **5 to 12 checks**, about 20 minutes. Past that, merge checks, and leave out
  wording, spacing and rare states that an item's own review saw.
- **Say what no agent could see**{{#if role.ui}} (a ui-review's `partial` or `not-judged`){{/if}}: end that
  check with "Not seen by an agent yet". Those matter most.
- **Name the items each check covers**, in brackets at its end. An item with
  nothing to see goes under "Left out", with why. So every item is in the list
  once, and {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} can tell nothing was dropped.
- **Done isn't proof that it was built.** For an item with no merged pull request,
  look for the thing itself in the code. If it isn't there, keep its check and end it with
  "Not found in the code", so {{#if owner}}{{owner}}{{/if}}{{#unless owner}}the owner{{/unless}} can send it back or let it go.
- **On a list that is there already, keep every tick and its order.** Take the
  tick off only where something that shipped since changes that check. Where a fix shipped
  for a note, replace the note: end the check with "Fixed in <key>, check it again".

```markdown
<One or two sentences: what people can do now that they couldn't before.>

**Before you start:** <the build or address, the accounts, the device, the data>. About <n> minutes.

## Checks

- [ ] <Do this, there>. <You see that>. (ABC-12, ABC-15)
- [ ] <The next thing, from where that ended>. <You see that>. Not seen by an agent yet. (ABC-14)

## Left out

- ABC-11: <why there is nothing to see, or which check shows it working>.
```

Where nothing a project shipped can be seen by a person (tooling, CI), write a
line that starts "Nothing to check:" with why, in place of the checks.
