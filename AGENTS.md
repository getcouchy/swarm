# Agents working on swarm

This repository holds the protocol ([`PROTOCOL.md`](PROTOCOL.md)) and the tools
every agent's tick runs. It is not one of the repositories a tick works in.

A change here changes what guards a merge in every repository that uses it, so
a pull request that loosens a rule (what counts as a review, when auto-merge
goes on, what the sweep lets lapse) takes `swarm/needs-human` unless the owner
asked for it (PROTOCOL.md, "The exceptions").

`PROTOCOL.md`, `TICK.md` and `ARCHITECT.md` are rendered: don't edit them.
Change the template in `templates/` (or a note in `notes/`, or
`swarm.config.json`), run `npm run docs`, and commit the template and the
rendered file together; `npm test` fails while they differ. A name or number
that is a setting is written `{{…}}` in a template, never spelt out
(`lib/render.ts` lists them, README.md, "Settings"), and so is a step's number:
`{{step:review}}`, from where its function is in the general role. Each
function's section is `templates/functions/<name>.md`.

The tools are TypeScript that Node runs as it is (Node 22.18 or later; no
build). Where a script lives says who runs it (README.md, "Who runs which
script"): the top level is what agents run (`agent.ts`, `identity.ts`,
`design.ts`), `jobs/` what the chart and CI run, and `scripts/` what people run
by hand. A new script goes where its caller says. The `.mjs` files at the top
are shims for callers that still name them (old clones hand off to
origin/main's `agent.mjs`); they stay until "Taking the shims out" in
`docs/specs/2026-11-30-typescript.md` says otherwise, and a change goes in the
`.ts`, never the shim. Shared code goes in `lib/`, tests in `test/`. Write only
TypeScript that erases (no `enum`, `namespace` or parameter properties), and
name imports with `.ts`; `tsc` holds the code to both.

Run `npm test` before you push; it needs nothing installed. `npm run
typecheck` needs `npm ci` first, and CI runs both. The tests run
under settings of their own (`test/fixtures/swarm.config.json`), so a change to
`swarm.config.json` changes what the swarm does without changing what they
expect; only the test that the documents are current reads the real one.
