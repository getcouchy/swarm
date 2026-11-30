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
- Any change to what a tick, the sweep or `reviewed.mjs` does.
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
`main`. Each `.ts` checks the Node version first, then calls `main` only when
it is run directly. Until every caller has moved, its `.mjs` stays as a
shim:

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
- **`main` replaces the path comparison.** A `.ts` run directly calls
  `main(process.argv.slice(2), { self: new URL(import.meta.url) })`; one
  imported by its shim or a test does nothing until it is called.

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
4. **Nothing runs a shim for 14 days.** From step 7, each shim prints one
   stderr line naming the `.ts` to run instead, and the event line of a
   command that came through a shim carries `"via": "agent.mjs"`.
   agent-runner's `Event` ignores fields it doesn't know, so the line changes
   nothing there. Step 8 waits until no event line has carried `via` for 14
   days.

Step 8 replaces each shim with a tombstone: a file that runs nothing, prints
which `.ts` to run (and, for `agent.mjs`, to update the clone: `git -C
../swarm pull`), and exits 2. A clone nobody used during the 14 days then
fails with an instruction, not a stack trace. The tombstones are deleted 30
days later.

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
parts marked `…` were stubbed. A sketch is checked, not just plausible.

### Names and references: `lib/refs.ts`

The code tells a work item from a pull request by the shape of its ref
(`isKey`), in dozens of places. Giving the two their own types makes each
call say which it takes.

```ts
/** owner/name. */
export type RepoName = `${string}/${string}`;

/** A work item's key: ABC-12, or a moved item's old key. The regex in isKey is the real check. */
export type Key = `${string}-${number}`;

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
  kind?: string;                   // a RoleKind's name ("Roles and adapters"): `ordered` when left out
  functions: string[];
  scope?: Scope;
  heartbeat?: boolean;
  tick?: Partial<TickTimes>;
  aliases?: string[];
}

/** A role's settings once checkRole() has filled in their defaults. Still names: resolveRoles() makes the Role (lib/roles/). */
export interface RoleConfig {
  kind: string;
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
  enableAutoMerge(pr: PullRequest, method?: MergeMethod): Promise<void>;
  disableAutoMerge(pr: PullRequest): Promise<void>;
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
client, and becomes `joinClient()` here.
Functions see only it, through a snapshot. Overloads let one method take
either ref and say what comes back for each.

```ts
import type { CodeHost, HostIssue, PullRequest } from './hosts/types.ts';
import type { Key, Ref } from './refs.ts';
import type { WorkItem, WorkItemProvider, WorkItems } from './trackers/types.ts';

/** An item the rules read: a work item, or the host's issue or pull request. */
export type Issue = WorkItem | HostIssue;

export interface Client extends Omit<CodeHost, 'issue' | 'addLabel' | 'removeLabel' | 'comments' | 'comment' | 'editComment' | 'events' | 'editIssue' | 'labelled'> {
  readonly items: WorkItems;
  issue(ref: Key): Promise<WorkItem | null>;
  issue(ref: number): Promise<HostIssue>;
  addLabel(ref: Ref, name: string): Promise<void>;
  removeLabel(ref: Ref, name: string): Promise<void>;
  comment(ref: Ref, body: string): Promise<unknown>;
  openIssues(labels?: string[]): Promise<WorkItem[]>;
  labelled(label: string): Promise<HostIssue[]>;   // the host's PRs only: the swarm's issues are work items
  blockers(item: Issue): Promise<Issue[]>;
  // … the rest of tracker()'s methods, each typed by the provider method it forwards to.
  workItemsRateLimitRemaining(): number | null;
  workItemsComplexityRemaining(): number | null;
}

/** A snapshot of a client (snapshot.ts): its reads remembered for one command. */
export type View = Client & {
  readonly client: Client;
  fresh(): View;
};

export declare function snapshot(gh: Client | View, seed?: { openIssues?: WorkItem[]; openPulls?: PullRequest[] }): View;

