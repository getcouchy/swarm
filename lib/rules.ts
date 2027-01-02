// The rules of the multi-provider agent protocol (see PROTOCOL.md), as pure
// functions over the shapes the clients return: GitHub's REST shapes for pull
// requests, and work items shaped like issues (lib/trackers/), so agent.ts
// (an agent's tick) and jobs/sweep.ts (the regular check) decide the same way. No
// network here.
//
// The names and numbers the rules use (the labels, the base branch, whose bot
// counts as an agent) are the deployment's, from config.ts.

import { config } from './config.ts';
import type { LabelKey } from './settings.ts';
import { KEY_RE, closingIssues, refsIn, unlinked } from './refs.ts';
import type { Gate } from './functions/types.ts';
import { isProjectBranch } from './projects.ts';

export { closingIssues };

/** A label as the host and the trackers give it, or by name alone. */
export type LabelLike = string | { name: string };
/** A ref as the rules read one: a work item's key, a PR's number, or a moved item's old name. */
type AnyRef = number | string;

/**
 * What the rules read of a work item, an issue or a pull request. Each rule takes only the
 * fields it reads, so anything that has them will do: a WorkItem, a HostIssue, a PullRequest,
 * or a test's fake.
 */
export interface Item {
  number: AnyRef;
  labels?: LabelLike[];
  key?: string;
  id?: string;
  title?: string;
  body?: string | null;
  stage?: string;
  state?: string;
  aliases?: AnyRef[];
  parent?: string | null;
  priority?: string;
  repo?: string;
  user?: { login: string; type?: string } | null;
  pull_request?: unknown;
}
/** What the rules read of a pull request. */
export interface Pull extends Omit<Item, 'number'> {
  number: number;
  draft?: boolean;
  base?: { ref: string };
  auto_merge?: unknown;
}
/**
 * What they read of a review. `trusted`: an author vouched for some other way (a person the tests name).
 * `commit_id`: the commit it was given on, which a comment has none of. `outdated`: the pull request has
 * changed since it was given (outdated.ts sets it, on an `ok` alone).
 */
export interface ReviewLike { body?: string | null; state?: string; submitted_at: string; user?: { login: string; type?: string } | null; trusted?: boolean; commit_id?: string | null; outdated?: boolean }
/** What they read of a check run. */
export interface CheckLike { name: string; conclusion: string | null; status?: string; started_at?: string | null; id?: number }
/** What a PR's state rests on besides the PR. */
export interface PullFacts { reviews?: ReviewLike[]; checks?: CheckLike[]; pushedAt?: string | null; gated?: boolean }
/** Something a description says blocks it: a work item by key, or an issue by number in a repository. */
export interface Blocker { key?: string; repo?: string | null; number?: number }
type Labelled = { labels?: LabelLike[] };

const { label } = config;

// A work item is ready to take in Todo or In Progress, the `unstarted` and
// `started` stages. In Progress with nobody on it and no PR open is
// work an agent let go of; Backlog is not ready yet, and Needs Human waits on
// a person (`needs-human`, the work item's side of the swarm/needs-human label).
export const READY_STAGES = ['unstarted', 'started'] as const;
// Every label the agents' protocol owns is under one namespace (`swarm/`
// unless the deployment says otherwise), so a person reading an issue's labels
// can tell them from the product's. The comments below call each by its
// default name.
export const NS = config.labels.namespace;
export const NEEDS_HUMAN = label.needsHuman;
export const HOLD = label.hold;
export const REVIEWED = config.review.status;
export const FOCUS = label.focus;
export const QA = label.qa;
export const BLOCKED = label.blocked;
// The owner asks a pm tick to make a work item buildable
// (`swarm/task-breakdown`) or to design it as well (design); the tick takes
// either off when it is done.
export const TASK_BREAKDOWN = label.taskBreakdown;
export const DESIGN = label.design;
// The owner asks an architect tick for a feature's technical design
// (ARCHITECT.md): how a merged spec is built, and its proposed issue sequence.
// The label stays on when it is done: the state says so (Review while the
// design's PR waits for the owner, Done once it merges).
export const TECH_DESIGN = label.techDesign;
export const CONFLICT = config.labels.conflict;
export const DESK = label.desk;
export const AGENT_PREFIX = label.agent;
export const NEEDS_PREFIX = label.needs;
export const SWARM_PR = label.pr;
export const HANDS_OFF = label.handsOff;
export const REVIEW_ONLY = label.reviewOnly;
// What a ui-review found beyond the item's own checks, filed straight to the sprint (PROTOCOL.md, "UI ticks").
export const QA_FEEDBACK = label.qaFeedback;
/** A finished project whose acceptance checklist has to be written (validation.ts). */
export const VALIDATION = label.validation;
/** The branch pull requests merge into, and whose rules gate them. */
export const BASE_BRANCH = config.baseBranch;
/** How auto-merge merges: squash, merge or rebase. */
export const MERGE_METHOD = config.merge.method;

/** Whether a work item is in a state an agent may take it from. */
export const isReady = (item: Item) => (READY_STAGES as readonly string[]).includes(item.stage ?? '');

/** How a line names an item: `ABC-12` for a work item, `#57` for a pull request. */
export const refText = (ref: AnyRef) => (typeof ref === 'number' ? `#${ref}` : String(ref));

/** Every reference that names an item: its own, and the GitHub issue a work item was copied from. */
export const refsOf = (item: Pick<Item, 'number' | 'aliases'>): AnyRef[] => [item.number, ...(item.aliases ?? [])];

// The names these labels had before (the deployment's `labels.aliases`: an
// old name, or an old prefix ending in a slash, and the label it is now). They
// are still read everywhere (labelNames turns them into today's), so an issue
// an agent labelled from an old checkout or from memory is understood until
// the sweep renames it; nothing writes them any more.
const aliases = Object.entries<string>(config.labels.aliases);
const OLD_EXACT: Record<string, string> = Object.fromEntries(aliases.filter(([old]) => !old.endsWith('/')).map(([old, key]) => [old, label[key as LabelKey]]));
const OLD_PREFIX: [string, string][] = aliases.filter(([old]) => old.endsWith('/')).map(([old, key]) => [old, label[key as LabelKey]]);

