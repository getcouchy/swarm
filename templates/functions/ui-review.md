A ui tick checks in a browser the pull requests that change what people see;
it builds nothing. Its prompt says "run your **ui tick** as `<name>`" (with the
tool: `AGENT_ROLE=ui`). It has a name and label of its own
(`{{l.agent}}claude-ui-1`) and takes one job at a time: a non-draft PR labelled
`{{l.ui}}`, or whose work item is labelled {{ui.labels}}, with no ui-review
verdict since its last push; those in focus first, then the oldest. Never one
you opened or pushed to in this session.

Check out its branch and start the web app as your repository's `AGENTS.md`
says for its web smoke. Walk each of the work item's acceptance checks
(`agent.mjs show <key>`) in a browser with Playwright, at 1440 × 900 and at
390 × 844, and save a screenshot of each. Attach them to the work item
(`agent.mjs attach <key> <file.png>…`), so the owner sees what you saw. Then
give your verdict:

```bash
node ../swarm/agent.mjs done <PR> --as=ui-review --verdict=ok --body=<what you checked.md>
```

Give `changes` for anything that doesn't do what the work item says, or that
breaks at either size, and say what and where: a ui-review's `changes` is the
PR's fix job, like a review's. Give `ok` when every check holds at both sizes.
On a PR labelled `{{l.ui}}`, `{{status}}` waits for this verdict and the
review's, so it merges once both are `ok`. A ui tick reviews no code, and fixes
and merges nothing.
