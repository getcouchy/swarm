# The tools in TypeScript

2026-11-30. Approved by Eric, with his decisions on the open questions
("Decisions", at the end). Nothing it waited on is open any more: #59, #60,
#61, #63 and getcouchy/agent-runner#68 have merged. Work item: COU-1161.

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

Measured on main at `d72ffc3`.

**The code is small, and needs nothing installed.** About 6,700 lines of
code and 4,250 of tests, all `.mjs`, with no npm dependencies.
`npm test` is `node --test`, and AGENTS.md promises it needs nothing
installed.

| Part | Where the types pay |
| --- | --- |
| `lib/linear.mjs`, `lib/workitems.mjs` | Linear's GraphQL responses; the provider interface (`PROVIDER_METHODS`) |
| `lib/github.mjs`, `lib/snapshot.mjs` | GitHub's REST responses; what a snapshot remembers |
| `lib/functions/`, `lib/engine.mjs` | the function contract (`SwarmFunction`, `Candidate`, `Ctx`, `DeskLine`), already a typedef |
| `lib/config.mjs`, `lib/render.mjs` | `swarm.config.json` and its `roles`; the settings a template may name |
| `lib/commands.mjs`, `lib/breakdown.mjs` | the commands' output, and the event lines agent-runner parses |
| `lib/rules.mjs`, `lib/tick.mjs`, the rest of `lib/` | mostly pure functions over the shapes above |
| the seven scripts at the top | their arguments and environment |
| `test/` | the fakes in `agents.test.mjs` |

**The typedefs and the code already disagree in places.** A Linear item
carries `labelIds` (`linear.mjs`, `shape()`), which `removeLabel` reads, but
`WorkItem` doesn't list it. `Candidate.read` and `offer()`'s result are
`object`, so nothing ties what `candidates()` reads to what `offer()`
expects, or a job's fields to the `then` commands built from them. These are
what the move is for.

**Node runs TypeScript itself.** Node 22.18 and later strip types from
`.ts` files with no flag and no warning (tried on 22.23), and `node --test`
finds `*.test.ts` by default. Every place the tools run is new enough:

| Where | Node |
| --- | --- |
| agent-runner's sandbox image (`Dockerfile`) | `node:24-trixie-slim` |
| the chart's CronJobs (`values.yaml`) | `node:24.11.1-alpine3.22` |
| couchy's `needs-human-page.yml` | `setup-node` 24 |
| this repository's `test.yml` | `setup-node` 22, which resolves to the newest 22 |
| Codex's and Grok's sandboxes | 22.18 or later (Eric) |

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
  Nothing updates the clone itself, so it stays old for as long as it is used.
- `bots.mjs git-setup` writes its own path into a clone's git config as the
  credential helper (`!node "<path>/bots.mjs" git-credential`). Clones set up
  before the move keep that line.
- The chart runs `reviewed.mjs` and `sweep.mjs` by name (`values.yaml`), and
  `test/chart.test.mjs` checks the names exist. A deployment's own values can
  name them too.
- couchy's `needs-human-page.yml` runs `node swarm/page.mjs`.

**Three scripts decide they were run directly by comparing paths.**
`bots.mjs`, `reviewed.mjs` and `sweep.mjs` end with
`if (import.meta.url === pathToFileURL(process.argv[1]).href)`. Run through
another file, that is false, and the script does nothing.

**`agent.mjs` prints its own path back to the agent.** `entry` is
`relative(cwd, import.meta.url)`, and every `then`, `pass` and `done` command
it prints starts with it.

## Goals

- `tsc --noEmit` passes on `lib/` and the scripts with `strict` on, in CI, on
  every push.
- The function contract, the settings, the snapshot, the provider interface,
  the jobs and the event lines are TypeScript types that the code is checked
  against, and the JSDoc typedefs that held them are gone.
- Every way the tools are run today keeps working through the move: every path
  above, an old clone handing off to origin/main, and a git config written
  before it.
- A role is a `Role`, resolved once, and nothing looks a role up by name
  after that.
- The code host and the tracker are each an interface with one adapter
  (GitHub, Linear), chosen by a setting, and held to a contract test.
- Afterwards the `.mjs` names are gone, and everything runs the `.ts` files.
- `npm test` still needs nothing installed.

## Non-goals

- A build step, a bundler or emitted JavaScript. Node runs the `.ts` files.
- Runtime validation (zod and the like). The types describe what the code
  expects; checking `swarm.config.json` at run time stays where it is
  (`checkRoles()`, `resolveConfig()`).
- Types for every field of Linear's and GitHub's responses. Only the fields
  the tools read.
- Any change to what a tick, the sweep or `reviewed.mjs` does, with one
  exception: `focus` on a job becomes a ref (decision 6). That changes what a
  job prints, not which job a tick takes.
- A second kind of role, code host or tracker. The interfaces make room for
  one; building one is its own work.
- The chart's `files/run.mjs`. It is a standalone file mounted from a
  ConfigMap, with nothing to share types with; it stays JavaScript.

## The approach

### Type stripping, so only erasable syntax

Node removes the types and runs what is left, so the code may use only
TypeScript that erases to valid JavaScript. That rules out:

- `enum` and `const enum`: use an `as const` object or array, as the code
  already does (`STAGES`, `PRIORITIES`);
- `namespace` with code in it;
- constructor parameter properties (`constructor(private x: string)`);
- `import x = require(...)` and `export =`.

`erasableSyntaxOnly` makes `tsc` reject each of them, so this is a matter of
style, never a failure at run time. Imports name the file as it is on disk
(`./config.ts`); imports of only types are `import type`
(`verbatimModuleSyntax`), so nothing that exists only as a type is left in the
JavaScript. Overloads, generics, `satisfies`, `as const`, type guards and
assertion functions all erase, and the sketches below use them.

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
`strict: false` and includes `test/**/*.ts`. The fakes in `agents.test.mjs`
stand in for clients with a few of their methods, and strict types would push
them into casts that test nothing.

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

### The scripts move to `.ts`, through shims that come out

Every script at the top (`agent`, `bots`, `design`, `page`, `render`,
`reviewed`, `sweep`) moves to a `.ts` file of the same name that exports
`main`, and calls it only when it is run directly. Until every caller has
moved, its `.mjs` stays as a shim:

```js
#!/usr/bin/env node
// agent.mjs: runs agent.ts, for the callers that still name this file. It goes
// in step 8 of docs/specs/2026-11-30-typescript.md.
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
- **`self` is the path the caller used.** While the shims stay, `agent.ts`
  builds `entry` from it, so the `then` commands name the file the agent ran,
  and `bots.ts git-setup` writes the name that ran it into git config. Once
  callers run `agent.ts`, the same code names `agent.ts`.
- **Only the shim can check the Node version.** An old Node fails to load a
  `.ts` (`ERR_UNKNOWN_FILE_EXTENSION`) before any line of it runs. Once the
  shims are gone, `node agent.ts` on an old Node prints Node's own error.
  `engines` and the tombstones' message are all that say why.
- **`import.meta.main` replaces the path comparison.** Each `.ts` ends with
  `if (import.meta.main) await main(process.argv.slice(2), { self: new
  URL(import.meta.url) })`. On Node 22.23 it is `true` when the file is run
  directly, through a symlink too (where today's comparison is false), and
  `false` when the shim or a test imports it. That was tried here; 22.18 has
  to be confirmed before step 1 merges.

`bots.mjs` prints its usage from its own leading comment. That comment moves
to `bots.ts`, which reads its own file as now.

### Taking the shims out

The shims stay through steps 1 to 6 and come out in steps 7 and 8 of
"Rollout". What has to be true first:

1. **Every caller names the `.ts`.** These all move in step 7:
   - this repository's templates, notes and README;
   - `toolsFromMain()`, which spawns the copy's `agent.ts`;
   - `bots.ts git-setup`;
   - the chart's `values.yaml`, `run: [reviewed.ts]` and `run: [sweep.ts]`;
   - agent-runner's prompts;
   - couchy's `needs-human-page.yml`;
   - couchy's and couchy-agent's `AGENTS.md` and `CLAUDE.md`, where they name
     the scripts.

   The chart change reaches the cluster only when its release is upgraded, so
   that upgrade is part of step 7.
2. **Old clones mend themselves.** An old clone can't be changed, and it
   spawns the copy's `agent.mjs` by name. So in step 7, origin/main's code,
   run as a handed-off copy (`AGENT_TOOLS_FROM_MAIN=1`), fast-forwards the
   clone it was handed off from. It finds that clone from `SWARM_ENTRY` and
   moves it under `sync()`'s rules: only a clean `main` or detached head, and
   only forward. Its next command then runs its own, current `agent.ts`. A
   clone that is dirty or on a branch is left alone, and the stderr line says
   so.
3. **Old git configs mend themselves.** In step 7, `bots.mjs git-credential`
   rewrites the helper in the clone's git config to `bots.ts`, then answers
   as usual.
4. **What runs each shim is checked, not waited out.** From step 7, each
   shim prints one stderr line naming the `.ts` to run instead. Silence alone
   proves nothing, though: only `agent.mjs` writes event lines, and a clone
   outside the runner has no `TICK_EVENTS_FILE`. So each shim names what tells
   us its callers are gone:

   | Shim | Its callers | What shows they've moved |
   | --- | --- | --- |
   | `agent.mjs` | agents, by path; old clones' handoff | A command through it carries `"via": "agent.mjs"` on its event line. Step 7's agent-runner PR reads `via` into `report.Event` and counts it (`tick_shim_commands_total`). Step 8's PR cites the query that shows it flat for 14 days. `agent.mjs` is the only script that writes event lines, so it is the only row with a counter. |
   | `bots.mjs` | agents' `env`, `export` and `git-setup`, as TICK.md step 5 says; git configs' credential helpers | Its callers are a closed list, checked rather than counted. TICK.md and agent-runner name `bots.ts` (`git grep` in swarm, agent-runner, couchy and couchy-agent finds no `bots.mjs`). The runner's sandboxes run `git-setup` afresh on every run, so their git configs name whatever TICK.md says. A long-lived clone's config rewrites itself when it is next used (item 3); one never used again meets the tombstone, which says to run `bots.ts git-setup`. |
   | `reviewed.mjs`, `sweep.mjs` | the chart's CronJobs | `helm get values` on the deployed release names `.ts`. |
   | `page.mjs` | couchy's `needs-human-page.yml` | That workflow on couchy's main names `page.ts`. |
   | `design.mjs`, `render.mjs` | agents and people, by hand | No caller outside this repository, and none in it, by `git grep`. |

   Step 8's PR lists each row's evidence.

Step 8 replaces each shim with a tombstone: a file that runs nothing, prints
which `.ts` to run and that it needs Node 22.18 or later (for `agent.mjs`,
also to update the clone: `git -C ../swarm pull`), and exits 2. A clone
nobody used during the 14 days then fails with an instruction, not a stack
trace. The tombstones are deleted 30 days later.

### Order of the move

**The rename is mechanical, and lands before any types.** `git mv` each
`lib/**/*.mjs` and `test/*.test.mjs` to `.ts`, rewrite the relative import
specifiers, and rewrite the names of `lib/` files in comments and in
`templates/` and `notes/` (about 50 in the documents). Then `npm run docs`.
Keeping it one commit of renames and import edits lets git follow each file's
history.

**Types go in from the edges inward.** The modules everything else reads come
first, so the code inside is checked against real types, not `any`. The
sketches below are the starting point for each.

## Type sketches

These are proposals, to settle before step 2. Each says where it would live.
A field is listed only if the code reads it. Each sketch says whether it comes
from an existing typedef or from the code.

The sketches here and in "Roles and adapters behind interfaces" compile
together under the `tsconfig.json` above, with TypeScript 5.9.3. Only the
parts marked `…` were stubbed. Beside them, a file of `@ts-expect-error`
checks holds what the types are for. Each of these fails to compile:

- a `ReadView` that writes;
- a fix function whose candidate offers a review job;
- an offer, with its return type written, that has a misspelt field;
- reading an optional input as always there.

The same check showed that, without the written return type, the misspelt
field compiles ("Functions").

**What compiling does and doesn't show.** A sketch that only declares a
function proves its signature and nothing about what it does. So the tick
loop's `begin`, `advance`, `take` and `run` are written out, in the order
their writes and reads happen. Only the pieces they call that exist today
(`heartbeat`, `releaseMine`, `mayContinue`, `claim`…) and `complete` and
`end` are declared. What the loop does is step 5's test to show, not the
compiler's.

### Names and references: `lib/refs.ts`

The code tells a work item from a pull request by the shape of its ref
(`isKey`), in dozens of places. Giving the two their own types makes each
call say which it takes.

Both names are plain strings. Step 4 tried template types (`${string}/${string}`,
`${string}-${number}`), and every name the tools read from text, settings or a URL
became a cast; the type names still say which a parameter takes.

```ts
/** owner/name. */
export type RepoName = string;