/** Today's name for a label, whichever name it was given under. */
export function canonical(name: string): string {
  if (OLD_EXACT[name]) return OLD_EXACT[name];
  const hit = OLD_PREFIX.find(([old]) => name.startsWith(old));
  return hit ? hit[1] + name.slice(hit[0].length) : name;
}

/** The name a swarm label had before the namespace, or null. */
export function oldName(name: string): string | null {
  const exact = Object.entries(OLD_EXACT).find(([, now]) => now === name);
  if (exact) return exact[0];
  const hit = OLD_PREFIX.find(([, now]) => name.startsWith(now));
  return hit ? hit[0] + name.slice(hit[1].length) : null;
}

const HOUR = 3_600_000;

export const labelNames = (item: Labelled): string[] => (item.labels ?? []).map((l) => canonical(typeof l === 'string' ? l : l.name));

/**
 * The agents working on an item right now, from its swarm/agent/<name>
 * labels, sorted. The label is a lock on work in progress, not ownership: an
 * agent puts it on when it starts a job and takes it off when its tick ends,
 * and whoever ticks next may carry the work on.
 */
export function providers(item: Labelled): string[] {
  // A set: an item can carry a claim under its old name and today's at once.
  return [...new Set(labelNames(item).filter((n) => n.startsWith(AGENT_PREFIX)).map((n) => n.slice(AGENT_PREFIX.length)))].sort();
}

/**
 * The owner's "leave this to me": `swarm/hands-off` on an issue or a PR takes
 * it out of the agents' hands altogether, for as long as the label is on. No
 * agent starts, fixes, continues, reviews or merges it, and nothing lapses.
 */
export const handsOff = (item: Labelled) => labelNames(item).includes(HANDS_OFF);

/**
 * A PR its author keeps but wants the swarm to review: `swarm/review-only`.
 * Agents review it and give a verdict, and the `reviewed` gate holds it to
 * that verdict, but nobody fixes, continues or sets it to merge: its author
 * does. It wins over `swarm/pr` when a PR carries both, and `swarm/hands-off`
 * wins over it.
 */
export const isReviewOnly = (pr: Labelled) => !handsOff(pr) && labelNames(pr).includes(REVIEW_ONLY);

/**
 * Whether a PR is the swarm's: it carries `swarm/pr`, which stays for the
 * PR's life, or an agent is on it now, and it isn't review-only. Everything
 * else is a person's PR: no agent fixes or merges it, and unless it is
 * review-only no agent reviews it and the `reviewed` gate lets it through.
 */
export const isSwarmPull = (pr: Labelled) => !handsOff(pr) && !isReviewOnly(pr) && (labelNames(pr).includes(SWARM_PR) || providers(pr).length > 0);

/**
 * Whether a PR was opened by one of the deployment's known bots: an agent's, or
 * the swarm's own app where its name reads as one (`bots.own`). The app is no
 * agent, but what it opens still waits for an independent review.
 */
export const isBotPull = (pr: Pick<Pull, 'user'>) => Boolean(botFromLogin(pr.user?.login));

/**
 * Whether agents review a PR (and the `reviewed` gate holds it): the swarm's
 * own, a person's marked `swarm/review-only`, or a non-draft PR opened by one
 * of the deployment's known bots (unless `swarm/hands-off`).
 */
export const isReviewable = (pr: Labelled & Pick<Pull, 'user' | 'draft'>) =>
  isSwarmPull(pr) || isReviewOnly(pr) || (!handsOff(pr) && !pr.draft && isBotPull(pr));

/** Whether `me` may start work on an item: nobody else is on it now. */
export const freeFor = (item: Labelled, me: string) => providers(item).every((p) => p === me);

/**
 * Who keeps an item two providers labelled at once. Adding a label is not
 * atomic, so both adds succeed; the alphabetically first provider keeps it and
 * the other removes its label. The rule needs no timestamps, so an agent with
 * nothing but "read the labels" can follow it by hand.
 */
export const claimWinner = (item: Labelled) => providers(item)[0] ?? null;

export const isValidProvider = (p: string | null | undefined): p is string => /^[a-z0-9][a-z0-9-]*$/.test(p ?? '');


/**
 * The items a description says block it, in prose ("Blocked by: ABC-40,
 * #641", "Part of #901. Blocked by #902. Blocks #906.", "Blocked by
 * acme/api#5"). Returns [{ key }] for work items and
 * [{ repo: 'owner/name' or null for this repo, number }] for GitHub issues.
 */
export function bodyBlockers(body: string | null | undefined): Blocker[] {
  const out = new Map<string, Blocker>();
  for (const m of (body ?? '').matchAll(/blocked by:?([^\n]*)/gi)) {
    // The sentence ends at a full stop or at "Blocks", which lists the other direction.
    const sentence = m[1]!.split(/\.(?:\s|$)|\bblocks\b/i)[0]!;
    for (const ref of sentence.matchAll(new RegExp(String.raw`(?:([\w.-]+\/[\w.-]+))?#(\d+)|\b(${KEY_RE})\b`, 'g'))) {
      if (ref[3]) out.set(ref[3], { key: ref[3] });
      else out.set(`${ref[1] ?? ''}#${ref[2]}`, { repo: ref[1] ?? null, number: Number(ref[2]) });
    }
  }
  return [...out.values()];
}

// Labels that say a work item changes what people see and use, and those that
// say it doesn't: the deployment's `qa.labels` and `qa.skipLabels`, which are
// the product's own (`platform/web`, `area/api`). needsQA reads them.
const UI_LABELS = config.qa.labels;
const BACKEND_LABELS = config.qa.skipLabels;