/** tracker() today: one client from a repository's host and its tracker. */
export declare function joinClient(host: CodeHost, provider: WorkItemProvider): Client;
```

`View` is a `Client` with two more fields, so a function can't tell whether
it is reading a snapshot. That is the point of a snapshot: every read the
function makes is answered the same way, from memory or not.

### Functions: `lib/functions/types.ts`

From #59's typedefs. The change that matters is that the types now say what
the typedefs could only describe. `read` was `object`, so nothing checked
that what `candidates()` reads is what `offer()` expects; now it is a type
parameter. Also, a candidate that can't be taken is a different type from one
that can, and only one that can reaches `offer()`.

```ts
import type { Scope } from '../config.ts';
import type { PullRequest, Review } from '../hosts/types.ts';
import type { Client, Issue, View } from '../client.ts';
import type { Key, Ref, RepoName } from '../refs.ts';
import type { Stage } from '../trackers/types.ts';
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

/** Something a function can act on now. `R` is what candidates() read that offer() needs. */
export interface Takeable<R> extends CandidateBase {
  why: null;
  weight?: number;                 // against other repositories' first candidates: higher first
  lock?: Ref;                      // what the engine locks before offering it, when the function locks
  mine?: boolean;                  // my lock is on it already
  read: R;
}

/** Something it can't, and why: `next` lists it as skipped. */
export interface Skipped extends CandidateBase {
  why: string;
}

export type Candidate<R> = Takeable<R> | Skipped;
export const takeable = <R>(c: Candidate<R>): c is Takeable<R> => c.why === null;

/** Any function, whatever its R: R stays inside it, since the engine passes candidates() straight to its offer(). */
export type AnyFunction = SwarmFunction<any, Offer>;

/** One part of the `reviewed` status. */
export interface Gate { state: 'success' | 'pending' | 'failure'; description: string }

/** The sweep's limits, as sweep() takes them: `claim` in minutes, the rest in hours. Not the settings' names (`claimMinutes`…). */
export interface Limits { claim: number; ready: number; review: number; fix: number; hold: number; heartbeat: number }

/** What a command prints. `released` is what it took the agent's lock off. */
export type CommandOutput = { released?: Ref[] } & Record<string, unknown>;

export interface CommandCtx { client: Client; me: string }

export interface FunctionCommand {
  usage: `${string} ${string}`;    // starts with its name
  run(args: string[], ctx: CommandCtx): Promise<CommandOutput>;
  handsTo?: FunctionName;
}

/** A line of the sweep's Agent desk. `key` tells one line from another across runs (`review:57`). */
export interface DeskLine {
  section: string;
  key: string;
  line: string;
  number?: Ref;
  agent?: string;
  since?: string;
}

/**
 * One kind of work. `R` is what its candidates carry for offer(); `J` the jobs it hands out.
 * A function's module is `export default { … } satisfies SwarmFunction<…>`, so its own R and J are checked.
 */
export interface SwarmFunction<R = unknown, J extends Offer = Offer> {
  name: FunctionName;
  summary: string;
  jobs: readonly J['job'][];       // the kinds of job it hands out: no kind it can't
  on: 'pull' | 'item';
  locks: boolean;
  passable: boolean;
  queues?: boolean;
  holds?: readonly Stage[];
  wants?(item: Issue): boolean;
  candidates(view: View, ctx: Ctx): Promise<Candidate<R>[]>;
  offer(c: Takeable<R>, view: View, ctx: Ctx): Promise<J>;
  idle?(ctx: Ctx): string;
  gate?(pr: PullRequest, reviews: Review[]): Gate | null;
  complete?(ref: Ref, args: string[], ctx: CommandCtx): Promise<CommandOutput>;
  doneArgs?: string;
  tend?(view: View, ctx: { now: number; limits: Limits }): Promise<string[]>;
  commands?: Record<string, FunctionCommand>;
  overdue?(view: View, ctx: { now: number; limits: Limits; released?: ReadonlySet<Ref> }): Promise<DeskLine[]>;
}
```

Every function lives in one registry, whatever its `R` and `J`. The engine
always calls a function's `candidates()` and its `offer()` together, so `R`
never leaves the function, and the registry can hold each one as
`SwarmFunction<any>`:

```ts
// lib/functions/index.ts
import type { AnyFunction, FunctionName } from './types.ts';

