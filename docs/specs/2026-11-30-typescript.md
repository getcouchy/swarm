# The tools in TypeScript

2026-11-30. A proposal, waiting for Eric's decisions on its open questions
("Open questions", at the end). It is written against the tree as #59 leaves
it, and none of it starts before #59 and getcouchy/agent-runner#68 merge.

## Intent

The swarm's tools guard every merge in every repository that uses them, and
nothing checks that their pieces fit together until a tick runs them. A
function that returns a candidate without a `ref`, a Linear response read by a
field that was renamed, a config key spelt two ways: each is found by a test
if one happens to cover it, else by a tick that hands out the wrong job.

#59 made the shapes that matter explicit: the function contract, the roles in
the settings, the snapshot, the event lines. They are written as JSDoc
typedefs that nothing checks. Moving the tools to TypeScript makes those
shapes checked on every push, without a build step and without changing how
anything runs them.

## What was found

Measured on #59's head (`3a0a218`).

**The code is small, and needs nothing installed.** About 6,300 lines of
code and 4,000 of tests, all `.mjs`, with no npm dependencies.
`npm test` is `node --test`, and AGENTS.md promises it needs nothing
installed.

| Part | Lines | Where the types pay |
| --- | --- | --- |
| `lib/linear.mjs`, `lib/workitems.mjs` | 920 | Linear's GraphQL responses; the provider interface (`PROVIDER_METHODS`) |
| `lib/github.mjs`, `lib/snapshot.mjs` | 310 | GitHub's REST responses; what a snapshot remembers |
| `lib/functions/`, `lib/engine.mjs` | 670 | the function contract (`SwarmFunction`, `Candidate`, `Ctx`, `DeskLine`), already a typedef |
| `lib/config.mjs`, `lib/render.mjs` | 480 | `swarm.config.json` and its `roles`; the settings a template may name |
| `lib/commands.mjs`, `lib/breakdown.mjs` | 690 | the commands' output, and the event lines agent-runner parses |
| `lib/rules.mjs`, `lib/tick.mjs`, the rest of `lib/` | 1,700 | mostly pure functions over the shapes above |
| `sweep.mjs`, `bots.mjs`, the other five scripts | 1,550 | the scripts' arguments and environment |
| `test/` | 4,000 | the fakes in `agents.test.mjs` (1,600 lines) |

**Node runs TypeScript itself.** Node 22.18 and later strip types from
`.ts` files with no flag and no warning (tried on 22.23), and `node --test`
finds `*.test.ts` by default. Every place the tools run today is new enough:

| Where | Node |
| --- | --- |
| agent-runner's sandbox image (`Dockerfile`) | `node:24-trixie-slim` |
| the chart's CronJobs (`values.yaml`) | `node:24.11.1-alpine3.22` |
| couchy's `needs-human-page.yml` | `setup-node` 24 |
| this repository's `test.yml` | `setup-node` 22, which resolves to the newest 22 |
| Codex's and Grok's sandboxes | not known (open question 1) |

`package.json` still says `"engines": { "node": ">=20" }`, and the chart's
`files/run.mjs` says "Node 20+".

**The scripts are run by path, from places this repository can't change in
step with itself.** AGENTS.md says so, and the code shows how far it reaches:

- `node ../swarm/agent.mjs` and `node ../swarm/bots.mjs` appear about 50
  times in the rendered documents and the templates, and in agent-runner's
  prompts (`steer.go:188`, `control/runner.go:83`). Codex and Grok agents
  type them as written.
- An old clone's `agent.mjs` runs origin/main's copy instead
  (`toolsFromMain()` in `lib/preflight.mjs`): it `git archive`s origin/main
  into `$TMPDIR/swarm-tools-<commit>/` and spawns that copy's `agent.mjs` by
  name. A clone from before the move will spawn `agent.mjs` from after it.
- `bots.mjs git-setup` writes its own path into a clone's git config as the
  credential helper (`!node "<path>/bots.mjs" git-credential`). Clones set up
  before the move keep that line.
- The chart runs `reviewed.mjs` and `sweep.mjs` by name (`values.yaml`), and
  `test/chart.test.mjs` checks the names exist.
- couchy's `needs-human-page.yml` runs `node swarm/page.mjs`.

**Three scripts decide they were run directly by comparing paths.**
`bots.mjs`, `reviewed.mjs` and `sweep.mjs` end with
`if (import.meta.url === pathToFileURL(process.argv[1]).href)`. Run through
another file, that is false, and the script does nothing.

**`agent.mjs` prints its own path back to the agent.** `entry` is
`relative(cwd, import.meta.url)`, and every `then` command it prints starts
with it. Moved into `agent.ts` unchanged, it would tell agents to run
`node ../swarm/agent.ts`.

## Goals

- `tsc --noEmit` passes on `lib/` and the scripts with `strict` on, in CI, on
  every push.
- The function contract, the settings, the snapshot, the provider interface
  and the event lines are TypeScript types that the code is checked against,
  and the JSDoc typedefs that held them are gone.