/** A work item's key: ABC-12, or a moved item's old key. isKey's regex is the check. */
export type Key = string;

/** A pull request's number in its repository. */
export type PullNumber = number;

/** What a command line, a candidate or a lock names: a work item or a pull request. */
export type Ref = Key | PullNumber;

const KEY = /^([A-Z][A-Z0-9]*)-(\d+)$/;
export const isKey = (ref: unknown): ref is Key => typeof ref === 'string' && KEY.test(ref);
```

### The settings: `lib/config.ts`

From `DEFAULTS`, `LABEL_NAMES` and `check()`. There are three types: what a
file may say, the defaults, and what `resolveConfig()` returns. The code reads
only the last.

```ts
import type { RepoName } from './refs.ts';

export const LABEL_NAMES = {
  needsHuman: 'needs-human', hold: 'hold', focus: 'focus', qa: 'qa', blocked: 'blocked',
  taskBreakdown: 'task-breakdown', design: 'design', techDesign: 'tech-design', desk: 'desk',
  agent: 'agent/', needs: 'needs/', pr: 'pr', handsOff: 'hands-off', reviewOnly: 'review-only', ui: 'ui',
} as const;
export type LabelKey = keyof typeof LABEL_NAMES;

export type Scope = 'all' | 'focus';
export interface TickTimes { minutes: number; ceiling: number }

/** A role as swarm.config.json writes it. */
export interface RoleSettings {
  functions: string[];
  scope?: Scope;
  heartbeat?: boolean;
  tick?: Partial<TickTimes>;
  aliases?: string[];
}

/** A role's settings once checkRole() has filled in their defaults. Still names: resolveRoles() makes the Role (lib/roles/). */
export interface RoleConfig {
  functions: string[];
  scope: Scope;
  heartbeat: boolean;
  aliases: string[];
  tick?: Partial<TickTimes>;
}

export interface SweepLimits {
  claimMinutes: number; readyHours: number; reviewHours: number;
  fixHours: number; holdHours: number; heartbeatHours: number;
}