export const FUNCTIONS = {
  fix, 'auto-merge': autoMerge, review, resume, start, breakdown, 'tech-design': techDesign, 'ui-review': uiReview,
} satisfies Record<FunctionName, AnyFunction>;
```

`satisfies Record<FunctionName, …>` replaces half of `assertFunction()`.
Leaving a function out of the registry, or naming one twice, no longer
compiles. `assertFunction()` stays for what types can't say: that a name
matches its pattern, that `templates/functions/<name>.md` exists, and that a
command's `usage` starts with its name. `isFunctionName(name): name is
FunctionName` is the one place a role's names from the settings become
`FunctionName`s.

`satisfies` on each function's module is what makes `R` and `J` real:

```ts
// lib/functions/review.ts
export default {
  name: 'review',
  jobs: ['review'],
  async candidates(view, ctx) { /* … */ return [{ ref: pr.number, why: null, focus, read: { pr } }]; },
  async offer({ focus, read: { pr } }) {       // `pr` is a PullRequest here, not an object
    return { job: 'review', pull: pr.number, title: pr.title, ...(focus != null ? { focus: true } : {}) };
  },
  // …
} satisfies SwarmFunction<{ pr: PullRequest }, ReviewOffer>;
```

### Jobs: `lib/functions/jobs.ts`

What `offer()` returns is an `Offer`. The engine adds the fields every job has
and hands the agent a `Job`. Every `Offer` is a case of one union, told apart
by `job`, so code that reads a job (`after()` in `commands.ts`, the event
line) can only read the fields that kind of job has.

```ts
import type { Key, Ref, RepoName } from '../refs.ts';
import type { FunctionName } from './types.ts';

interface OnPull { pull: number; title: string }
interface OnItem { issue: Key; title: string }

export interface FixOffer extends OnPull { job: 'fix'; reasons: string[] }
export interface ReviewOffer extends OnPull { job: 'review'; focus?: true; reviewOnly?: true; how?: string }
export interface MergeOffer extends OnPull { job: 'merge' | 'hold' }
export interface ImplementOffer extends OnItem { job: 'implement'; focus?: true; resumed?: true }
export interface BreakdownOffer extends OnItem { job: 'task-breakdown' }
export interface UiReviewOffer extends OnPull { job: 'ui-review' }

export type Offer = FixOffer | ReviewOffer | MergeOffer | ImplementOffer | BreakdownOffer | UiReviewOffer;

/** A job as `next` and `more` print it. */
export type Job = Offer & {
  function: FunctionName;
  repo: RepoName;
  lock?: Ref;
  then: string;        // `node <entry> more …`
  pass?: string;       // when the function is passable
  done?: string;       // when the function has complete()
};
```

The fields each offer carries beyond `job`, `pull`/`issue` and `title` are
read off each `offer()` in step 2. The ones above are those seen so far.

### Event lines: `lib/events.ts`

This is agent-runner's `report.Event` (`internal/report/events.go`, version
1) from the other side. The type's comment names that file, and a field
changes in both in the same pair of PRs. There are two kinds of line, told
apart by `cmd`: a timing line (`start`, `end`, from `timing.ts`) and a
command's line.

```ts
import type { Key, Ref, RepoName } from './refs.ts';
import type { FunctionName } from './functions/types.ts';
import type { Offer } from './functions/jobs.ts';

/** An item as a line names it: agent-runner's report.Item. */
export interface EventItem {
  repo: RepoName;
  number: number | Key;
  type: 'issue' | 'pull';
  key?: Key;
  title?: string;
  workItem?: Key;        // a PR's: the key its body closes or is part of
  pulls?: number[];      // a work item's: its open PRs
}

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
  skipped?: { issue: Ref; why: string }[];         // as engine's skippedOf() writes it
  queue?: { size: number; items: EventItem[] };   // first QUEUE_KEPT (20) of the items the role could start
  rank?: number | null;                            // where the job stood in `queue`, 1 first
  ready?: Partial<Record<FunctionName, number>>;   // candidates each of the role's functions could take
  swarm?: string;                                  // the tools' commit, twelve digits
  via?: string;                                    // the shim the command came through: step 7 to step 8 only
  rateLimitRemaining: number | null;
  trackerComplexityRemaining?: number;
}