- Every way the tools are run today still works, unchanged: every path above,
  an old clone handing off to origin/main, and a git config written before the
  move.
- `npm test` still needs nothing installed.

## Non-goals

- A build step, a bundler or emitted JavaScript. Node runs the `.ts` files.
- Runtime validation (zod and the like). The types describe what the code
  expects; checking `swarm.config.json` at run time stays where it is
  (`checkRoles()`, `resolveConfig()`).
- Types for every field of Linear's and GitHub's responses. Only the fields
  the tools read.
- Any change to what a tick, the sweep or `reviewed.mjs` does.
- The chart's `files/run.mjs`. It is a standalone file mounted from a
  ConfigMap, with nothing to share types with; it stays JavaScript.

## The approach

### Type stripping, so only erasable syntax

Node removes the types and runs what is left, so the code may use only
TypeScript that erases to valid JavaScript. That rules out:

- `enum` and `const enum`: use an `as const` object, as the code already does
  (`STAGES`, `PRIORITIES`);
- `namespace` with code in it;
- constructor parameter properties (`constructor(private x: string)`);
- `import x = require(...)` and `export =`.

`erasableSyntaxOnly` makes `tsc` reject each of them, so this is a matter of
style, never a failure at run time. Imports name the file as it is on disk
(`./config.ts`); imports of only types are `import type`
(`verbatimModuleSyntax`), so nothing that exists only as a type is left in the
JavaScript.

### `tsconfig.json`

```jsonc
{
  "compilerOptions": {
    "target": "es2023",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "resolveJsonModule": true,
    "strict": true, // false until step 4 of "Rollout"
    "noUncheckedIndexedAccess": true,
    "types": ["node"],
    "skipLibCheck": true
  },
  "include": ["*.ts", "lib/**/*.ts"]
}
```

Tests are checked under `tsconfig.test.json`, which extends it with
`strict: false` and includes `test/**/*.ts` (open question 3). The fakes in
`agents.test.mjs` stand in for clients with a few of their methods, and strict
types would push them into casts that test nothing.

### Dependencies

`typescript` and `@types/node` become devDependencies, at exact versions,
with a `package-lock.json`. They are the repository's first. Only the type
check needs them: `npm test` and every script run without them, from a clone
or from `git archive`'s copy, neither of which has `node_modules`.
`@types/node` follows the oldest Node the tools support (22), so the types
don't offer what that Node lacks.

`package.json`:

- `"engines": { "node": ">=22.18" }`;
- `"typecheck": "tsc -p tsconfig.json && tsc -p tsconfig.test.json"`;
- `test` stays as it is.

### The scripts stay `.mjs`, as one-line shims

Every script at the top (`agent`, `bots`, `design`, `page`, `render`,
`reviewed`, `sweep`) moves to a `.ts` file of the same name that exports
`main`. Its `.mjs` stays, and does two things:

```js
#!/usr/bin/env node
// Runs agent.ts. Other repositories, the chart and old clones run this file by
// name, so it stays (docs/specs/2026-11-30-typescript.md).
if (!process.features.typescript) {
  console.error(`The swarm's tools need Node 22.18 or later, which runs TypeScript; this is ${process.version}.`);
  process.exit(2);
}
const { main } = await import('./agent.ts');
await main(process.argv.slice(2), { self: new URL(import.meta.url) });
```

- **The check comes first, and the import is dynamic.** A static import is
  loaded before any line runs, so on an old Node the agent would see
  `ERR_UNKNOWN_FILE_EXTENSION` instead of what to do about it.
- **`self` is the shim's own path.** `agent.ts` builds `entry` from it, so the
  `then` commands still say `agent.mjs`, and `bots.ts git-setup` writes the
  shim's path into git config, as it does today.
- **`main` replaces the path comparison.** The `.ts` files never ask whether
  they were run directly. The shim calls `main`, and a test imports the module
  without running it.

`toolsFromMain()`, `SWARM_ENTRY`, the chart, agent-runner, couchy's workflow
and the documents' `node ../swarm/agent.mjs` all keep working, unchanged. The
shims stay indefinitely: an old clone, or a git config, may name them long
after this lands (open question 2).

`bots.mjs` prints its usage from its own leading comment. That comment moves
to `bots.ts`, which reads its own file as now.

### Order of the move

**The rename is mechanical, and lands before any types.** `git mv` each
`lib/**/*.mjs` and `test/*.test.mjs` to `.ts`, rewrite the relative import
specifiers, and rewrite the names of `lib/` files in comments and in
`templates/` and `notes/` (about 50 in the documents). Then `npm run docs`.
Keeping it one commit of renames and import edits lets git follow each file's
history.

**Types go in from the edges inward.** The modules everything else reads come
first, so the code inside is checked against real types, not `any`:

1. `lib/config.ts`: `SwarmConfig`, `Role` and `Labels`, from `DEFAULTS` and
   `swarm.config.json`.
2. `lib/functions/types.ts`: `SwarmFunction`, `Candidate`, `Ctx`,
   `FunctionCommand` and `DeskLine`, from #59's typedefs, word for word where
   they are already right. `assertFunction()` stays: `FUNCTIONS` is typed, but
   the contract test also holds the function's templates and commands to it.
3. `lib/workitems.ts`: `WorkItem` and the `Provider` interface, which
   `PROVIDER_METHODS` and `assertProvider()` describe today.
4. `lib/github.ts`, `lib/linear.ts`: the response fields read, as narrow
   types (`PullRequest`, `Issue`, `LinearIssue`, …). A response is cast once,
   where it is parsed, never further in.
5. `lib/commands.ts`: `Event`, the event line, version 1. It is the format
   agent-runner's `internal/report/events.go` reads, so the type's comment
   names that file and any field change is made in both.
6. The rest of `lib/`, then the scripts.

## Rollout

Each step is one PR, green on its own, with no change in behaviour.

1. **The move.** `tsconfig.json` with `strict: false`, the devDependencies
   and lockfile, the `typecheck` script, a `typecheck` step in `test.yml`
   (after `npm ci`), `engines`, the renames, the shims and `main`. The
   documents are rendered again. The tests pass unchanged apart from their
   import paths.
2. **The shared types.** Steps 1 to 3 of "Order of the move". A second
   config, `tsconfig.strict.json`, checks the files typed so far with `strict`
   on. The rest stays lax until step 4, and `typecheck` runs both configs.
3. **The API types.** Steps 4 and 5.
4. **Strict everywhere.** The rest of `lib/` and the scripts; `strict` on for
   the whole of `tsconfig.json`; the JSDoc typedefs that are now types are
   deleted. The test config's types tidied as far as they pay.

AGENTS.md, README.md and the rendered documents say, in step 1, that the
tools are TypeScript run by Node, that the scripts are run through their
`.mjs`, and that `npm run typecheck` needs `npm ci` first.

## Testing

- `npm test` at every step, with the same count of tests passing as before
  the step, apart from those it adds.
- `npm run typecheck` in CI from step 1, with each step's strictness.
- New tests for the shims, in `test/entry.test.ts`:
  - every `*.mjs` at the top is a shim of the same form, and its `.ts`
    exports `main`;
  - `node agent.mjs roles` runs through the shim and prints the roles;
  - the `then` commands of `agent.mjs next --look` start with `agent.mjs`;
  - `bots.mjs git-setup` writes `bots.mjs` into git config (the test at
    `bots.test.mjs:130` already asserts this, and must keep passing);
  - a copy made by `toolsFromMain()` is run through its `agent.mjs`.
- The tests that spawn `agent.mjs`, `design.mjs` and `bots.mjs` by name keep
  doing so: they are the check that the shims work.
- By hand, once, before step 1 merges: one general tick in agent-runner's
  sandbox, and one each in Codex's and Grok's, against this branch with
  `AGENT_NO_SYNC=1`.

## Risks

- **A sandbox on Node older than 22.18.** Every command fails, with the
  shim's message rather than a stack trace. This is why open question 1 must
  be answered before step 1 merges, not after.
- **An old clone hands off to the new tools.** Its `agent.mjs` spawns
  origin/main's `agent.mjs`, the shim, which runs on the Node it was started
  with. Nothing in the old clone changes; this works if the Node is new enough.
- **Merge conflicts with work in flight.** Step 1 renames every file in `lib/`
  and `test/`. It lands when no other swarm PR is open, or with each open one
  rebased right after; agents' PRs against this repository are few.
- **Type stripping may not be marked stable in every Node this supports.**
  Read the stability note in Node's docs for 22.18 and 24 when step 1 lands.
  What it covers is erasable syntax only, which is all this uses, and
  `erasableSyntaxOnly` holds the code to it.

## Alternatives considered

- **JSDoc and `checkJs`, without renaming.** `tsc` checks the `.mjs` files as
  they are, with no shims and no Node minimum. It catches the same mistakes,
  but every type is written in comments, and the function contract, the
  config and the API types are many lines of `@typedef` that read worse than
  the interfaces would. A fair fallback if open question 1 turns up a sandbox
  that can't move to Node 22.18.
- **Compiling to JavaScript and committing the output.** No Node minimum,
  but two copies of every file, a build that must run before every commit,
  and a check that they agree. Type stripping makes it unnecessary.
- **`.mts` instead of `.ts`.** `package.json` already has `"type":
  "module"`, so `.ts` is ESM and the extension adds nothing.

## Open questions

1. **Which Node do Codex's and Grok's sandboxes run?** It must be 22.18 or
   later (`node -e "console.log(process.features.typescript)"` prints
   `strip`). If one can't be, this waits, or becomes the `checkJs` alternative.
2. **Do the shims stay for good?** Proposed: yes. They cost seven files of a
   few lines, and the paths they keep are in other repositories, old clones and
   git configs this repository can't reach.
3. **How strict are the tests?** Proposed: checked, but not strict. The code
   they test is what the types are for.
4. **Does this need `swarm/needs-human` on its PRs?** Proposed: no. It loosens
   no rule (AGENTS.md); each step changes no behaviour, and the tests say so.