/** Every setting, as the defaults and a checked file both have it. */
export interface Settings {
  name: string;
  owner: string | null;
  toolsRepo: RepoName | null;
  repos: RepoName[];
  designRepo: RepoName | null;
  baseBranch: string;
  labels: {
    namespace: `${string}/`;
    names: Partial<Record<LabelKey, string>>;
    conflict: string;
    aliases: Record<string, LabelKey>;
  };
  review: { status: string };
  merge: { method: 'squash' | 'merge' | 'rebase'; keptBy: 'ticks' | 'tools' };
  qa: { labels: string[]; skipLabels: string[] };
  uiReview: { labels: string[] };
  tick: TickTimes;
  sweep: SweepLimits;
  bots: { prefix: `${string}-` | null; org: string | null; env: string };
  tracker: string;
  linear: {
    teams: Record<RepoName, string>;
    states: { qa: string; needsHuman: string };
    groups: { agent: string | null; protocol: string | null; repo: string };
    workspace: string | null;
  };
  moved: string | null;
  notes: string | null;
  roles: Record<string, RoleConfig>;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

/** What swarm.config.json may hold: any setting left out, and roles in their short form. */
export type SettingsFile = DeepPartial<Omit<Settings, 'roles'>> & { roles?: Record<string, RoleSettings> };

/** The defaults: every setting, with the roles in their short form. */
export const DEFAULTS: Omit<Settings, 'roles'> & { roles: Record<string, RoleSettings> } = { /* as now */ };

/** What resolveConfig() returns, and `config` is: the settings, checked, with what is derived from them. */
export interface SwarmConfig extends Settings {
  /** Every label's full name, by LABEL_NAMES' keys. */
  label: Record<LabelKey, string>;
  linear: Settings['linear'] & { groups: { agent: string; protocol: string; repo: string } };
  /** The file the settings came from, and the directory relative paths (`moved`, `notes`) are read from. */
  file: string | null;
  dir: string;
}

export declare function resolveConfig(given?: SettingsFile, opts?: { file?: string | null }): SwarmConfig;
```

`resolveConfig` takes `SettingsFile`, but a parsed file is `unknown` until
`check()` has read it. So `loadConfig` passes `JSON.parse`'s result as
`unknown`, and `check()` is the one place that narrows it.

### Work items and the provider: `lib/trackers/types.ts`

From the existing typedefs in `workitems.mjs`, nearly word for word. This is
the interface a tracker's adapter implements; Linear is the one adapter
(`lib/trackers/linear/`). The one addition is `labelIds`: Linear's `shape()`
gives it and its `removeLabel` reads it. It goes on Linear's own subtype, not
on `WorkItem`, so no other provider has to invent it.

```ts
import type { Key, RepoName } from '../refs.ts';

export const STAGES = ['backlog', 'unstarted', 'started', 'needs-human', 'qa', 'completed', 'cancelled'] as const;
export type Stage = (typeof STAGES)[number];
export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** A work item, shaped like the GitHub issue the rules read. */
export interface WorkItem {
  number: Key;                 // the key again: how a ref tells a work item from a PR number
  key: Key;
  id: string;
  title: string;
  body: string;
  labels: { name: string; retired?: true }[];
  stage: Stage;
  state: 'open' | 'closed';
  priority: Priority;
  repo: RepoName;
  aliases: (Key | string)[];   // moved.json: an old key, or owner/name#number
  parent: string | null;       // ids, as the tracker has them
  project: string | null;
  cycle: string | null;
  sprint: boolean;
  created_at: string;
  updated_at: string;
  html_url: string;
}

export interface Comment { id: string; body: string; created_at: string; updated_at: string }
export interface Related { key: Key; open: boolean }
export interface NewItem {
  title: string; body: string; labels?: string[]; parent?: string | null;
  priority?: Priority | null; project?: string | null; cycle?: string | null;
}

/** One tracker's API. linear.ts is the only one today; providerContract holds any other to this. */
export interface WorkItemProvider {
  readonly name: string;
  readonly repo: RepoName;
  readonly dryRun: boolean;
  owns(key: string): key is Key;
  all(): Promise<WorkItem[]>;
  get(key: Key): Promise<WorkItem | null>;     // never cached: claims are decided on it
  seen(key: Key): WorkItem | null;
  addLabel(key: Key, name: string): Promise<void>;   // throws LabelGroupTaken
  removeLabel(key: Key, name: string): Promise<void>;
  setStage(key: Key, stage: Stage): Promise<Stage>;
  comments(key: Key): Promise<Comment[]>;
  comment(key: Key, md: string): Promise<Comment | null>;
  ownsComment(id: string): boolean;
  editComment(id: string, md: string): Promise<void>;
  labelEvents(key: Key): Promise<{ event: 'labeled' | 'unlabeled'; label: { name: string }; created_at: string }[]>;
  relations(key: Key): Promise<{ blockedBy: Related[]; blocking: Related[] }>;
  relate(key: Key, kind: 'blocked_by' | 'blocking' | 'relates_to', keys: Key[]): Promise<void>;
  addLink(key: Key, url: string, title: string): Promise<boolean>;
  links(key: Key): Promise<{ url: string; title: string }[]>;
  create(item: NewItem): Promise<WorkItem | null>;   // always in Backlog
  update(key: Key, change: { title?: string; body?: string }): Promise<void>;
  attachments(key: Key): Promise<{ id: string; name: string; type: string; size: number | null }[]>;
  attach(key: Key, file: { name: string; type: string; bytes: Uint8Array }): Promise<{ id: string; name: string } | null>;
  attachmentUrl(key: Key, id: string): Promise<string>;
  download(url: string): Promise<{ type: string; bytes: Buffer }>;
  webUrl(key: Key): string;
  rateLimitRemaining(): number | null;
  complexityRemaining?(): number | null;
}

/** `PROVIDER_METHODS` stays for the contract test, now checked against the interface. */
export const PROVIDER_METHODS = [
  'owns', 'all', 'get', /* … */ 'rateLimitRemaining',
] as const satisfies readonly (keyof WorkItemProvider)[];

/** What the protocol decides over a provider: open, in focus, blocked, moved (workItems() today, in lib/trackers/index.ts). */
export type WorkItems = ReturnType<typeof workItems>;
export declare function workItems(provider: WorkItemProvider, opts?: { map?: Record<string, string> }): {
  openIssues(labels?: string[]): Promise<WorkItem[]>;
  blockers(item: WorkItem): Promise<WorkItem[]>;
  // … the rest of what workItems() returns today
};

export class LabelGroupTaken extends Error {
  readonly key: Key;
  readonly label: string;
  constructor(key: Key, name: string, message: string) {
    super(`${key}: can't add ${name}: ${message}`);
    this.key = key;
    this.label = name;
  }
}
```

`satisfies` on `PROVIDER_METHODS` means a method named there must exist on
the interface. The other direction, every method of the interface being
named there, needs a compile-time check of its own:

```ts
type Missing = Exclude<keyof WorkItemProvider, (typeof PROVIDER_METHODS)[number] | 'name' | 'repo' | 'dryRun' | 'complexityRemaining'>;
const allNamed: Missing extends never ? true : Missing = true; // names the method left out, at compile time
```

### Code hosts: `lib/hosts/types.ts`

These are the swarm's own types for what a code host holds, and the
interface an adapter for one implements. GitHub is the one adapter
(`lib/hosts/github/`, "Adapters" below). The fields are the ones the code
reads (`pr.number` 80 times, `pr.body` 12, `pr.head.sha` 9, `pr.auto_merge`
9…).

They keep GitHub's names (`head.sha`, `created_at`, `conclusion`) because
`rules.ts` already reads those, and renaming them would churn every rule for
no gain. Another host's adapter maps its own data into them. They leave out
what only GitHub has: `node_id`, which only the GitHub adapter's auto-merge
uses, goes on the adapter's own `GitHubPull`. That is the same pattern as
Linear's `labelIds`.

The adapter is the one place a response becomes a type: its `api<T>()` casts
once, where a response is parsed, and nothing further in casts.

```ts
import type { RepoName } from '../refs.ts';

export interface Label { name: string }
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/** A pull request. */
export interface PullRequest {
  number: number;
  title: string;
  body: string | null;
  draft: boolean;
  labels: Label[];
  user: { login: string };
  head: { ref: string; sha: string };
  base: { ref: string };
  auto_merge: { merge_method: MergeMethod } | null;
  created_at: string;
  merged_at: string | null;
  html_url: string;
}

/**
 * An issue or pull request as the host's issue list has it: a PR carries `pull_request`.
 * The swarm's work items aren't these. Nine places outside the adapter read `pull_request`;
 * it stays a GitHub name until a second host needs another way to say it.
 */
export interface HostIssue {
  number: number;
  title: string;
  body: string | null;
  labels: Label[];
  state: 'open' | 'closed';
  pull_request?: { url: string };
  created_at: string;
  html_url: string;
}

export interface Review {
  id: number;
  user: { login: string } | null;   // null for a deleted account
  body: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  submitted_at: string;
  commit_id: string;
}

export interface CheckRun {
  name: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: 'success' | 'failure' | 'neutral' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required' | 'stale' | null;
}

export interface Commit { sha: string; commit: { committer: { date: string } } }

export interface CommitStatus {
  state: 'success' | 'failure' | 'pending' | 'error';
  context: string;
  description: string;
  target_url?: string;
}

/** One repository on a code host. The GitHub adapter's client() is one. */
export interface CodeHost {
  readonly name: string;           // `github`
  readonly repo: RepoName;
  readonly dryRun: boolean;
  rateLimitRemaining(): number | null;
  openPulls(): Promise<PullRequest[]>;
  closedPulls(): Promise<PullRequest[]>;
  pull(n: number): Promise<PullRequest>;
  issue(n: number): Promise<HostIssue>;
  labelled(label: string): Promise<HostIssue[]>;
  reviews(n: number): Promise<Review[]>;
  createReview(n: number, body: string): Promise<Review>;
  checks(sha: string): Promise<CheckRun[]>;
  allChecks(sha: string): Promise<CheckRun[]>;
  commit(sha: string): Promise<Commit>;
  statuses(sha: string): Promise<CommitStatus[]>;
  setStatus(sha: string, status: CommitStatus): Promise<void>;
  requiredChecks(branch?: string): Promise<string[]>;
  enableAutoMerge(n: number, method?: MergeMethod): Promise<void>;   // by number: the adapter finds its own id
  disableAutoMerge(n: number): Promise<void>;
  addLabel(n: number, name: string): Promise<void>;
  removeLabel(n: number, name: string): Promise<void>;
  comments(n: number): Promise<{ id: number; body: string; user: { login: string }; created_at: string }[]>;
  comment(n: number, body: string): Promise<{ id: number }>;
  editComment(id: number, body: string): Promise<void>;
  // … labels, renameLabel, ensureLabel, events, blockers, subIssues, createIssue, editIssue: the same way.
}
```

```ts
// lib/hosts/github/types.ts: the adapter's own, never imported outside lib/hosts/github/.
import type { PullRequest } from '../types.ts';

export interface GitHubPull extends PullRequest { node_id: string }   // for the GraphQL auto-merge mutations
```

Auto-merge takes a PR's number, not the PR. GitHub's mutations need the
PR's `node_id`, which `PullRequest` doesn't carry, so a signature that took a
`PullRequest` would force the adapter to cast it. The snapshot can't supply
it either: it wraps the joined client, so the adapter's own reads go straight
to the API. Instead the adapter remembers the `node_id` of every pull it has
returned, as Linear's adapter keeps `seen`. Today's callers (`keepAutoMerge()`)
hold a PR from the list, which carried its id, so the change costs no request.
Only a number the adapter has never returned falls back to `pull(n)`.

The `status` and `conclusion` unions are GitHub's documented values. If GitHub
adds one, the code still runs. Only a `switch` that the types say is
exhaustive would miss it, so none of the code uses one on these fields.

### Linear: `lib/trackers/linear/`, inside the adapter

Linear's types never leave its adapter: `shape()` turns its issue into a
`WorkItem`, and the rest of the code sees only that. They follow the `ITEM`
fragment, field for field. If the fragment and the type disagree, the
mistake is in one file.

```ts
import type { Key } from '../../refs.ts';
import type { WorkItem } from '../types.ts';

/** What `ITEM` asks Linear for. */
interface IssueNode {
  id: string;
  identifier: Key;
  title: string;
  description: string | null;
  priority: 0 | 1 | 2 | 3 | 4;
  url: string;
  createdAt: string;
  updatedAt: string;
  state: { id: string; name: string; type: 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' };
  labels: { nodes: { id: string; name: string; retiredAt: string | null; parent: { name: string } | null }[] };
  parent: { id: string } | null;
  cycle: { id: string; isActive: boolean } | null;
  project: { id: string } | null;
}

interface GraphQLResult<T> {
  data?: T;
  errors?: { message: string; extensions?: { code?: string } }[];
}

/** A Linear work item: a WorkItem with the label ids removeLabel needs. */
export interface LinearItem extends WorkItem { labelIds: string[] }

declare function shape(raw: IssueNode): LinearItem;
```

### The client every function reads: `lib/client.ts`

`tracker()` in `workitems.ts` joins the code host and the tracker into one
client, and becomes `joinClient()` here. The client is written out, not
derived from `CodeHost`, so a reader sees what a function may call. It comes
in two parts. `ClientReads` is what the functions' read-only methods may call,
and `Client` adds the writes. The contract's "reads only through `view`, and
writes nothing" then becomes a type ("Functions", below).

```ts
import type { CheckRun, CodeHost, Commit, CommitStatus, HostIssue, MergeMethod, PullRequest, Review } from './hosts/types.ts';
import type { Key, Ref, RepoName } from './refs.ts';
import type { Comment, Stage, WorkItem, WorkItemProvider, WorkItems } from './trackers/types.ts';

/** An item the rules read: a work item, or the host's issue or pull request. */
export type Issue = WorkItem | HostIssue;

export interface LabelEvent { event: 'labeled' | 'unlabeled'; label: { name: string }; created_at: string }

/** What a function may read, in one repository: the host's pull requests and the tracker's work items. */
export interface ClientReads {
  readonly repo: RepoName;
  // Pull requests, from the host
  openPulls(): Promise<PullRequest[]>;
  pull(n: number): Promise<PullRequest>;
  reviews(n: number): Promise<Review[]>;
  checks(sha: string): Promise<CheckRun[]>;
  commit(sha: string): Promise<Commit>;
  requiredChecks(branch?: string): Promise<string[]>;
  labelled(label: string): Promise<HostIssue[]>;     // the host's PRs only: the swarm's issues are work items
  // Work items, from the tracker; a Ref reaches either
  issue(ref: Key): Promise<WorkItem | null>;
  issue(ref: number): Promise<HostIssue>;
  openIssues(labels?: string[]): Promise<WorkItem[]>;
  subIssues(ref: Ref, depth?: number): Promise<WorkItem[]>;
  blockers(item: Issue): Promise<Issue[]>;
  blocking(item: Issue): Promise<Issue[]>;
  links(ref: Ref): Promise<{ url: string; title: string }[]>;
  comments(ref: Ref): Promise<Comment[]>;
  events(ref: Ref): Promise<LabelEvent[]>;
  seen(key: Key): WorkItem | null;
  findIssue(ref: { key: Key } | { repo?: RepoName; number: number }): Promise<WorkItem | null>;   // work.ts reads it
}

/** What the commands, the sweep and the functions' writing methods may also do. */
export interface Client extends ClientReads {
  readonly items: WorkItems;
  addLabel(ref: Ref, name: string): Promise<void>;
  removeLabel(ref: Ref, name: string): Promise<void>;
  comment(ref: Ref, body: string): Promise<Comment | null>;
  editComment(id: string | number, body: string): Promise<void>;
  setStage(key: Key, stage: Stage): Promise<Stage>;
  createReview(n: number, body: string): Promise<Review>;
  setStatus(sha: string, status: CommitStatus): Promise<void>;
  enableAutoMerge(n: number, method?: MergeMethod): Promise<void>;
  disableAutoMerge(n: number): Promise<void>;
  // … createIssue, editIssue, relate, attach, addLink: the rest of tracker()'s writes, each typed the same way
  rateLimitRemaining(): number | null;
  workItemsRateLimitRemaining(): number | null;
  workItemsComplexityRemaining(): number | null;
}

/** A snapshot (snapshot.ts): a client's reads remembered for one command; its writes pass straight through. */
export type View = Client & { readonly client: Client; fresh(): View };

/** The same snapshot, typed to read only: what candidates(), offer() and overdue() get. No fresh(): only the engine reads again, after a lost claim. */
export type ReadView = ClientReads;

export declare function snapshot(gh: Client | View, seed?: { openIssues?: WorkItem[]; openPulls?: PullRequest[] }): View;

/** tracker() today: one client from a repository's host and its tracker. */
export declare function joinClient(host: CodeHost, provider: WorkItemProvider): Client;
```

A `View` is a `ReadView` as it is, with no cast: the engine holds the `View`
and hands it to a function's read-only methods. That is the same object at
run time, so a function could still cast its way to a write. The types make
writing in `candidates()` something a reviewer sees, not something that
compiles by accident. The contract test keeps checking it at run time.

A function can't tell whether it is reading a snapshot, which is the point of
one: every read it makes is answered the same way, from memory or not.

### Functions: `lib/functions/types.ts`

From #59's typedefs, with three changes the types make possible:

- **A candidate carries its own `offer()`.** Today `candidates()` puts what
  `offer()` will need in `read`, an `object`, and the engine passes the
  candidate back to the same function's `offer()`. Nothing checks that the
  two agree, or that a candidate goes back to the function it came from. As a
  closure, what `candidates()` read stays inside the candidate. The function
  has no second type parameter to explain, and one function's candidate
  can't be handed to another's `offer()`.
- **What can't be taken is its own type.** Only a `Takeable` has an
  `offer()`, so the engine can't offer a `Skipped` one.
- **The read-only methods get a `ReadView`.** `candidates()`, `offer()`
  (through what it closes over) and `overdue()` read; `tend()` and
  `complete()` write, and get a `View`.

This changes nothing at run time. The engine already passes `offer()` the view
and context that `candidates()` got (`nextAcross()`), so the closure holds
exactly what the arguments carried. The cost is that a candidate is no longer
plain data. The contract test's `fn.offer(c, view, ctx)` becomes `c.offer()`.

```ts
import type { Scope } from '../config.ts';
import type { PullRequest, Review } from '../hosts/types.ts';
import type { Issue, ReadView, View } from '../client.ts';
import type { Ref, RepoName } from '../refs.ts';
import type { Stage } from '../trackers/types.ts';
import type { Completion, FunctionCommand } from '../args.ts';
import type { Offer } from './jobs.ts';

export const FUNCTION_NAMES = ['fix', 'auto-merge', 'review', 'resume', 'start', 'breakdown', 'tech-design', 'ui-review'] as const;
export type FunctionName = (typeof FUNCTION_NAMES)[number];

/** What the engine passes every function, for one repository. */
export interface Ctx {
  repo: RepoName;
  me: string;
  can: ReadonlySet<string>;        // AGENT_CAN
  wrote: ReadonlySet<number>;      // PRs of this repository this session opened or pushed to
  skip: ReadonlySet<string>;       // keys and owner/name#number this session passed over
  scope: Scope;
}

interface CandidateBase {
  ref: Ref;
  focus: Ref | null;               // the item in focus that puts it in focus
}

/** Work the function can take now. The engine claims `lock`, when there is one, then calls offer(). */
export interface Takeable<TOffer extends Offer = Offer> extends CandidateBase {
  why: null;
  weight?: number;                 // against other repositories' first candidates: higher first
  lock?: Ref;                      // the engine claims it, and copies it onto the job
  mine?: boolean;                  // my lock is on it already: picked back up, not claimed again
  /** Builds its job from what candidates() read. Writes nothing. */
  offer(): Promise<TOffer>;
}

/** Work it can't take, and why: `next` lists it as skipped. */
export interface Skipped extends CandidateBase {
  why: string;
}

export type Candidate<TOffer extends Offer = Offer> = Takeable<TOffer> | Skipped;
export const takeable = <T extends Offer>(c: Candidate<T>): c is Takeable<T> => c.why === null;

/** One part of the `reviewed` status. */
export interface Gate { state: 'success' | 'pending' | 'failure'; description: string }

/** The sweep's limits, as sweep() takes them: `claim` in minutes, the rest in hours. Not the settings' names (`claimMinutes`…). */
export interface Limits { claim: number; ready: number; review: number; fix: number; hold: number; heartbeat: number }

/** A line of the sweep's Agent desk. `key` tells one line from another across runs (`review:57`). */
export interface DeskLine {
  section: string;
  key: string;
  line: string;
  number?: Ref;
  agent?: string;
  since?: string;
}

/** One kind of work. `TOffer` is the jobs it hands out: `SwarmFunction<ReviewOffer>` hands out review jobs. */
export interface SwarmFunction<TOffer extends Offer = Offer> {
  name: FunctionName;
  summary: string;
  jobs: readonly TOffer['job'][];
  on: 'pull' | 'item';
  locks: boolean;
  passable: boolean;
  queues?: boolean;
  holds?: readonly Stage[];
  wants?(item: Issue): boolean;
  /** Everything it could act on in one repository: those it can take first, best first, then those it can't and why. */
  candidates(view: ReadView, ctx: Ctx): Promise<Candidate<TOffer>[]>;
  idle?(ctx: Ctx): string;
  gate?(pr: PullRequest, reviews: Review[]): Gate | null;
  /** `agent.mjs done <ref>`: what the tools write when its job is done ("Command inputs", below). */
  complete?: Completion;
  tend?(view: View, ctx: { now: number; limits: Limits }): Promise<string[]>;
  commands?: Record<string, FunctionCommand>;
  overdue?(view: ReadView, ctx: { now: number; limits: Limits; released?: ReadonlySet<Ref> }): Promise<DeskLine[]>;
}
```

Every function is in one registry, with no `any`:

```ts
// lib/functions/index.ts
export const FUNCTIONS = {
  fix, 'auto-merge': autoMerge, review, resume, start, breakdown, 'tech-design': techDesign, 'ui-review': uiReview,
} satisfies Record<FunctionName, SwarmFunction>;
```

A `SwarmFunction<ReviewOffer>` is a `SwarmFunction` as it is, since what it
hands out is one kind of `Offer`. Leaving a function out of the registry, or
naming one twice, doesn't compile. `isFunctionName(name): name is
FunctionName` is the one place a role's names from the settings become
`FunctionName`s.

A function's module writes its offer's return type out:

```ts
// lib/functions/review.ts
export default {
  name: 'review',
  jobs: ['review'],
  async candidates(view, ctx) {
    // …
    return [{
      ref: pr.number, why: null, focus,
      offer: async (): Promise<ReviewOffer> => ({ job: 'review', pull: pr.number, title: pr.title, ...(focus != null ? { focus } : {}) }),
    }];
  },
  // …
} satisfies SwarmFunction<ReviewOffer>;
```

The written return type matters. `satisfies` doesn't check an inferred return
type for fields it doesn't list, so without `Promise<ReviewOffer>` an offer
that returns `reviewOnyl: true` compiles. With it, the misspelling is an error.
A lint rule in step 4 requires the annotation on every `offer`.

**What the types can't close, the contract test keeps.** `jobs: []` on a
function that hands out `fix` jobs compiles, since an empty list is a list of
any kind. The contract test (`test/functions.test.ts`) keeps checking that
every job a function offers is one of its `jobs`. It also keeps what types
can't say: a name matches its pattern, `templates/functions/<name>.md` exists,
and a command's usage starts with its name. `assertFunction()`, the runtime
check of the fields, is gone: the type checks those now.

### Jobs: `lib/functions/jobs.ts`

What a candidate's `offer()` returns is an `Offer`. The engine and `after()`
add what every job has and print a `Job`. These cover every field today's
offers carry: `auto-merge`, `fix`, `review`, `resume`, `start`,
`ui-review`, and `requests.mjs` for breakdown and tech-design.

```ts
import type { Key, Ref, RepoName } from '../refs.ts';
import type { FunctionName } from './types.ts';

interface OnPull { pull: number; title: string }
interface OnItem { issue: Key; title: string; url?: string }

/** The item in focus that put this job first. Every job that can be in focus says which item. */
interface Focused { focus?: Ref }

/** For one part of a split item (work.ts, partOf()). */
interface PartOf { partOf?: { issue: Key; title: string; url?: string; how: string } }

/** For an item that came back from QA (work.ts, returnedFrom()). */
interface Returned {
  returned?: {
    pulls: { pull: number; url: string; merged_at: string }[];
    feedback: { at: string; text: string }[];
    how: string;
  };
}

/** For work that changes what people see (start.ts, uiNote()). */
interface UiNote { ui?: string }

export interface FixOffer extends OnPull { job: 'fix'; branch: string; reasons: string[] }
export interface MergeOffer extends OnPull { job: 'merge'; how: string }
export interface HoldOffer extends OnPull { job: 'hold'; why: string; how: string }
export interface ReviewOffer extends OnPull, Focused { job: 'review'; reviewOnly?: true; how?: string }
export interface UiReviewOffer extends OnPull, Focused { job: 'ui-review'; branch: string; issue?: Key; how: string }

/** A work item to build: started now (start), or picked back up from my lock (resume). */
export interface ImplementItemOffer extends OnItem, Focused, PartOf, Returned, UiNote {
  job: 'implement';
  labels?: string[];
  resumed?: true;
}
/** A draft PR to carry on (resume): the PR and the item it is for. */
export interface ImplementPullOffer extends OnPull, PartOf, UiNote {
  job: 'implement';
  issue: Ref;
  branch: string;
  resumed: true;
}
export type ImplementOffer = ImplementItemOffer | ImplementPullOffer;

export interface BreakdownOffer extends OnItem, Focused {
  job: 'task-breakdown';
  kind: 'task-breakdown' | 'design' | 'tech-design';   // requestKind()
  labels: string[];
  resumed?: true;
}

export type Offer = FixOffer | MergeOffer | HoldOffer | ReviewOffer | UiReviewOffer | ImplementOffer | BreakdownOffer;

/** A job as `next` and `more` print it. */
export type Job = Offer & {
  function: FunctionName;
  repo: RepoName;
  lock?: Ref;          // the engine's: copied from the candidate's `lock`
  claimed?: true;      // the engine's: it took the lock now, or the lock was mine already
  then: string;        // after()'s, from MORE ("Command inputs")
  pass?: string;       // after()'s, when the function is passable
  done?: string;       // after()'s, when the function has a completion
  minutesToCeiling?: number;   // the clock's: whole minutes left
  fit?: string;        // more's: when to take it, and what to claim first
};
```

Step 2 settles three things the offers do differently today. Each is
deliberate:

- **`lock` and `claimed` are the engine's.** Today every locking function sets
  `lock` on the candidate and again in its offer. `claimed` comes from
  `resume` and `requests` as well as from the engine, and the engine's two
  paths disagree: `nextIn` sets it only on a claim won now, `nextAcross` for
  `mine` too. From step 2, the candidate carries `lock`, the engine copies it
  onto the job, and it sets `claimed` as `nextAcross` does. Offers stop
  writing either. "A job carries its lock" then holds by construction. What
  `next` prints is the same.
- **`focus` is the focused item's ref, for every job.** `start` gives the ref
  today; `review` and `ui-review` give `true`. Nothing reads the `true`, here
  or in agent-runner (checked), so they give the ref too. This is the one
  change to what a job prints. A reader that tests `focus` for truth reads it
  as before.
- **`resume` hands out two shapes of `implement`.** An item picked back up
  has no `pull`; a draft PR has one, and its `issue` may be a PR's ref.
  `ImplementOffer` is both, told apart by `pull`, rather than one type with
  every field optional.

### Command inputs: `lib/args.ts`

The point where the agent's judgement meets the tools is a pair of strings.
The agent supplies a verdict and the review's text, and the tools do the
rest. But what the agent is told to type and what is parsed are two copies,
kept in step by hand:

- `doneArgs` (`--verdict=<ok|changes> --body=<review.md>`) is the usage text,
  and `opt(args, 'verdict')` in `verdicts.mjs` is the parse.
- `after()` in `commands.mjs` formats `then` and `pass` (`--started`,
  `--wrote`, `--skip`), and `more` parses them separately in the same file.

One module declares each command's inputs once, and the usage text, the
formatting, the parsing and the type of what is parsed all come from that
declaration. A command the tools print is then one the tools can read, and a
round-trip test says so.

```ts
import type { Ref } from './refs.ts';
import type { Client } from './client.ts';

/** One input a command takes: `--name=value`, or `text`, the words after the ref. */
export type Flag =
  | { kind: 'choice'; values: readonly string[]; required?: boolean }
  | { kind: 'file'; orText?: true; required?: boolean }   // a path; with orText, the text after the ref will do instead
  | { kind: 'time'; required?: boolean }      // ISO 8601, unchecked: the clock says what a bad one means
  | { kind: 'refs'; required?: boolean }      // comma-separated: ABC-12,57,acme/api#15
  | { kind: 'text'; required?: boolean };     // positional: the words after the ref that aren't flags; one per command

export type Flags = Record<string, Flag>;

type Value<F extends Flag> =
  F extends { kind: 'choice'; values: readonly (infer V)[] } ? V
  : F extends { kind: 'refs' } ? string[]
  : F extends { kind: 'file'; orText: true } ? { file: string } | { text: string }
  : string;

/** What `parse` returns: a required input is always there, any other may not be. */
export type Parsed<F extends Flags> =
  { [K in keyof F as F[K] extends { required: true } ? K : never]: Value<F[K]> }
  & { [K in keyof F as F[K] extends { required: true } ? never : K]?: Value<F[K]> };

export interface Inputs<F extends Flags> {
  readonly flags: F;
  usage(): string;                            // `--verdict=<ok|changes> --body=<file>`
  format(values: Parsed<F>): string;          // for the commands a job carries
  parse(args: string[]): Parsed<F>;           // throws UsageError, naming the input
}

export declare function inputs<const F extends Flags>(flags: F): Inputs<F>;

export type CommandOutput = { released?: Ref[] } & Record<string, unknown>;
export interface CommandCtx { client: Client; me: string }

/** `done` for a function's job: its inputs, and what it writes once they are parsed. */
export interface Completion {
  usage: string;
  run(ref: Ref, args: string[], ctx: CommandCtx): Promise<CommandOutput>;
}

/** A Completion whose run() gets parsed inputs. The input types stay inside it, so the registry needs none. */
export declare function completion<const F extends Flags>(
  flags: F,
  run: (ref: Ref, values: Parsed<F>, ctx: CommandCtx) => Promise<CommandOutput>,
): Completion;

/** A function's own command (`return-design <key> "<why>"`…). Its inputs are positional, so it keeps #59's shape. */
export interface FunctionCommand {
  usage: string;                              // starts with its name
  run(args: string[], ctx: CommandCtx): Promise<CommandOutput>;
  handsTo?: import('./functions/types.ts').FunctionName;
}
```

```ts
// lib/functions/verdicts.ts: the review's and ui-review's done.
// `--body=<file>`, or the review's text after the PR, as today.
export const verdictCompletion = (fn: FunctionName) => completion(
  { verdict: { kind: 'choice', values: ['ok', 'changes'], required: true }, body: { kind: 'file', orText: true, required: true } },
  async (ref, { verdict, body }, ctx) => { /* verdict: 'ok' | 'changes'; body: { file } | { text } */ },
);

// lib/breakdown.ts: submit, which is breakdown's and tech-design's done.
// "At most one ending" stays submit's own check, as today.
export const SUBMIT = inputs({
  summary: { kind: 'text', required: true },
  'replaced-by': { kind: 'refs' }, filed: { kind: 'refs' }, split: { kind: 'refs' }, design: { kind: 'file' },
});

// lib/commands.ts: what `then` and `pass` carry, and what `more` reads.
// `started` stays optional: `more` without it still takes the agent's locks off, then answers none and why.
export const MORE = inputs({ started: { kind: 'time' }, wrote: { kind: 'refs' }, skip: { kind: 'refs' } });
```

`complete` and `doneArgs` become one field, `complete: Completion`, whose
`usage` is what a job's `done` prints. Breakdown's and tech-design's
completions are `submit` run with `SUBMIT`'s parse. Their `usage` is
`SUBMIT`'s, narrowed to the endings each takes (tech-design's names
`--design`).

**What `done` and `more` accept doesn't change.**

- `done`'s `body` still takes the review's text after the PR in place of a
  file.
- `more`'s `started` stays optional, and a malformed one isn't `parse`'s to
  reject. Without a good one, `more` takes the locks off first and then says
  why there is no next job, as `mayContinue()` does today. `parse` throws only where the command throws today: a ref it
can't read, a `choice` outside its values, or a required input missing. `USAGE` in `commands.ts` is built
from each command's `usage()`. The round-trip test generates values for every
`Inputs` the tools declare and checks that `parse(format(v))` gives `v` back.

### Event lines: `lib/events.ts`

This is agent-runner's `report.Event` (`internal/report/events.go`, version
1) from the other side. There are two kinds of line, told apart by `cmd`: a
timing line (`start`, `end`, from `timing.ts`) and a command's line. The
types follow what `commands.mjs` writes today. A work item goes out under its
sequence number, with its key beside it (`item()`). A string in `number`
would fail Go's decode of the whole line, and the runner drops a line it can't
decode (`runner.go`, `event()`).

```ts
import type { Key, Ref, RepoName } from './refs.ts';
import type { Priority } from './trackers/types.ts';
import type { FunctionName } from './functions/types.ts';
import type { Offer } from './functions/jobs.ts';

/** An item as a line names it: agent-runner's report.Item. A work item's `number` is its key's sequence number. */
export interface EventItem {
  repo: RepoName;
  number: number;
  type: 'issue' | 'pull';
  key?: Key;
  title?: string;
  workItem?: Key;        // a PR's: the key its body closes or is part of
  pulls?: number[];      // a work item's: its open PRs
}

/** One of the items a role could start (queueOf() in tick.ts): agent-runner's card.QueueItem. */
export interface QueueItem { key: Key; repo: RepoName; priority: Priority; unblocks: number }

interface LineBase { v: 1; at: string }

export interface TimingLine extends LineBase {
  cmd: 'start' | 'end';
  of: string;            // the command it times
  id: string;            // `<pid>-<ms>`, shared by a start and its end
  rc?: number;           // end only
  seconds?: number;      // end only
}

export type Command = 'next' | 'more' | 'finish' | 'claim' | 'release' | 'needs-human' | 'hold' | 'done' | (string & {});

export interface CommandLine extends LineBase, Partial<EventItem> {
  cmd: Command;
  role: string;
  job?: Offer['job'] | 'none' | 'checkout';
  function?: FunctionName;
  claimed?: EventItem[];
  released?: EventItem[];
  lost?: boolean;
  why?: string;
  skipped?: { repo: RepoName; issue: Ref; why: string }[];   // offered(): each repository's, with its repo
  passed?: string[];                                         // what `more --skip` named: keys and owner/name#number
  verdict?: 'ok' | 'changes';                                // done, for a function with a verdict
  handedTo?: EventItem & { function: FunctionName };         // a command that hands work on (return-design)
  queue?: { size: number; items: QueueItem[] };              // the first 20 (QUEUE_KEPT)
  rank?: number | null;                                      // where the job stood in `queue`, 1 first
  ready?: Partial<Record<FunctionName, number>>;             // candidates each of the role's functions could take
  swarm?: string;                                            // the tools' commit, twelve digits
  via?: 'agent.mjs' | 'bots.mjs';                            // the shim the command came through: steps 7 and 8 only
  rateLimitRemaining: number | null;
  trackerComplexityRemaining?: number;
}

export type EventLine = TimingLine | CommandLine;
```

**The two sides are checked by a test, not by reading.** Reading `events.go`
by hand is a one-off, and it already disagrees with these types in three
places: `passed`, `verdict` and `handedTo` are written here and dropped there.
The same goes for `report.Jobs`, a third copy of the job kinds, which lacks
`ui-review`. So:

- **A golden file in this repository.** `test/fixtures/events.jsonl` holds
  one line of every shape: each command, an idle `next`, a timing pair. A
  swarm test writes them with `run()` against fakes, typed as `EventLine`,
  and fails when the file differs (`UPDATE_GOLDEN=1` rewrites it).
- **A Go test in agent-runner** decodes each line of a copy of that file into
  `report.Event` with `DisallowUnknownFields`. A field the runner doesn't
  read is then a failure. Each such field is either added to `Event` or
  listed in the test as one the runner ignores on purpose. The test also
  checks that every `job` in the file is in `report.Jobs`.
- **Drift is noticed on a schedule, not on every PR.** A required check
  would turn every agent-runner PR red the moment swarm main's file changed,
  whatever that PR touched, and each PR's agent might try the same copy in its
  own branch. Instead, a daily workflow in agent-runner, not a required check,
  fetches swarm main's file. If its copy differs, it files one work item to
  copy it and fix what the Go test then finds, unless that item is already
  open. The PR-time Go test runs against the copy agent-runner has, so it
  fails only on agent-runner's own changes.

## Roles and adapters behind interfaces

The sketches above type the code as it is. Two seams are worth more than
types. A role is data that the code looks up by name, and nothing defines
what a role does. GitHub and Linear are each one module that the rest of the
code calls directly. This section makes both into interfaces, with today's
behaviour as their only implementations. No second role behaviour, code host
or tracker is built here. Adding one becomes a new module behind an
interface, not a search for every `role === 'general'`.

### Roles: `lib/roles/`

**What a role is today.** It is a role's settings, looked up by name in each
place that needs it:

- `nextIn`, `nextAcross` and `readyCounts` each call
  `roleFunctions(role)`, and so does `chosenFrom` through them. That is three
  or more lookups per command.
- `tickTimes(role)` merges its `tick`.
- `commands.mjs` reads `config.roles[role]?.heartbeat`.
- `render.mjs` knows `general` by name, for its section ("Your tick"), its
  prompt ("run your tick") and the step numbers, which come from its order.
- `roleOf()` turns `undefined` into `general`.
- `checkRoles()` and `functionsInUse()` walk the settings again to check
  them.

**`general` stays special, so it gets a name in the interface.** It is the
role when `AGENT_ROLE` is unset, the documents' step numbers come from its
order, and the settings must define it. "Nothing looks a role up by name"
can't hold for it, so `Roles.default` names it. The string `'general'`
appears once, in `resolveRoles()`. `render.ts` asks `role === roles.default`
for the section and the prompt, and reads `roles.default.functions` for the
step numbers.

**The interface.** A `Role` is resolved once, when `agent.ts` reads
`AGENT_ROLE`, and passed whole to everything that used its name. Its times
are final: `resolveRoles()` takes the environment, so `AGENT_TICK_MINUTES`
and `AGENT_TICK_CEILING` are applied there, not threaded through `run()` as
two more arguments. `choose()` is typed as what the engine returns today, so
this step changes no event line: `offered()` keeps reading `out.repos`.

```ts
// lib/roles/types.ts
import type { RoleConfig, Scope, TickTimes } from '../config.ts';
import type { Issue, View } from '../client.ts';
import type { FunctionName, SwarmFunction } from '../functions/types.ts';
import type { Job } from '../functions/jobs.ts';
import type { Ref, RepoName } from '../refs.ts';

export interface ChooseOptions {
  me: string;
  can: ReadonlySet<string>;
  doClaim: boolean;                                  // false: only look (`next --look`, `more`)
  wrote: ReadonlyMap<RepoName, ReadonlySet<number>>;
  skip: ReadonlySet<string>;
  onClaim?(repo: RepoName, job: Job): void;
}

/** One repository's answer when nothing could be taken there. */
export interface IdleRepo {
  repo: RepoName;
  why: string;
  skipped?: { issue: Ref; why: string }[];           // absent for a repository this token can't read
}

/** No job: why, and each repository's part. `repos` is absent after three lost claims in a row. */
export interface Idle { job: 'none'; why: string; repos?: IdleRepo[] }

export interface Role {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly functions: readonly SwarmFunction[];      // resolved: no name left to look up
  readonly scope: Scope;
  readonly heartbeat: boolean;
  readonly times: TickTimes;                         // final: its own over the settings', the environment's over both