export type EventLine = TimingLine | CommandLine;
```

On agent-runner's side, `Number` is an `int`, so `number: number | Key`
assumes the runner reads a work item's `number` from the line's `key` and not
from `number`. That assumption is checked against `events.go` in step 3. If it
doesn't hold, `EventItem.number` becomes `number`, and the swarm stops writing
a key there.

## Roles and adapters behind interfaces

The sketches above type the code as it is. Two seams are worth more than
types. A role is data that the code looks up by name, and nothing defines
what a role does. GitHub and Linear are each one module that the rest of the
code calls directly. This section makes both into interfaces, with today's
behaviour as their only implementations. No second kind of role, code host or
tracker is built here. The point is that adding one becomes a new module
behind an interface, not a search for every `role === 'general'`.

### Roles: `lib/roles/`

**What a role is today.** It is a role's settings, looked up by name in each
place that needs it:

- `nextIn`, `nextAcross` and `readyCounts` each call
  `roleFunctions(role)`, and so does `chosenFrom` through them. That is three
  or more lookups per command.
- `tickTimes(role)` merges its `tick`.
- `commands.mjs` reads `config.roles[role]?.heartbeat`.
- `render.mjs` knows `general` by name, for its section ("Your tick") and its
  prompt ("run your tick").
- `roleOf()` turns `undefined` into `general`.
- `checkRoles()` and `functionsInUse()` walk the settings again to check
  them.

How a role picks its next job lives in the engine: each function in order,
the best of each repository's first candidate. Every role picks the same way,
because there is no way for one not to.

**The interface.** A `Role` is resolved once, when `agent.ts` reads
`AGENT_ROLE`, and passed whole to everything that used its name:

```ts
// lib/roles/types.ts
import type { Scope, TickTimes } from '../config.ts';
import type { View } from '../client.ts';
import type { AnyFunction, FunctionName, Skipped } from '../functions/types.ts';
import type { Job } from '../functions/jobs.ts';
import type { RepoName } from '../refs.ts';

export interface NextOptions {
  me: string;
  can: ReadonlySet<string>;
  doClaim: boolean;                                  // false: only look (`next --look`)
  wrote: ReadonlyMap<RepoName, ReadonlySet<number>>;
  skip: ReadonlySet<string>;
  onClaim?(repo: RepoName, job: Job): void;
}

export type Idle = { job: 'none'; why: string; skipped: Skipped[]; unreadable?: Record<RepoName, string> };

export interface Role {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly kind: string;                             // the RoleKind that made it: `ordered`
  readonly functions: readonly AnyFunction[];        // resolved: no name left to look up
  readonly scope: Scope;
  readonly heartbeat: boolean;
  readonly tick: TickTimes;                          // its own over the settings'; the environment's win in agent.ts
  /** How PROTOCOL.md and TICK.md name it: "Your tick" and "run your tick" for general, "Builder ticks"… */
  readonly words: { section: string; prompt: string };

  /** The job its tick does next across the repositories, the home one first. */
  next(views: readonly View[], opts: NextOptions): Promise<Job | Idle>;
  /** How many candidates each of its functions could take now: an event line's `ready`. */
  ready(views: readonly View[], opts: Omit<NextOptions, 'doClaim' | 'onClaim'> & { except?: { repo: RepoName; refs: unknown[] } }): Promise<Partial<Record<FunctionName, number>>>;
}

/** Every role the settings define, resolved and checked once. */
export interface Roles {
  get(nameOrAlias: string | undefined): Role | null;   // undefined: general
  all(): readonly Role[];
  functionsInUse(): readonly AnyFunction[];            // what the sweep asks what is overdue
  gates(): readonly NonNullable<AnyFunction['gate']>[];
}

/** How a role's settings become a Role. Code, like the functions: a PR can't add one through the settings. */
export interface RoleKind {
  name: string;
  make(name: string, settings: import('../config.ts').RoleConfig, functions: typeof import('../functions/index.ts').FUNCTIONS): Role;
}
```

```ts
// lib/roles/index.ts
import type { SwarmConfig } from '../config.ts';
import type { RoleKind, Roles } from './types.ts';
import { ordered } from './ordered.ts';

export const ROLE_KINDS = { ordered } satisfies Record<string, RoleKind>;