/**
 * Whether a work item goes to Review, for the owner to walk its acceptance
 * criteria, once the PR that closes it merges, rather than straight to Done:
 * it carries `swarm/qa`, a label that says it touches what people use, or no
 * label that says it is backend work only. A part of an item being built
 * (`open`, the open items, has its parent) goes there only with `swarm/qa`: the
 * owner walks the whole, not each part. An agent may add `swarm/qa`; nothing
 * takes an item out of Review but the owner, and a ui-review that fails it.
 */
export function needsQA(item: Labelled & Pick<Item, 'parent'>, open: Item[] = []) {
  const names = labelNames(item);
  if (splitFrom(item, open)) return names.includes(QA);
  return names.includes(QA) || names.some((n) => UI_LABELS.includes(n)) || !names.some((n) => BACKEND_LABELS.includes(n));
}

// A ui-review walks merged work in a browser and leaves a verdict on the work
// item (docs/specs/2026-11-30-ui-review-after-merge.md): a comment that ends
// with its marker, and a label in the settings' `uiReview.verdicts` group,
// which is what the tools read, since it costs no request.
export const UI_VERDICTS = ['pass', 'partial', 'fail', 'not-judged'] as const;
/** The label that carries a ui-review's verdict on a work item: `qa-verdict/pass`. */
export const uiVerdictLabel = (verdict: string) => `${config.uiReview.verdicts}/${verdict}`;
/** The verdict labels a work item carries: one, unless a person added a second by hand. */
export const uiVerdictLabels = (item: Labelled) => labelNames(item).filter((n) => UI_VERDICTS.some((v) => n === uiVerdictLabel(v)));
/**
 * The verdict that stands on a work item in Review: `pass`, `partial` or
 * `not-judged`, or null. A `fail` never stands there: it sent the item back to
 * Todo, so one still on an item in Review is from before its fix merged. The
 * sweep takes a verdict's label off when another pull request for the item
 * merges, so a label describes what is on the base branch.
 */
export const uiVerdict = (item: Labelled) => UI_VERDICTS.find((v) => v !== 'fail' && uiVerdictLabels(item).includes(uiVerdictLabel(v))) ?? null;
/**
 * Whether a work item is merged work that waits for a ui-review: in Review,
 * with no verdict standing, and not a design waiting there for the owner's
 * merge (requestKind, below), nor one the owner keeps (`swarm/hands-off`).
 */
export const waitsForUiReview = (item: Item) => item.stage === 'qa' && !requestKind(item) && !handsOff(item) && !uiVerdict(item);