  /** Which job comes next across the repositories, the home one first: nextAcross() today. The loop calls it. */
  choose(views: readonly View[], opts: ChooseOptions): Promise<Job | Idle>;
  /** How many candidates each of its functions could take now, besides the job's own: an event line's `ready`. */
  ready(
    views: readonly View[],
    opts: Omit<ChooseOptions, 'doClaim' | 'onClaim'> & { except?: { repo: RepoName; refs: Ref[] } },
  ): Promise<Partial<Record<FunctionName, number>>>;
}

/** Every role the settings define, resolved and checked once. */
export interface Roles {
  readonly default: Role;                            // general: the role when AGENT_ROLE is unset
  get(nameOrAlias: string): Role | null;
  all(): readonly Role[];
  functionsInUse(): readonly SwarmFunction[];        // what the sweep asks what is overdue
  gates(): readonly NonNullable<SwarmFunction['gate']>[];
  /** Whether a lock on `item` is one some function in use takes it in: lockExpected() today, for the sweep. */
  expectsLock(item: Issue): boolean;
}

/** Throws what checkRoles() throws today: a function that isn't one, an alias used twice, keptBy disagreeing. */
export declare function resolveRoles(
  roles: Record<string, RoleConfig>,
  opts: { keptBy: 'ticks' | 'tools'; file: string | null; env: NodeJS.ProcessEnv },
): Roles;
```

`choose()` and `ready()` are `nextAcross()` and `readyCounts()`, moved into
the role unchanged. It is `choose`, not `next`, because the `next` command
is now the loop's `begin()`, which calls it, and so does `advance()`.
`nextIn()` goes: it is `choose()` over one repository, and its handling of
`claimed` already differs from `nextAcross()`'s ("Jobs").

### The tick loop: `lib/roles/tick.ts`

A role says how a job is chosen. Everything around that is the same for
every role, and today it is spread over three files:

| Step of the loop | Where it is today |
| --- | --- |
| the heartbeat, and its on/off switch | `heartbeat()` in `tick.mjs`; the switch in `commands.mjs` |
| the checkout job | `firstJob()` in `tick.mjs` |
| locks off after a job | `releaseMine()` in `commands.mjs` |
| the clock | `mayContinue()` in `tick.mjs`; the environment applied in `agent.mjs` |
| the commands a job carries | `after()` and the fit text in `commands.mjs` |
| which function a `done` is for | `doneBy()` in `commands.mjs` |
| what the job was chosen from | `chosenFrom()` in `commands.mjs`, `queueOf()` in `tick.mjs` |

Step 5 moves them into one module, the loop every role runs. What follows
keeps five things that today's commands do and a loop can easily lose:

- **Who is running is not how far the tick has got.** `role`, `me`, `can`
  and the clients are the same for every command, and come from the
  environment. `started`, `wrote` and `skip` exist only between commands:
  `next` mints `started` itself, and only `more` reads the three from its
  flags. `done`, `finish`, `claim` and `release` have none of them. So these
  are two records: a `Runner`, which every command has, and a `Progress`,
  which `begin()` returns and `advance()` takes.
- **Each step writes first, then makes its views.** A snapshot remembers each
  list the first time it is read. Today `next` makes its snapshots after the
  heartbeat ("its one write"), and `more` after the releases ("so they read
  as released"). If `advance()` chose through a view made before its
  releases, `resume` would still see my label on the item just released and
  offer it back as mine. So every step takes the clients, not views, and
  makes its own views once its writes are done.
- **A PR's number means nothing without its repository.** Couchy works in
  two repositories. `done` reads `acme/api#57` and finds the client from it
  (`ref()` in `commands.mjs`). `complete()` takes a `Target`, `{ repo, ref }`,
  never a bare ref.
- **A job `more` offers is not claimed.** Today the agent judges whether it
  fits, then runs `claim` itself. The loop has that step as `take()`. `run()`
  asks the agent whether a job fits, and takes it before the work starts.
- **Every step has an event line.** Each step returns what it prints and how
  to build its line, so `commands.ts` and `run()` write the same lines. As
  today, the line is built only when asked for, because building it can cost
  reads (`withLinks()`).

```ts
// lib/roles/tick.ts: the loop every role runs. role.choose() picks; this does the rest.
import type { Client, View } from '../client.ts';
import type { CommandOutput } from '../args.ts';
import type { CommandLine, EventItem } from '../events.ts';
import type { FunctionName } from '../functions/types.ts';
import type { Job } from '../functions/jobs.ts';
import type { Ref, RepoName } from '../refs.ts';
import type { ChooseOptions, Idle, Role } from './types.ts';

/** Who is running: the same for every command of a tick, from the environment. */
export interface Runner {
  readonly role: Role;
  readonly me: string;                                         // AGENT_NAME
  readonly can: ReadonlySet<string>;                           // AGENT_CAN
  readonly clients: readonly Client[];                         // one per repository, the home one first
}

/** How far the tick has got: what `then` and `pass` carry from one command to the next. */
export interface Progress {
  readonly started: string | null;                             // next mints it; more reads MORE's (later: the runner's)
  readonly wrote: ReadonlyMap<RepoName, ReadonlySet<number>>;  // MORE's `wrote` (later: the tools')
  readonly skip: ReadonlySet<string>;                          // MORE's `skip`: keys and owner/name#number
}

/** What a command prints, and how to build its event line: only when TICK_EVENTS_FILE is set, since it can cost reads. */
export interface Step<T> { out: T; line: (() => Promise<CommandLine>) | null }

/** A PR or work item in its repository. */
export interface Target { repo: RepoName; ref: Ref }

/** What preflight found in the checkout: syncHere() in preflight.ts, whichever state it is. */
export type Checkout =
  | { state: 'current'; branch: string }
  | { state: 'updated'; branch: string; from: string; to: string }
  | { state: 'left'; branch: string; dirty: string[]; behind: number; ahead?: number; why: string };

/** What likelyWork() makes of a checkout that was left alone. */
export interface LikelyWork { advice: string; pull?: number; title?: string; owner?: string | null; issues?: Ref[] }

/** A checkout that was left alone is the tick's first job, before anything else: firstJob() today. */
export type CheckoutJob = { job: 'checkout'; then: string } & Extract<Checkout, { state: 'left' }> & LikelyWork;

// Today's pieces, moved here as they are.
declare function heartbeat(home: Client, me: string): Promise<void>;
declare function snapshot(client: Client): View;
declare function releaseMine(runner: Runner, opts: { soft: boolean }): Promise<EventItem[]>;
declare function claim(client: Client, ref: Ref, me: string): Promise<boolean>;
declare function mayContinue(started: string | null, times: Role['times']): { ok: boolean; left: number; why?: string };
declare function checkoutJob(home: View, checkout: Extract<Checkout, { state: 'left' }>, me: string): Promise<CheckoutJob>;
declare function carrying(job: Job | Idle, progress: Progress, opts: { left?: number; fit: boolean }): Job | Idle;   // after(), with fit for more
declare function lineOf(cmd: string, runner: Runner, views: readonly View[], out: object, extra?: object): () => Promise<CommandLine>;
declare function clientFor(runner: Runner, repo: RepoName): Client;
declare const warn: (what: string) => (e: Error) => void;

const choosing = (runner: Runner, progress: Progress): Omit<ChooseOptions, 'doClaim'> =>
  ({ me: runner.me, can: runner.can, wrote: progress.wrote, skip: progress.skip });

/** next: the heartbeat, then the views, then the checkout job if one was left, else role.choose() claiming. */
export async function begin(runner: Runner, checkout: Checkout | null, opts: { look: boolean; now?: Date }):
  Promise<Step<{ job: Job | Idle | CheckoutJob; progress: Progress }>> {
  const progress: Progress = { started: (opts.now ?? new Date()).toISOString(), wrote: new Map(), skip: new Set() };
  if (runner.role.heartbeat) await heartbeat(runner.clients[0]!, runner.me).catch(warn('heartbeat'));   // its one write
  const views = runner.clients.map(snapshot);                                                          // after it
  if (checkout?.state === 'left') {
    const job = await checkoutJob(views[0]!, checkout, runner.me);
    return { out: { job, progress }, line: lineOf('next', runner, views, job) };
  }
  const claimed: Job[] = [];
  const chosen = await runner.role.choose(views, { ...choosing(runner, progress), doClaim: !opts.look, onClaim: (_repo, j) => claimed.push(j) });
  const job = carrying(chosen, progress, { left: runner.role.times.ceiling, fit: false });
  return { out: { job, progress }, line: lineOf('next', runner, views, job, { claimed }) };
}

/** more: my locks off, then the views, then the clock and role.choose() without claiming. Locks come off even when the clock says stop. */
export async function advance(runner: Runner, progress: Progress): Promise<Step<{ job: Job | Idle; released: EventItem[] }>> {
  const released = await releaseMine(runner, { soft: true });   // its writes
  const views = runner.clients.map(snapshot);                    // after them, so they read as released
  const clock = mayContinue(progress.started, runner.role.times);
  const chosen: Job | Idle = clock.ok
    ? await runner.role.choose(views, { ...choosing(runner, progress), doClaim: false })
    : { job: 'none', why: clock.why ?? 'out of time' };
  const job = carrying(chosen, progress, { left: clock.left, fit: true });
  return { out: { job, released }, line: lineOf('more', runner, views, job, { released, passed: [...progress.skip] }) };
}

/** claim, for a job more offered that the agent judged fits. */
export async function take(runner: Runner, job: Job & { lock: Ref }): Promise<Step<{ won: boolean }>> {
  const won = await claim(clientFor(runner, job.repo), job.lock, runner.me);
  return { out: { won }, line: lineOf('claim', runner, [], { repo: job.repo, issue: job.lock, claimed: won }) };
}

/** done: the job's function's Completion, found as doneBy() finds it unless `as` names it; else its lock off. */
export declare function complete(runner: Runner, target: Target, args: string[], as?: FunctionName): Promise<Step<CommandOutput>>;
/** finish: every lock of mine off, in every repository. */
export declare function end(runner: Runner): Promise<Step<{ finished: true; released: EventItem[] }>>;

/** What an agent does with the jobs it is offered. */
export interface Agent {
  /** For a job more offered: will it be done by job.minutesToCeiling? next's job isn't asked, as today. */
  fits(job: Job): Promise<boolean>;
  /** The work. What to pass done, and the PRs it opened or pushed to. */
  work(job: Job): Promise<{ done: string[]; wrote?: number[] }>;
}

const isJob = (j: Job | Idle | CheckoutJob): j is Job => j.job !== 'none' && j.job !== 'checkout';
declare function targetOf(job: Job): Target;                    // lock, else pull, else issue, in job.repo
declare function skipRef(job: Job): string;                     // as `more --skip` writes it
declare function wroteTo(progress: Progress, repo: RepoName, prs: readonly number[]): Progress;

/** A whole tick in one process: the commands the CLI runs one at a time, in the same order. Returns its event lines. */
export async function run(runner: Runner, agent: Agent, checkout: Checkout | null = null): Promise<CommandLine[]> {
  const lines: CommandLine[] = [];
  const keep = async <T>(step: Step<T>): Promise<T> => {
    if (step.line) lines.push(await step.line());
    return step.out;
  };
  const first = await keep(await begin(runner, checkout, { look: false }));
  let { progress } = first;
  let job = first.job;
  let fromNext = true;
  while (isJob(job)) {
    if (!fromNext && !(await agent.fits(job))) {
      progress = { ...progress, skip: new Set([...progress.skip, skipRef(job)]) };   // pass
    } else if (job.claimed || job.lock === undefined || (await keep(await take(runner, { ...job, lock: job.lock }))).won) {
      const { done, wrote = [] } = await agent.work(job);
      if (job.done) await keep(await complete(runner, targetOf(job), done, job.function));
      progress = wroteTo(progress, job.repo, wrote);
    }
    // else: the claim was lost; another agent holds it now, so it isn't offered again.
    fromNext = false;
    job = (await keep(await advance(runner, progress))).job;
  }
  if (job.job === 'checkout') return lines;   // as today: the agent deals with the checkout, then runs next again
  await keep(await end(runner));
  return lines;
}
```

Then each loop command in `commands.ts` is one call. Each builds its `Runner`
from the environment, and `more` builds its `Progress` from `MORE.parse()`:

```ts
if (cmd === 'next')   return print(await begin(runner, checkout, { look: args.includes('--look') }));
if (cmd === 'more')   return print(await advance(runner, progressFrom(MORE.parse(args))));
if (cmd === 'done')   return print(await complete(runner, target(args), args, as(args)));
if (cmd === 'finish') return print(await end(runner));
```

A few things follow from this:

- **No change in behaviour.** `next` still mints `started` and carries it in
  `then`. `more` still reads its three flags and takes the locks off before
  anything else. The agent still runs `claim` for a job `more` offered. So
  step 5's own checks still hold: the assertions in `agents.test.ts`, the
  golden events file, and the documents byte for byte.
- **`run()` is the commands in their order, and checks itself against them.**
  It asks `fits` only of a job `more` offered, as today, and takes that job
  before the work. It runs `done` only for a job that carries one, and passes
  the job's own function, so `doneBy()` never has to guess. A lost claim is
  neither worked nor passed: another agent holds it, so it isn't offered
  again. Its lines are the same lines the commands write, so the golden file
  checks both.
- **The loop doesn't depend on role kinds.** A second behaviour, such as the
  bug pool's `choose({ only })`, changes how a job is picked and leaves the
  loop alone.
- **The follow-ups have one home.** `--started`, `--wrote`, `AGENT_NAME`,
  `finish` and the claim after a fit each become a change to how one field of
  `Runner` or `Progress` is filled, or a step the runner calls ("Follow-ups
  the types must not freeze").
- **Two things are both called "complete".** `complete()` here is the `done`
  command. `SwarmFunction.complete` is the function's `Completion`, which
  `complete()` runs. One calls the other, so the shared name is deliberate.

**What goes away.** `roleOf`, `roleFunctions`, `tickTimes`,
`functionsInUse`, `gatesInUse`, `lockExpected` and `checkRoles` become methods
of `Roles` or `Role`, or are done once by `resolveRoles()`. `sweep.ts` asks
`roles.expectsLock()` instead of the engine. `heartbeat()`, `mayContinue()`,
`firstJob()` and `queueOf()` leave `tick.ts`. The heartbeat switch,
`releaseMine()`, `after()` with the fit text, `doneBy()` and `chosenFrom()`
leave `commands.ts`. `run()` in `commands.ts` takes a `Runner` instead of a
role's name and six loose arguments.

**Not here: kinds of role.** A role's behaviour isn't made pluggable: there
is no `kind` setting, no registry of role kinds, and no field for one on
`Role`. `Role` and `resolveRoles()` alone make the room, and the PR that
builds a second behaviour adds what it needs. The likely first one is the bug
pool's run, handed one work item: "a builder's rules for that item alone"
(`rules.mjs`), which agent-runner#68's bug-pool prompt works around. That may
turn out to be an option to `choose()` (`only?: Ref`) rather than a new kind
of role. It is decided when it is built.

### Adapters: `lib/hosts/` and `lib/trackers/`

A tracker already has an interface (`WorkItemProvider`), a registry
(`PROVIDERS`), a setting (`tracker`, with `WORK_ITEMS` over it) and a
contract test (`providerContract`). A code host has none of these: GitHub is
`github.mjs`, and its client is what everything reads. The code host gets the
same four things, and both move into a directory each, interface beside
adapters:

```
lib/
  refs.ts           Key, Ref, RepoName
  client.ts         ClientReads, Client, ReadView, View, joinClient(): what functions read
  args.ts           inputs(), completion(): every flag the tools print and parse
  events.ts         EventLine, written by commands.ts, read by agent-runner
  hosts/
    types.ts        CodeHost, PullRequest, Review, CheckRun, CommitStatus
    index.ts        HOSTS, hostFromEnv(), reposFromEnv()
    github/
      client.ts     today's github.mjs: the CodeHost for GitHub
      apps.ts       GitHub App tokens and git credentials, from bots.mjs
      types.ts      GitHubPull and the REST shapes, never imported outside github/
  trackers/
    types.ts        WorkItemProvider, WorkItem, Stage, Priority
    index.ts        PROVIDERS, providerFromEnv(), workItems()
    linear/
      client.ts     today's linear.mjs
  roles/
    types.ts        Role, Roles
    index.ts        resolveRoles()
    role.ts         choose() and ready(): today's nextAcross() and readyCounts()
    tick.ts         Runner, Progress, and the loop: begin, advance, take, complete, end, run
  functions/
    types.ts, jobs.ts, index.ts, and one module per function, as now
```

```ts
// lib/hosts/index.ts
import type { CodeHost } from './types.ts';
import type { RepoName } from '../refs.ts';

/** The code hosts the tools can work in, by the name CODE_HOST picks (else the settings' `host`). */
export const HOSTS = {
  github: async (repo: RepoName, env: NodeJS.ProcessEnv) => (await import('./github/client.ts')).fromEnv(repo, env),
} satisfies Record<string, (repo: RepoName, env: NodeJS.ProcessEnv) => Promise<CodeHost>>;

export declare function hostFromEnv(repo: RepoName, env?: NodeJS.ProcessEnv): Promise<CodeHost>;
```

- **A new setting, `host`** (default `github`), with `CODE_HOST` over it, as
  `tracker` has `WORK_ITEMS`. With one host it changes nothing. It is kept
  because the two adapters then have the same shape, and it costs a line of
  settings. This is the one piece built ahead of need; unlike a role kind, it
  adds no field to an interface.
- **Each interface has a contract test** that every adapter must pass:
  `providerContract`, and a new `hostContract`. Each runs against a fake made
  from recorded responses. CI gets no token.
- **Credentials stay in the adapter.** GitHub App tokens, `bots.mjs
  git-setup` and `git-credential` are GitHub's, so they go in
  `hosts/github/apps.ts` and not on `CodeHost`. `bots.ts` stays a script at
  the top that calls into it.
- **The interfaces use the swarm's words where the code already does.** A
  host has pull requests, reviews, checks and commit statuses. A tracker has
  work items in stages. Where the code reads a GitHub name (`head.sha`,
  `pull_request`), the types keep it ("Code hosts" above) rather than renaming
  every rule.
- **Not in this work:** a second adapter of either kind, or anything
  GitHub-specific that the rules still assume beyond those field names (the
  `reviewed` commit status as the merge gate, branch protection's required
  checks). Each of those becomes a `CodeHost` method if a second host ever
  needs it.

## Follow-ups the types must not freeze

Each of these is something the agent carries today that deterministic code
could decide. None of them is this work. The types above are shaped so that
moving one changes one module:

| What the agent carries | Why it matters | Who could decide it | Where it moves, given these types |
| --- | --- | --- | --- |
| `--started=<time>` on every `more` | The tick's budget rests on a copied timestamp | The runner, which knows when the run began | `Progress.started` comes from the environment instead of `MORE` |
| `--wrote=<PRs>` | "Never review what this session wrote" is a merge guard | The tools, from this agent's commits since the tick began | `advance()` fills `Progress.wrote` itself |
| `AGENT_NAME`, typed as TICK.md says | It decides the lock label | The runner, which already sets `AGENT_ROLE` for this reason | `Runner.me` is read from the environment, which the runner sets |
| `finish` at the end of a tick | A lock stays until the sweep lets it lapse | The runner, when the run exits | The runner calls `end()` |
| `claim` after judging that a job fits | A job the agent forgets to claim is worked on with no lock, and another agent can take it | The tools, once the agent has said the job fits | The CLI's answer to `fit` becomes one command that calls `take()`, as `run()` already does |

Every row moves in one place, the loop ("The tick loop"). Each follow-up
changes how one field of `Runner` or `Progress` is filled, or which step the
runner or the CLI calls, and nothing that reads them. Each would
be its own work item, filed when it is taken up.

## Rollout

Each step is one PR, green on its own. No step changes which job a tick
takes. Step 2 changes one field a job prints (`focus`, "Jobs"), and step 7
changes how the tools find themselves.

1. **The move.** `tsconfig.json` with `strict: false`, the devDependencies
   and lockfile, the `typecheck` script, a `typecheck` step in `test.yml`
   (after `npm ci`), `engines`, the renames, the shims and `main`. The
   documents are rendered again. The tests pass unchanged apart from their
   import paths.
2. **The shared types, and the contract they make possible.** `refs.ts`,
   `config.ts`, `trackers/types.ts`, `client.ts`, `functions/types.ts`,
   `functions/jobs.ts` and `args.ts`, as sketched. Each function's module
   `satisfies` its own type, its candidates carry their `offer()`, and its
   offers stop writing `lock` and `claimed`. `focus` becomes a ref on every
   job. `complete` and `doneArgs` become a `Completion`, and `then` and `pass`
   come from `MORE`, with the round-trip test. The type files go in
   at their final paths. The code they type stays where it is until step 6. A
   second config, `tsconfig.strict.json`, checks the files typed so far with
   `strict` on; the rest stays lax until step 4, and `typecheck` runs both.
3. **The API types.** `hosts/types.ts` with `CodeHost`, Linear's types, and
   `events.ts` with the golden file. An agent-runner PR adds the Go test that
   decodes the file, the CI check against swarm main, and whatever the test
   finds `Event` and `report.Jobs` lack (today: `passed`, `verdict`,
   `handedTo`, `ui-review`), or lists them as ignored.
4. **Strict everywhere.** The rest of `lib/` and the scripts; `strict` on for
   the whole of `tsconfig.json`; the JSDoc typedefs that are now types are
   deleted. The test config's types tidied as far as they pay.
5. **Roles behind `Role`, and the tick loop with them.** `lib/roles/`. The
   engine's `nextAcross` and `readyCounts` move into it as `choose()` and
   `ready()`, and `nextIn` goes. `resolveRoles()` takes the environment and
   replaces `roleOf`, `roleFunctions`, `tickTimes`, `functionsInUse`,
   `gatesInUse`, `lockExpected` and `checkRoles`. `render.ts` reads
   `roles.default`. `lib/roles/tick.ts` holds the loop every role runs:
   `begin`, `advance`, `take`, `complete`, `end` and `run`, over
   `role.choose()` and `role.ready()`, with `Runner` and `Progress` in place
   of the loose arguments. Each step writes first and makes its views after,
   as `next` and `more` do today. `heartbeat()`, `mayContinue()`, `firstJob()` and
   `queueOf()` leave `tick.ts`. The heartbeat switch, `releaseMine()`,
   `after()` with the fit text, `doneBy()` and `chosenFrom()` leave
   `commands.ts`. `next`, `more`, `done` and `finish` in `run()` become one
   call each. The
   assertions in `agents.test.ts` on what a tick chooses stay unchanged:
   they are what says the move changed nothing.
6. **Adapters.** `github.ts` moves to `hosts/github/client.ts`, and
   `bots.ts`'s token code to `hosts/github/apps.ts`. `linear.ts` moves to
   `trackers/linear/client.ts`. Add the `host` setting, `HOSTS`,
   `hostFromEnv()` and `hostContract`. The `git mv`s are a commit of their own,
   as in step 1.
7. **Callers move to `.ts`.** Everything "Taking the shims out" lists in
   items 1 to 3. It is one PR here, one in agent-runner and one in couchy,
   then the chart upgrade. The shims start printing their line and marking
   `via`. agent-runner's PR also reads `via` into `report.Event` and counts
   it (`tick_shim_commands_total{shim}`).
8. **The shims become tombstones** once each row of the table in "Taking the
   shims out" has its evidence: for `agent.mjs` and `bots.mjs`, the counter
   flat for 14 days. The PR lists the evidence row by row. The tombstones are
   deleted 30 days after that.

   In the event the owner had the shims deleted outright, with no tombstones
   and no wait, right after step 7: a caller that still names a `.mjs` now
   fails with Node's own "Cannot find module".

Steps 5 and 6 don't depend on each other, and can go in either order or
at once. Each only needs step 4 before it.

AGENTS.md, README.md and the rendered documents say, in step 1, that the
tools are TypeScript run by Node, and that `npm run typecheck` needs `npm ci`
first. The paragraph in AGENTS.md about the `.mjs` scripts says the shims are
temporary and points here, until step 8.

## Testing

- `npm test` at every step, with the same count of tests passing as before
  the step, apart from those it adds.
- `npm run typecheck` in CI from step 1, with each step's strictness.
- New tests for the shims, in `test/entry.test.ts`:
  - every `*.mjs` at the top is a shim of the same form, and its `.ts`
    exports `main`;
  - `node agent.mjs roles` and `node agent.ts roles` both print the roles;
  - the `then` commands of `next --look` name the file that was run;
  - `git-setup` writes the name it was run by into git config (the test at
    `bots.test.mjs:130` keeps passing);
  - a copy made by `toolsFromMain()` runs;
  - `import.meta.main` is `true` for `node agent.ts` and `false` through
    the shim, on the CI Node and on 22.18.
- In step 2: the round-trip test over every `Inputs`; the contract test's
  check that every job a function offers is in its `jobs`; a job carries
  the `lock` its candidate had, and `claimed` exactly when `nextAcross` sets
  it today.
- In step 3: the golden file matches what `run()` writes, and agent-runner's
  Go test decodes every line with `DisallowUnknownFields`.
- In step 5: `resolveRoles()` fails as `checkRoles()` does today, for each of
  its tests; `Roles.get` finds a role by an alias; `Roles.default` is
  `general`; the documents render the same, byte for byte; the golden file
  doesn't change. `run()` with a fake agent drives each role through a whole
  tick and returns its event lines, which match the golden file. The tick
  works the job `next` claimed, passes one that doesn't fit, takes and works
  one that does, loses one claim to another agent, and ends with `finish`.
  `advance()` doesn't offer back an item whose lock it has just released (the
  views come after the releases). `complete()` on `acme/api#57` and on
  `acme/app#57` reaches different PRs. `more` with no `--started` still takes
  the locks off. `commands.ts` no longer imports `heartbeat`, `mayContinue`,
  `firstJob` or `releaseAll`.
- In step 6: `hostContract` and `providerContract` pass for GitHub and Linear
  against recorded responses; a `host` or `CODE_HOST` that names no host exits
  2 with the ones there are, as `WORK_ITEMS` does.
- In step 7: a handed-off copy fast-forwards a clean, stale clone and leaves a
  dirty one; `git-credential` through the shim rewrites the helper; a line
  through a shim carries `via`, and one run directly doesn't; agent-runner
  counts `via`.
- In step 8: each tombstone exits 2 with its message, and runs nothing.
- By hand, once, before step 1 merges: one general tick in agent-runner's
  sandbox, and one each in Codex's and Grok's, against the branch with
  `AGENT_NO_SYNC=1`.

## Risks

- **An old clone that nobody uses during the 14 days.** It meets the tombstone
  and fails with what to do. This is the one cost of taking the shims out, and
  why the tombstones stay for a month.
- **A deployment whose own chart values name `reviewed.mjs` or `sweep.mjs`.**
  Its CronJobs meet the tombstone in step 8. The step 7 chart upgrade checks
  the deployed values, not only the chart's defaults.
- **Merge conflicts with work in flight.** Step 1 renames every file in `lib/`
  and `test/`. It lands when no other swarm PR is open, or with each open one
  rebased right after; agents' PRs against this repository are few.
- **Node won't strip types from a file under `node_modules`**
  (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, tried on 22.23). Nothing
  installs the tools that way today. If something ever does, it has to run
  them from a clone or `git archive`'s copy.
- **Type stripping may not be marked stable in every Node this supports.**
  Read the stability note in Node's docs for 22.18 and 24 when step 1 lands.
  What it covers is erasable syntax only, which is all this uses, and
  `erasableSyntaxOnly` holds the code to it.

## Alternatives considered

- **JSDoc and `checkJs`, without renaming.** `tsc` checks the `.mjs` files as
  they are, with no shims and no Node minimum. It catches the same mistakes,
  but every type is written in comments, and the sketches above would be many
  lines of `@typedef` that read worse than the interfaces.
- **Compiling to JavaScript and committing the output.** No Node minimum,
  but two copies of every file, a build that must run before every commit,
  and a check that they agree. Type stripping makes it unnecessary.
- **`.mts` instead of `.ts`.** `package.json` already has `"type":
  "module"`, so `.ts` is ESM and the extension adds nothing.
- **Keeping the shims for good.** Eric decided against it. "Taking the shims
  out" is what that costs.

## Decisions

Eric's, on 2026-11-30.

1. **Node.** Codex's and Grok's sandboxes run Node 22.18 or later, so the
   minimum is 22.18 everywhere.
2. **The shims are temporary.** They come out in steps 7 and 8.
3. **The tests are checked, but not strict.**
4. **No `swarm/needs-human` on the migration's PRs.** It loosens no rule, and
   each step changes no behaviour (step 7's self-mending aside, which changes
   only how the tools find themselves).
5. **The tick loop moves behind `Role`, in step 5.** One loop for every role,
   in `lib/roles/tick.ts`. A role keeps only how it chooses a job.
6. **`focus` is the focused item's ref on every job.** `review` and
   `ui-review` stop printing `true`. It is the one change to what a job
   prints.
7. **Where a script lives says who runs it** (step 7). The top level is what
   agents run: `agent.ts`, `design.ts`, and `identity.ts`, which takes
   `bots`' sandbox commands (`env`, `git-setup`, `git-credential`). `jobs/`
   is what the chart and CI run: `sweep.ts`, `reviewed.ts`, `page.ts`.
   `scripts/` is what people run by hand: `bots.ts` (`create`, `list`,
   `export`, `check`, `token`) and `render.ts`. The shims stay at the top,
   by their old names, and run the file in its new place; `bots.mjs` runs
   `identity.ts` or `scripts/bots.ts` by the command it is given. Step 8's
   evidence for `bots.mjs` is then that TICK.md and agent-runner name
   `identity.ts`, and that no git config is left naming `bots.mjs`.