/** Throws what checkRoles() throws today: a function that isn't one, an alias used twice, keptBy disagreeing. */
export declare function resolveRoles(cfg: SwarmConfig): Roles;
```

`ordered` is today's engine. Its `next()` is `nextAcross()`'s body and its
`ready()` is `readyCounts()`'s, moved into the role. A role's settings gain an
optional `kind`, `ordered` by default, so `swarm.config.json` needs no change.

**What goes away.** `roleOf`, `roleFunctions`, `tickTimes`,
`functionsInUse`, `gatesInUse` and `checkRoles` become methods of `Roles` or
`Role`, or are done once by `resolveRoles()`. `run()` in `commands.ts` takes
`role: Role` instead of a name. `render.ts` reads `role.words` instead of
testing for `general`.

**What it opens.** A run handed one work item, the bug pool's, is "not a role
yet: it is a builder's rules for that item alone" (`rules.mjs`).
agent-runner#68's bug-pool prompt carries a workaround "until pointed runs
give the pool a role of its own". A `pointed` kind would be that role: its
`next()` offers only the one item, through the functions its settings name.
It is a sketch here, not part of this work:

```ts
// lib/roles/pointed.ts: an example of a second kind, not built in this work.
export const pointed: RoleKind = {
  name: 'pointed',
  make(name, settings, functions) {
    const base = ordered.make(name, settings, functions);
    return { ...base, kind: 'pointed', async next(views, opts) { /* only AGENT_ITEM, through base's functions */ } };
  },
};
```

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
  client.ts         Client, View, joinClient(): what functions read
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
    types.ts, index.ts, ordered.ts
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
  `tracker` has `WORK_ITEMS`. With one host it changes nothing, but it is
  where a second one would be chosen.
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

## Rollout

Each step is one PR, green on its own. Nothing changes what a tick does until
step 7, and that step changes only how the tools find themselves.

1. **The move.** `tsconfig.json` with `strict: false`, the devDependencies
   and lockfile, the `typecheck` script, a `typecheck` step in `test.yml`
   (after `npm ci`), `engines`, the renames, the shims and `main`. The
   documents are rendered again. The tests pass unchanged apart from their
   import paths.
2. **The shared types.** `refs.ts`, `config.ts`, `trackers/types.ts`,
   `client.ts`, `functions/types.ts` and `functions/jobs.ts`, as sketched,
   and each function's module `satisfies` its own type. The type files go in
   at their final paths. The code they type stays where it is until step 6. A
   second config, `tsconfig.strict.json`, checks the files typed so far with
   `strict` on; the rest stays lax until step 4, and `typecheck` runs both.
3. **The API types.** `hosts/types.ts` with `CodeHost`, Linear's types, and
   `events.ts`, the last checked against `events.go`.
4. **Strict everywhere.** The rest of `lib/` and the scripts; `strict` on for
   the whole of `tsconfig.json`; the JSDoc typedefs that are now types are
   deleted. The test config's types tidied as far as they pay.
5. **Roles behind `Role`.** `lib/roles/` with the `ordered` kind; the
   engine's `nextAcross` and `readyCounts` move into it; `resolveRoles()`
   replaces `roleOf`, `roleFunctions`, `tickTimes`, `functionsInUse`,
   `gatesInUse` and `checkRoles`; `run()` and `render.ts` take a `Role`. The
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
   `via`.
8. **The shims become tombstones**, 14 days after the last line with `via`.
   They are deleted 30 days after that.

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
  - a copy made by `toolsFromMain()` runs.
- In step 5: `resolveRoles()` fails as `checkRoles()` does today, for each of
  its tests; `Roles.get` finds a role by an alias, and `undefined` finds
  `general`; the documents render the same, byte for byte.
- In step 6: `hostContract` and `providerContract` pass for GitHub and Linear
  against recorded responses; a `host` or `CODE_HOST` that names no host exits
  2 with the ones there are, as `WORK_ITEMS` does.
- In step 7: a handed-off copy fast-forwards a clean, stale clone and leaves a
  dirty one; `git-credential` through the shim rewrites the helper; a line
  through a shim carries `via`, and one run directly doesn't.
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