// `<!-- agent: claude-ui-1 ui-review: pass at 1a2b3c4 -->`: the verdict, and the commit that was walked.
const UI_MARKER = /<!--\s*agent:\s*([a-z0-9-]+)\s+ui-review:\s*(pass|partial|fail|not-judged)\s+at\s+([0-9a-f]{7,40})\s*-->\s*$/;
/** The marker a ui-review's comment on a work item ends with. */
export const uiVerdictMarker = (me: string, verdict: string, at: string) => `<!-- agent: ${me} ui-review: ${verdict} at ${at} -->`;
/** What the marker `body` ends with says: { agent, verdict, at }, or null with none. One quoted further up is no verdict. */
export function uiVerdictIn(body: string | null | undefined) {
  const m = UI_MARKER.exec(body ?? '');
  return m ? { agent: m[1]!, verdict: m[2]!, at: m[3]! } : null;
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
/** The tracker's priority as a rank, urgent first; an item without one ranks with `none`. */
export const priorityRank = (item: { priority?: string }): number => PRIORITY_RANK[item.priority ?? 'none'] ?? 4;

/**
 * Which open items each open item blocks, from the "Blocked by" lines of
 * their descriptions: Map from an item's number to the Set of numbers waiting
 * on it. Read from the bodies already in hand, so it costs no request; the tracker's
 * relations are added per item by the caller (`downstream`'s `extra`).
 */
export function blockGraph(issues: Item[]): Map<AnyRef, Set<AnyRef>> {
  const byRef = new Map<AnyRef, Item>(issues.flatMap((i) => refsOf(i).map((r): [AnyRef, Item] => [r, i])));
  const resolve = (b: Blocker) => byRef.get(b.key ?? (b.repo ? `${b.repo}#${b.number}` : b.number!)); // bodyBlockers gives a key, or a number
  const blocks = new Map<AnyRef, Set<AnyRef>>();
  for (const issue of issues) {
    for (const ref of bodyBlockers(issue.body)) {
      const blocker = resolve(ref);
      if (!blocker || blocker.number === issue.number) continue;
      if (!blocks.has(blocker.number)) blocks.set(blocker.number, new Set());
      blocks.get(blocker.number)!.add(issue.number);
    }
  }
  return blocks;
}

/** Every item waiting on `number`, directly or further down the chain, as a Set; `extra` adds direct ones. */
export function downstream(blocks: Map<AnyRef, Set<AnyRef>>, number: AnyRef, extra: AnyRef[] = []): Set<AnyRef> {
  const seen = new Set<AnyRef>();
  const todo = [...(blocks.get(number) ?? []), ...extra];
  while (todo.length) {
    const n = todo.pop()!;
    if (seen.has(n) || n === number) continue;
    seen.add(n);
    todo.push(...(blocks.get(n) ?? []));
  }
  return seen;
}

/** What a PR body says it is part of ("Part of ABC-12", "part of #763 (part 2 of 3)"). */
export function partOfIssues(body: string | null | undefined): AnyRef[] {
  return [...unlinked(body).matchAll(new RegExp(String.raw`\bpart of (#\d+|${KEY_RE})`, 'gi'))].map((m) => refsIn(m[1]!)[0]).filter((r): r is AnyRef => r != null);
}

/** The work item a pull request is for: the first its body closes, else the first it is part of; null when it names none. */
export const workItemOf = (body: string | null | undefined): AnyRef | null => closingIssues(body)[0] ?? partOfIssues(body)[0] ?? null;

/**
 * reference -> open PRs for it: those whose body closes it, or says it is
 * part of it (a large item lands as several "Part of" PRs). While one is open
 * the item is in progress there, and is not offered as new work.
 */
export function linkedPulls<P extends { number: number; body?: string | null }>(pulls: P[]): Map<AnyRef, P[]> {
  const map = new Map<AnyRef, P[]>();
  for (const pr of pulls) {
    for (const n of new Set([...closingIssues(pr.body), ...partOfIssues(pr.body)])) map.set(n, [...(map.get(n) ?? []), pr]);
  }
  return map;
}

/** The open PRs for an item, under any reference to it. */
export const linkedTo = <P>(linked: Map<AnyRef, P[]> | null | undefined, issue: Pick<Item, 'number' | 'aliases'>): P[] => [...new Set(refsOf(issue).flatMap((r) => linked?.get(r) ?? []))];

const withPrefix = (item: Labelled, prefix: string) => labelNames(item).filter((n) => n.startsWith(prefix));

/**
 * The ids of the items that have an open child (the tracker's parent link):
 * an item split into slices is built through them, never itself.
 */
export const openParents = (items: Item[]) => new Set(items.filter((i) => i.state === 'open' && i.parent).map((i) => i.parent as string));

/**
 * The item `item` is a part of, or null: its parent, while that is In Progress
 * (PROTOCOL.md, "Splitting a work item"), or Code Complete because its parts
 * merged into its project's branch (projects.ts). A parent in any other state
 * is a grouping of the owner's, and its sub-issues are work of their own.
 */
export const splitFrom = <T extends Item>(item: Pick<Item, 'parent'>, open: T[]): T | null =>
  (item.parent && open.find((i) => i.id === item.parent && (i.stage === 'started' || i.stage === 'code-complete'))) || null;

/**
 * Why `me` may not claim this work item, or null when it may.
 * ctx: { can: Set of swarm/needs/* suffixes this agent's sandbox has,
 *        linked: Map from linkedPulls(), parents: Set from openParents() }
 * Two agents may hold items with the same `area/*` label at once: the label
 * says what part of the product an item is in, not that its work must queue.
 * A PR that falls behind main gets `conflicts-with-main` and its author fixes it.
 */
export function whyNotClaimable(issue: Item, ctx: { parents?: Set<string>; linked?: Map<AnyRef, { number: number }[]> | null; can?: { has(n: string): boolean } }): string | null {
  const names = labelNames(issue);
  if (issue.pull_request) return 'a pull request';
  if (issue.state && issue.state !== 'open') return 'closed';
  if (names.includes(DESK)) return 'the Agent desk';
  if (issue.stage === 'needs-human') return 'in Needs Human: waiting on a person';
  if (!isReady(issue)) return `not ready: in ${issue.stage ?? 'no'} state, not Todo or In Progress`;
  const kind = requestKind(issue);
  if (kind) return `waiting for ${REQUEST_LABEL[kind]}`;
  if (ctx.parents?.has(issue.id ?? '')) return 'split into sub-issues: take one of those';
  if (names.includes(NEEDS_HUMAN)) return `${NEEDS_HUMAN}`;
  if (names.includes(HANDS_OFF)) return `${HANDS_OFF}`;
  if (providers(issue).length) return `held by ${providers(issue).join(', ')}`;
  const open = linkedTo(ctx.linked, issue);
  if (open.length) return `PR #${open[0]!.number} is already open for it`;
  const missing = withPrefix(issue, NEEDS_PREFIX).map((n) => n.slice(NEEDS_PREFIX.length)).filter((n) => !ctx.can?.has(n));
  if (missing.length) return `needs ${missing.join(', ')}`;
  return null;
}

/**
 * Why work already begun on an item waits, or null when an agent may carry it
 * on: what whyNotClaimable() says of the item itself (its state, a request it
 * waits for, a handoff to a person, what this sandbox lacks). Who holds it,
 * and the PR open for it, are the caller's to read: they are how it was begun.
 */
export const whyNotResumable = (item: Item, ctx: { can?: { has(n: string): boolean } }): string | null =>
  whyNotClaimable({ ...item, labels: (item.labels ?? []).filter((l) => !providers({ labels: [l] }).length) }, { can: ctx.can });

const REQUEST_LABEL: Record<RequestKind, string> = { 'tech-design': TECH_DESIGN, design: DESIGN, 'task-breakdown': TASK_BREAKDOWN, validation: VALIDATION };

/**
 * What a work item waits for before it can be built: 'tech-design' (an
 * architect's), 'design' (which breaks it down too), 'task-breakdown', or null.
 * 'validation' is never built: it asks for a finished project's acceptance checklist.
 */
/** What a work item waits for, by its label. */
export type RequestKind = 'tech-design' | 'design' | 'task-breakdown' | 'validation';
export function requestKind(item: Labelled): RequestKind | null {
  const names = labelNames(item);
  return names.includes(TECH_DESIGN) ? 'tech-design' : names.includes(DESIGN) ? 'design' : names.includes(TASK_BREAKDOWN) ? 'task-breakdown'
    : names.includes(VALIDATION) ? 'validation' : null;
}

/**
 * Why a pm tick can't take this work item, or null when it can: one the
 * owner labelled `swarm/task-breakdown` or `swarm/design`, in Backlog or Todo, that
 * nobody holds and nothing hands to a person.
 */
export function whyNotBreakdown(item: Item): string | null {
  const names = labelNames(item);
  if (item.pull_request) return 'a pull request';
  if (!requestKind(item)) return `not labelled ${TASK_BREAKDOWN}, ${DESIGN}, ${TECH_DESIGN} or ${VALIDATION}`;
  if (item.state && item.state !== 'open') return 'closed';
  if (item.stage === 'needs-human') return 'in Needs Human: waiting on a person';
  if (!['backlog', 'unstarted'].includes(item.stage ?? '')) return `in ${item.stage}: task breakdown is for Backlog and Todo`;
  if (names.includes(DESK)) return 'the Agent desk';
  if (names.includes(NEEDS_HUMAN)) return `${NEEDS_HUMAN}`;
  if (names.includes(HANDS_OFF)) return `${HANDS_OFF}`;
  if (providers(item).length) return `held by ${providers(item).join(', ')}`;
  return null;
}

// An agent's own GitHub App is named `<bots.prefix><agent>` (scripts/bots.ts),
// or matches an entry in `bots.allow` (exact slug or `<prefix>*`). With neither
// set, no bot is an agent's.
const BOT_SUFFIX = /^([a-z0-9-]+)\[bot\]$/i;
const BOT_ALLOW = config.bots.allow.map((pattern) =>
  pattern.endsWith('*')
    ? { prefix: pattern.slice(0, -1), exact: null }
    : { prefix: null, exact: pattern },
);

/** The agent an app's name gives by `bots.prefix` and `bots.allow` alone, or null. */
function agentNamed(slug: string): string | null {
  if (config.bots.prefix && slug.startsWith(config.bots.prefix)) {
    const rest = slug.slice(config.bots.prefix.length);
    if (rest) return rest;
  }
  for (const rule of BOT_ALLOW) {
    if (rule.exact !== null && slug === rule.exact) return slug;
    if (rule.prefix !== null && slug.startsWith(rule.prefix) && slug.length > rule.prefix.length) return slug;
  }
  return null;
}

// The swarm's own app (the one the chart's jobs run as: it writes `reviewed`,
// approves, merges) is no agent, whatever it is called: `bots.own` names it,
// and so does REVIEWED_CREATOR where a job has it. Either is enough, and each
// can only take an app out: a wrong name there makes no app an agent, and
// frees no pull request from its review (isBotPull doesn't ask them).
const slugOf = (login: string | null | undefined) => (login ?? '').trim().replace(/\[bot\]$/i, '').toLowerCase();

/** Whether two logins are one app's, whatever the case and with or without `[bot]`. */
export const sameApp = (a: string | null | undefined, b: string | null | undefined) => Boolean(slugOf(a)) && slugOf(a) === slugOf(b);
const OWN_APPS = new Set([...config.bots.own, slugOf(process.env.REVIEWED_CREATOR)].filter(Boolean));

/**
 * What to say when REVIEWED_CREATOR names an app that only it keeps from being
 * read as an agent's: the settings' `bots.own` doesn't list it, and the agents'
 * own runs have the settings alone. Null when nothing is wrong.
 */
export function ownAppUnlisted(env: NodeJS.ProcessEnv = process.env): string | null {
  const slug = slugOf(env.REVIEWED_CREATOR);
  if (!slug || config.bots.own.includes(slug)) return null;
  const agent = agentNamed(slug);
  if (!agent) return null;
  return `REVIEWED_CREATOR is ${slug}[bot], which the settings read as the agent "${agent}": add "${slug}" to bots.own in swarm.config.json, ` +
    'or the agents\' own runs, which have no REVIEWED_CREATOR, take this app for an agent';
}

/**
 * The name `bots.prefix` and `bots.allow` give a bot's login, the swarm's own
 * app included; null for any other login. Only for whose pull request one is
 * (isBotPull): who may review, approve or answer asks agentFromLogin.
 */
export function botFromLogin(login: string | null | undefined): string | null {
  const m = BOT_SUFFIX.exec(login ?? '');
  return m ? agentNamed(m[1]!.toLowerCase()) : null;
}

/**
 * An agent's own bot login (`acme-codex[bot]` → `codex`, or a `bots.allow`
 * match like `orca-couchy-reviewer[bot]` → `orca-couchy-reviewer`,
 * `agent-calcifer-1[bot]` → `agent-calcifer-1`); null for any other login,
 * the swarm's own app (`bots.own`, REVIEWED_CREATOR) among them. Every rule
 * that asks whether a login is an agent's asks here.
 */
export function agentFromLogin(login: string | null | undefined): string | null {
  const m = BOT_SUFFIX.exec(login ?? '');
  return m && !OWN_APPS.has(m[1]!.toLowerCase()) ? botFromLogin(login) : null;
}

// `<!-- agent: codex -->`; with the review's verdict, `<!-- agent: codex verdict: ok -->`;
// with another function's, its name for `verdict`: `<!-- agent: codex ui-review: ok -->`.
const MARKER = /<!--\s*agent:\s*([a-z0-9-]+)(?:\s+([a-z][a-z0-9-]*):\s*(ok|changes))?\s*-->/;

/** The function whose verdict a review gives when it says `verdict:`, as every verdict before step 8 did. */
export const REVIEW = 'review';

/** The performance veto gate's function name. */
export const PERF = 'perf';

/** GitHub App login of the performance-engineering bot (safeguard when a review omits a `perf:` marker). */
export const PERF_BOT_LOGIN = 'couchy-performance-eng[bot]';

/** Whether `login` is the performance-engineering bot's GitHub App login. */
export const isPerfBot = (login: string | null | undefined) => (login ?? '').trim().toLowerCase() === PERF_BOT_LOGIN;

/**
 * The function a review speaks for: `perf` for the performance-engineering bot
 * (even without a marker, so it can never fall into the code-review bucket),
 * else its marker's function, else `review`.
 */
export function reviewFunction(review: ReviewLike): string {
  if (isPerfBot(review.user?.login)) return PERF;
  return markerIn(review.body)?.fn ?? REVIEW;
}

/**
 * What an agent's marker in `body` says: { agent, fn, verdict }, `fn` the
 * function the verdict is for and both null for the bare marker on every
 * comment an agent leaves; null with no marker.
 */
export function markerIn(body: string | null | undefined): { agent: string; fn: string | null; verdict: string | null } | null {
  const m = MARKER.exec(body ?? '');
  if (!m) return null;
  return { agent: m[1]!, fn: m[2] ? (m[2] === 'verdict' ? REVIEW : m[2]) : null, verdict: m[3] ?? null };
}

/** The verdict an agent's marker in `body` gives, for whichever function, or null. */
export const verdictIn = (body: string | null | undefined) => markerIn(body)?.verdict ?? null;

/** The marker an agent ends a verdict with, for `fn`: `verdict:` for the review, the function's name for any other. */
export const verdictMarker = (me: string, fn: string, verdict: string) => `<!-- agent: ${me} ${fn === REVIEW ? 'verdict' : fn}: ${verdict} -->`;

/**
 * Whether a review's author may count: someone who may push here (`trusted`,
 * which the GitHub adapter asks GitHub), or an agent's App. Anyone can write the marker
 * on a public repository's PR, and `author_association` is no answer: a private
 * member reads as CONTRIBUTOR to a token that can't see the membership, and a
 * collaborator may have read access only.
 */
export const trustedAuthor = (r: ReviewLike) => r.trusted === true || Boolean(agentFromLogin(r.user?.login));

/**
 * What a review concluded for function `fn` (the review's, by default): 'ok'
 * (merge it), 'changes' (the author's turn), or null for one that only
 * comments or speaks for another function. Agents that share the author's
 * GitHub account can't approve or request changes there, so the marker carries
 * the verdict; a real approval or change request from another account counts
 * too, as the review's.
 */
export function reviewVerdict(review: ReviewLike, fn: string = REVIEW): string | null {
  if (reviewFunction(review) !== fn) return null;
  const m = markerIn(review.body);
  if (m?.verdict) return m.verdict;
  if (review.state === 'APPROVED') return 'ok';
  if (review.state === 'CHANGES_REQUESTED') return 'changes';
  return null;
}

/** The latest review with a verdict for `fn`, among those that count, or null. */
export function lastVerdictReview<R extends ReviewLike>(pr: Pull, reviews: R[], fn: string = REVIEW): R | null {
  return independentReviews(pr, reviews)
    .filter((x) => reviewVerdict(x, fn))
    .sort((a, b) => a.submitted_at.localeCompare(b.submitted_at))
    .at(-1) ?? null;
}

/**
 * The latest verdict for `fn`, among the reviews that count, or null. `outdated`:
 * it is an `ok` and the pull request has changed since (outdated.ts). Such an
 * `ok` passes nothing: what it read is not what would merge.
 */
export function lastVerdict(pr: Pull, reviews: ReviewLike[], fn: string = REVIEW): { verdict: string | null; at: string; outdated: boolean } | null {
  const r = lastVerdictReview(pr, reviews, fn);
  if (!r) return null;
  const verdict = reviewVerdict(r, fn);
  return { verdict, at: r.submitted_at, outdated: verdict === 'ok' && r.outdated === true };
}

/** Every function a counted review gave a verdict for, the review's first. */
export function verdictFunctions(pr: Pull, reviews: ReviewLike[]): string[] {
  const fns = new Set<string>(independentReviews(pr, reviews).map((r) => {
    const fn = reviewFunction(r);
    return reviewVerdict(r, fn) ? fn : null;
  }).filter((f): f is string => Boolean(f)));
  return [...fns].sort((a, b) => (a === REVIEW ? -1 : b === REVIEW ? 1 : a.localeCompare(b)));
}

/**
 * Whether a PR is waiting for `fn`'s reviewer (the review's, by default):
 * nobody independent has reviewed it for `fn`, the last verdict was
 * 'changes' and the author has pushed since, or it was 'ok' and the pull
 * request has changed since. A review that speaks for another function
 * doesn't count for this one.
 */
export function needsReview(pr: Pull, reviews: ReviewLike[], pushedAt?: string | null, fn: string = REVIEW): boolean {
  if (!independentReviews(pr, reviews).some((r) => reviewFunction(r) === fn)) return true;
  const last = lastVerdict(pr, reviews, fn);
  if (last?.outdated) return true;
  return last?.verdict === 'changes' && !!pushedAt && pushedAt > last.at;
}

/**
 * A gate on a function's verdict (`fn`, the review's by default): a function's
 * part of the `reviewed` status (functions/index.ts, gate), green on its
 * latest `ok`, red on `changes`, waiting until it gives one, and again once
 * the pull request has changed since its `ok`.
 */
export function verdictGate(fn: string = REVIEW): (pr: Pull, reviews: ReviewLike[]) => Gate {
  const said = fn === REVIEW
    ? { ok: 'Reviewed ok', changes: 'The latest review asks for changes', none: 'Waiting for a review verdict', again: 'Changed since its review: waiting for another' }
    : { ok: `${fn}: ok`, changes: `The latest ${fn} verdict asks for changes`, none: `Waiting for a ${fn} verdict`, again: `Changed since its ${fn} verdict: waiting for another` };
  return (pr: Pull, reviews: ReviewLike[]): Gate => {
    const last = lastVerdict(pr, reviews, fn);
    if (last?.outdated) return { state: 'pending', description: said.again };
    if (last?.verdict === 'ok') return { state: 'success', description: said.ok };
    if (last?.verdict === 'changes') return { state: 'failure', description: said.changes };
    return { state: 'pending', description: said.none };
  };
}

/**
 * A veto gate on a function's verdict (`fn`, e.g. `perf`): fails when its
 * latest verdict is `changes`, and returns null otherwise (never blocks PRs
 * without such a review, and never satisfies the gate on its own).
 */
export function vetoGate(fn: string): (pr: Pull, reviews: ReviewLike[]) => Gate | null {
  return (pr: Pull, reviews: ReviewLike[]): Gate | null => {
    const last = lastVerdict(pr, reviews, fn);
    if (last?.verdict === 'changes') return { state: 'failure', description: `The latest ${fn} verdict asks for changes` };
    return null;
  };
}

/**
 * The `reviewed` commit status for a PR's head (see jobs/reviewed.ts): GitHub's
 * own record of the review gate. Once it is a required check on main, a PR
 * can't merge without an `ok` from every gate or while a hold label is on it,
 * however early auto-merge was turned on. A PR with no agent label is a
 * person's and passes, unless it carries `swarm/review-only`: the gate is for
 * the agents' work and for what a person asked the agents to review.
 *
 * `gates`: each gating function's part ((pr, reviews) => status or null when
 * it doesn't apply), from the functions some role runs (roles/index.ts,
 * Roles.gates); the review's and the `perf` veto gate by default. Red if any
 * is red, else waiting if any waits, naming it; green when every one that
 * applies is. With none that applies it waits: no role reviewing is never a PR
 * let through.
 */
export function reviewedStatus(pr: Pull, reviews: ReviewLike[] = [], gates: readonly ((pr: Pull, reviews: ReviewLike[]) => Gate | null)[] = [verdictGate(), vetoGate(PERF)]): Gate {
  const names = labelNames(pr);
  if (handsOff(pr)) return { state: 'success', description: `${HANDS_OFF}: the owner has this one` };
  if (!isReviewable(pr)) return { state: 'success', description: 'Not an agent\'s pull request' };
  if (names.includes(NEEDS_HUMAN)) return { state: 'pending', description: `Held: ${NEEDS_HUMAN}` };
  if (names.includes(HOLD)) return { state: 'pending', description: `Held: ${HOLD}` };
  const parts = gates.map((gate) => gate(pr, reviews)).filter((p): p is Gate => Boolean(p));
  if (!parts.length) return { state: 'pending', description: 'No role runs a function that reviews it' };
  return parts.find((p) => p.state === 'failure') ?? parts.find((p) => p.state === 'pending')
    ?? { state: 'success', description: parts.map((p) => p.description).join('; ') };
}

// A PR into the base branch, or into a project's branch (projects.ts), which merges into it.
const intoMain = (pr: Pull) => (pr.base?.ref ?? BASE_BRANCH) === BASE_BRANCH || isProjectBranch(pr.base?.ref);

/**
 * Why `reviewed` waits for a required check, or null. GitHub counts a skipped
 * check as passed, and counts the newest run of a name: a label that starts a
 * workflow whose jobs skip it (a lock does) hides the real run on the same
 * commit. So the newest run that wasn't skipped or cancelled must have passed.
 * A check with no such run is left to GitHub: a docs-only PR's only ever skips.
 * checks: every run on the head, not only the latest of each name.
 */
export function checkToWaitFor(required: string[], checks: CheckLike[]): string | null {
  const when = (c: CheckLike) => c.started_at ?? '9999';
  for (const name of required.filter((n) => n !== REVIEWED)) {
    const last = checks.filter((c) => c.name === name && !['skipped', 'cancelled'].includes(c.conclusion ?? ''))
      .sort((a, b) => when(a).localeCompare(when(b)) || (a.id ?? 0) - (b.id ?? 0)).at(-1);
    if (!last || ['success', 'neutral'].includes(last.conclusion ?? '')) continue;
    return last.status === 'completed' ? `${name} failed` : `Waiting for ${name}`;
  }
  return null;
}

/**
 * Why an open PR should not have auto-merge on, or null when it should.
 * Auto-merge is the default, and this list is every reason to leave it off
 * (PROTOCOL.md, "Merging"). `held: true` marks the reasons that also take
 * auto-merge off a PR that already has it; the others (a red check, a
 * conflict) GitHub waits out itself.
 *
 * `gated`: `reviewed` is a required check on the branch the PR merges into
 * (work.ts, gated). GitHub then enforces the verdict and the hold labels
 * itself, so auto-merge goes on when the PR opens and nothing but being a
 * draft keeps it off. Only the base branch and a project's branch count: a
 * PR into any other branch is gated by nothing, whatever it requires.
 */
export function whyNotMerge(pr: Pull, { reviews = [], checks = [], gated = false }: PullFacts = {}): { why: string; held: boolean } | null {
  const names = labelNames(pr);
  if (isReviewOnly(pr)) return { why: `\`${REVIEW_ONLY}\`: its author merges it`, held: false };
  if (pr.draft) return { why: 'a draft', held: true };
  if (gated && intoMain(pr)) return null;
  if (names.includes(NEEDS_HUMAN)) return { why: `\`${NEEDS_HUMAN}\`: waits on a person`, held: true };
  if (names.includes(HOLD)) return { why: `\`${HOLD}\`: its author is holding it`, held: true };
  const asks = verdictFunctions(pr, reviews).find((fn) => lastVerdict(pr, reviews, fn)?.verdict === 'changes');
  if (asks) return { why: asks === REVIEW ? 'its latest review asks for changes' : `its latest ${asks} verdict asks for changes`, held: true };
  if (!lastVerdict(pr, reviews)) return { why: 'not reviewed yet', held: false };
  // An `ok` for what the PR was before it changed: held, so auto-merge comes off where nothing else waits for the review.
  // A veto-only function (`perf`) holds only on `changes`, not on an outdated `ok`.
  if (verdictFunctions(pr, reviews).some((fn) => fn !== PERF && lastVerdict(pr, reviews, fn)?.outdated)) return { why: 'changed since its review', held: true };
  if (names.includes(CONFLICT)) return { why: `conflicts with ${pr.base?.ref ?? BASE_BRANCH}`, held: false };
  if (checks.some((c) => FAILED.has(c.conclusion ?? ''))) return { why: 'a failed check', held: false };
  return null;
}

/** Whether a PR should have auto-merge turned on now. */
export const mergeReady = (pr: Pull, ctx?: PullFacts) => !whyNotMerge(pr, ctx);

/** Why a PR with auto-merge on should have it turned off, or null. */
export function mergeHeld(pr: Pull, ctx?: PullFacts): string | null {
  const not = pr.auto_merge ? whyNotMerge(pr, ctx) : null;
  return not?.held ? not.why : null;
}

/** The agent a review speaks for, from its `<!-- agent: codex -->` marker. */
export function reviewProvider(review: ReviewLike): string | null {
  return MARKER.exec(review.body ?? '')?.[1] ?? null;
}

/**
 * Ends the approval jobs/reviewed.ts gives a PR whose verdict is `ok`. It echoes
 * that verdict and is none of its own: its App may be named like an agent's.
 * Leaving out an approval can only hold a PR, so anyone writing it is harmless.
 */
export const APPROVAL = '<!-- swarm: approval -->';
export const isApproval = (r: ReviewLike) => r.state === 'APPROVED' && (r.body ?? '').includes(APPROVAL);

/**
 * Reviews that count as a second pair of eyes on a PR: an agent's marked
 * review, or one from another account. An agent's review counts whatever its
 * name, the author's included: a review is written by a session that starts
 * fresh, not by the one that wrote the code. Agents may share one GitHub
 * account (or one bot, when sessions share a name), so an unmarked review
 * (the author replying in a thread, say) counts only when it comes from
 * another account. An agent's own bot (`<bots.prefix><name>[bot]`) is an account
 * like a person's; any other bot (a review bot such as cubic) never counts,
 * and neither does an outsider (trustedAuthor), whatever their review says.
 */
export function independentReviews<R extends ReviewLike>(pr: Pull, reviews: R[]): R[] {
  return reviews.filter((r) => {
    if (r.state === 'PENDING' || r.state === 'DISMISSED' || isApproval(r)) return false;
    if (!trustedAuthor(r)) return false;
    if (r.user?.type === 'Bot' && !agentFromLogin(r.user.login)) return false;
    return reviewProvider(r) ? true : r.user?.login?.toLowerCase() !== pr.user?.login?.toLowerCase();
  });
}

export const FAILED = new Set<string>(['failure', 'timed_out', 'startup_failure', 'action_required']);

/**
 * Why a PR is its author's turn again: conflicts, a failed check, or changes
 * requested since the last push. checks: check runs of the head commit;
 * pushedAt: ISO time of the head commit.
 *
 * A held PR is nobody's turn for what the hold explains. With
 * `swarm/needs-human` nothing counts until the person answers. With
 * `swarm/hold` a failed check or a conflict doesn't count: the PR waits for
 * something else to land, and is expected to be red or behind until it does.
 * A `changes` verdict still counts there, since a PR held for a second review
 * has to be able to act on that review.
 */
export function fixReasons(pr: Pull, { checks = [], reviews = [], pushedAt = null }: PullFacts = {}): string[] {
  const names = labelNames(pr);
  if (names.includes(NEEDS_HUMAN)) return [];
  const reasons: string[] = [];
  const conflict = conflictReason(pr);
  if (conflict) reasons.push(conflict);
  if (!names.includes(HOLD)) {
    const failed = checks.filter((c) => FAILED.has(c.conclusion ?? '')).map((c) => c.name);
    if (failed.length) reasons.push(`failed checks: ${[...new Set(failed)].join(', ')}`);
  }
  // A `changes` verdict since the last push, from the review or any other function that gives one.
  for (const fn of verdictFunctions(pr, reviews)) {
    const last = lastVerdict(pr, reviews, fn);
    if (last?.verdict === 'changes' && (!pushedAt || last.at > pushedAt)) reasons.push(fn === REVIEW ? 'changes requested' : `changes requested (${fn})`);
  }
  return reasons;
}

/**
 * Why a PR is its author's turn to merge its base branch in, or null: the one
 * reason of fixReasons() the resolve function takes alone. A held PR's
 * conflict waits, as in fixReasons(). A project's own PR counts too: its merge
 * commit is pushed to the project's branch itself (the resolve job's `how`).
 */
export function conflictReason(pr: Pull): string | null {
  const names = labelNames(pr);
  if (!names.includes(CONFLICT) || names.includes(NEEDS_HUMAN) || names.includes(HOLD)) return null;
  return `conflicts with ${pr.base?.ref ?? BASE_BRANCH}`;
}

/**
 * The one state a pull request is in, for the metrics (docs/metrics.md): the
 * first of these that holds. A held PR reads `needs_human` or `hold` whatever
 * else is true of it, since nothing else moves until the label comes off.
 */
export function pullState(pr: Pull, { reviews = [], checks = [], pushedAt = null, gated = false }: PullFacts = {}): string {
  const names = labelNames(pr);
  if (pr.draft) return 'draft';
  if (names.includes(NEEDS_HUMAN)) return 'needs_human';
  if (names.includes(HOLD)) return 'hold';
  if (fixReasons(pr, { checks, reviews, pushedAt }).length) return 'needs_work';
  if (needsReview(pr, reviews, pushedAt)) return 'needs_review';
  if (pr.auto_merge) return 'merging';
  if (mergeReady(pr, { reviews, checks, gated })) return 'merge_ready';
  return 'waiting';
}

/** The agent an item is with: whoever holds its lock, else the agent whose bot opened it, else ''. */
export const agentOf = (item: Item): string => providers(item)[0] ?? agentFromLogin(item.user?.login) ?? '';

export const hoursSince = (iso: string, now: number) => (now - Date.parse(iso)) / HOUR;

/**
 * A lock lapses when it has been on for longer than a tick can last: its
 * agent crashed, ran out of quota or forgot to take it off. lockedAt: when
 * the label was last put on.
 */
export function lockLapsed({ lockedAt, now, minutes }: { lockedAt?: string | null; now: number; minutes: number }): boolean {
  return !lockedAt || (now - Date.parse(lockedAt)) / 60_000 > minutes;
}

export function heartbeatMarker(id: string): string {
  return `<!-- agent-heartbeat: ${id} -->`;
}

export function heartbeatId(comment: { body?: string | null }): string | null {
  return /<!--\s*agent-heartbeat:\s*([\w./-]+)\s*-->/.exec(comment.body ?? '')?.[1] ?? null;
}
