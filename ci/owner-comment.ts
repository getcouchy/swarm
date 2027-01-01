// When the owner writes /swarm in a review or a comment on an agent's PR, start an ad-hoc
// tick on the PR with their request ("/swarm fix the merge conflicts and get CI passing",
// "/swarm why did you do X?"). The tick is pointed at the PR, and the request is its
// operator message, which outranks its standing instructions (PROTOCOL.md). The tick is a
// new ad-hoc run of one of TICK_PROFILES, as `ticks create` makes one (ci/ticks.ts), so it
// never waits for a scheduled tick to be idle. Nothing holds
// the merge: these requests are usually there to speed one up, and the owner puts
// swarm/hold on the PR when he wants it held. A comment without /swarm starts nothing.
//
//   node ci/owner-comment.ts check <file>   if the event counts, write the PR's number to <file>
//   node ci/owner-comment.ts start <file>   start an ad-hoc tick on the PR in <file>
//   node ci/owner-comment.ts scan           start a tick on every agent's PR where the owner's
//                                        latest /swarm has no answer yet
//
// A repository runs these from three small workflows of its own, with this repository
// checked out beside it (README.md, "Owner comments"):
// - check, on pull_request_review, issue_comment and pull_request_review_comment. GitHub
//   runs these from a PR's branch or test merge commit, so this step gets no secrets.
// - start, on workflow_run after check, which always runs from the default branch. It is
//   the one that reads the tick token, from an environment that deploys from that branch
//   only, so a workflow on an agent's branch never sees it. start trusts check's file for
//   a PR number only: it checks that ACTOR, who caused the run, is the owner, reads the PR
//   again, and takes the request from GitHub.
// - scan, every ten minutes. GitHub runs a pull_request_review workflow from the PR's test
//   merge commit, and runs nothing when that commit has no copy of the workflow (a merge
//   commit older than it) or there is none (a PR that conflicts). The scan answers those.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY; OWNER_LOGINS (comma-separated: the logins whose
// /swarm counts; none set, nothing does); AGENT_LOGINS (comma-separated: the accounts the
// agents post as, besides their own apps, whose reply answers a request). For check:
// GITHUB_EVENT_NAME, GITHUB_EVENT_PATH. For start: ACTOR. For start and scan: TICK_PROFILES
// (comma-separated ticks whose configuration a run borrows, one picked at random) and the tick-starter token (ci/ticks.ts); without the
// token they say so and exit 0.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isEntry } from '../lib/entry.ts';
import { HANDS_OFF, NEEDS_HUMAN, REVIEW_ONLY, SWARM_PR, agentFromLogin, labelNames, providers } from '../lib/rules.ts';
import { kube, missingToken, startOnce, startedSince } from './ticks.ts';

import type { Kube } from './ticks.ts';

/** The word that asks the agents: at the start of the text or after a space, anywhere in it. */
export const COMMAND = /(^|\s)\/swarm\b/i;
export const asks = (text: string | null | undefined) => COMMAND.test(text ?? '');

/** A comma-separated list of logins, as a set of lower-case names. */
export const loginsOf = (value: string | null | undefined) => new Set((value ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

interface User { login: string; type?: string }
interface Labelled { labels?: { name: string }[] }
export interface Pull extends Labelled { number: number; state: string; draft?: boolean; created_at?: string; updated_at?: string }
interface Said { id?: number; user?: User | null; body?: string | null; html_url?: string }
export interface Review extends Said { state?: string; submitted_at?: string }
export interface Comment extends Said { created_at?: string }
export interface Commit { author?: User | null; commit?: { committer?: { date?: string } } }
export interface Facts { reviews?: Review[]; lines?: Comment[]; comments?: Comment[]; commits?: Commit[] }

/** What the owner asked: the request and where it is. */
export interface Ask {
  sender: string; text: string; url: string; at?: string;
  /** Where to react to the request, for a comment; GitHub has no reactions on a review. */
  reactions?: string;
}
/** The owner's request from one event, and what they did. */
export interface Event extends Ask { number: number; what: string }

interface EventPayload {
  action?: string;
  sender?: User;
  issue?: { number: number; pull_request?: unknown };
  pull_request?: { number: number };
  comment?: { html_url?: string; body?: string | null };
  review?: { state?: string; html_url?: string; body?: string | null };
}

/**
 * What the owner asked, from the event, or a string saying why the event doesn't count.
 * The PR's own state is checked by pullWhyNot.
 */
export function eventOf(name: string, payload: EventPayload, owners: Set<string>): Event | string {
  const sender = payload.sender?.login ?? '';
  if (!owners.size) return 'OWNER_LOGINS names nobody';
  if (!owners.has(sender.toLowerCase())) return `${sender || 'nobody'} is not the owner (${[...owners].join(', ')})`;
  let found: { number: number; what: string; url?: string; text?: string | null };
  if (name === 'issue_comment') {
    if (payload.action !== 'created') return `a comment ${payload.action}, not created`;
    if (!payload.issue?.pull_request) return 'a comment on an issue, not a pull request';
    found = { number: payload.issue.number, what: 'commented on', url: payload.comment?.html_url, text: payload.comment?.body };
  } else if (name === 'pull_request_review_comment') {
    if (payload.action !== 'created') return `a comment on a line ${payload.action}, not created`;
    if (!payload.pull_request) return 'no pull request in the event';
    found = { number: payload.pull_request.number, what: 'commented on a line of', url: payload.comment?.html_url, text: payload.comment?.body };
  } else if (name === 'pull_request_review') {
    if (payload.action !== 'submitted') return `a review ${payload.action}, not submitted`;
    if (!payload.pull_request) return 'no pull request in the event';
    const verbs: Record<string, string> = { changes_requested: 'requested changes on', approved: 'approved' };
    found = { number: payload.pull_request.number, what: verbs[(payload.review?.state ?? '').toLowerCase()] ?? 'reviewed', url: payload.review?.html_url, text: payload.review?.body };
  } else {
    return `${name} is not a review or a comment`;
  }
  if (!asks(found.text)) return 'no /swarm in it';
  return { number: found.number, what: found.what, url: found.url ?? '', sender, text: found.text ?? '' };
}

/**
 * Why this PR isn't the agents' to answer, or null. swarm/needs-human doesn't stop it: the
 * PR waits on the owner, and their /swarm is the answer it waits for.
 */
export function pullWhyNot(pr: Pull): string | null {
  const labels = labelNames(pr);
  if (pr.state !== 'open') return `#${pr.number} is ${pr.state}`;
  if (pr.draft) return `#${pr.number} is a draft`;
  if (!labels.includes(SWARM_PR)) return `#${pr.number} is not an agent's PR (no ${SWARM_PR})`;
  const left = [REVIEW_ONLY, HANDS_OFF].find((l) => labels.includes(l));
  return left ? `#${pr.number} carries ${left}` : null;
}

/** The agent working on the PR now, from its lock label, or null. */
export const lockOf = (pr: Pull) => providers(pr)[0] ?? null;

const REQUEST_MAX = 1500;

/** What the tick is told: the owner's request, word for word, and what to do about it. */
export function messageFor({ sender, number, text, url, needsHuman = false }: Ask & { number: number; needsHuman?: boolean }): string {
  let ask = text.trim();
  if (ask.length > REQUEST_MAX) ask = `${ask.slice(0, REQUEST_MAX)}…`;
  return `${sender} asked with /swarm on #${number} (${url}):\n\n${ask}\n\n` +
    `Claim #${number} and do what they ask: fix merge conflicts and failed checks, answer a question in a reply on ` +
    'the PR, change the code. Answer, in its own thread, any other comment of theirs on the PR that no agent has ' +
    'replied to yet.' +
    (needsHuman ? ` #${number} carries ${NEEDS_HUMAN}: this request is the answer it waits for, so take the label off.` : '');
}

/**
 * Whether a login is an agent's: one of AGENT_LOGINS, or an agent's own app (`<bots.prefix><name>[bot]`).
 * The swarm's own app (`bots.own`) is one only when AGENT_LOGINS lists it.
 */
export const isAgent = (login: string, agents: Set<string>) => agents.has(login.toLowerCase()) || agentFromLogin(login) !== null;

/**
 * The owner's latest /swarm on the PR, if no agent has answered since, else null.
 * Answered means an agent's commit, comment or review after it. A person's commit
 * (a merge of main from the PR's page, say) answers nothing, and neither do other
 * bots (CI, review bots, the tracker).
 */
export function waitingSince(pr: Pull, { reviews = [], lines = [], comments = [], commits = [] }: Facts, owners: Set<string>, agents: Set<string>): Ask | null {
  const asked: (Ask & { at: string })[] = [];
  const theirs = [pr.created_at ?? ''];
  const sort = (who: User | null | undefined, at: string | undefined, text: string | null | undefined, url: string | undefined, reactions?: string) => {
    const login = who?.login ?? '';
    if (owners.has(login.toLowerCase())) {
      if (asks(text)) asked.push({ at: at ?? '', text: text ?? '', url: url ?? '', sender: login, ...(reactions ? { reactions } : {}) });
    } else if (isAgent(login, agents)) theirs.push(at ?? '');
  };
  for (const r of reviews) if (r.state !== 'PENDING') sort(r.user, r.submitted_at, r.body, r.html_url);
  for (const c of lines) sort(c.user, c.created_at, c.body, c.html_url, c.id ? `pulls/comments/${c.id}/reactions` : undefined);
  for (const c of comments) sort(c.user, c.created_at, c.body, c.html_url, c.id ? `issues/comments/${c.id}/reactions` : undefined);
  for (const c of commits) if (isAgent(c.author?.login ?? '', agents)) theirs.push(c.commit?.committer?.date ?? '');
  const last = asked.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return last && last.at > (theirs.sort().at(-1) ?? '') ? last : null;
}

/** The PR number start may act on, from check's file: a whole number, or null. */
export function prFrom(text: string | null | undefined): number | null {
  const t = (text ?? '').trim();
  return /^[1-9]\d{0,6}$/.test(t) ? Number(t) : null;
}

/** What the job reads of GitHub, and the one thing it writes: a reaction. */
export interface GitHub {
  get<T>(path: string): Promise<T>;
  all<T>(path: string): Promise<T[]>;
  post(path: string, body: unknown): Promise<void>;
}

export function github(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): GitHub {
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const r = await fetchImpl(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r;
  };
  const get = async <T>(path: string): Promise<T> => (await (await call('GET', path)).json()) as T;
  return {
    get,
    post: async (path, body) => { await call('POST', path, body); },
    all: async <T>(path: string): Promise<T[]> => {
      const out: T[] = [];
      for (let page = 1; ; page++) {
        const got = await get<T[]>(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
        out.push(...got);
        if (got.length < 100) return out;
      }
    },
  };
}

async function factsOf(gh: GitHub, n: number): Promise<Facts> {
  const [reviews, lines, comments, commits] = await Promise.all([
    gh.all<Review>(`pulls/${n}/reviews`), gh.all<Comment>(`pulls/${n}/comments`), gh.all<Comment>(`issues/${n}/comments`), gh.all<Commit>(`pulls/${n}/commits`),
  ]);
  return { reviews, lines, comments, commits };
}

// Only PRs updated this recently are read in full: a review or comment updates its PR.
const SCAN_DAYS = 3;

/** Everything a mode uses, so a test can hand in fakes. */
export interface Deps { env: NodeJS.ProcessEnv; gh: GitHub; kube: Kube | null; log: (line: string) => void }

const profilesOf = (env: NodeJS.ProcessEnv) => (env.TICK_PROFILES ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Start an ad-hoc tick on the PR, unless one was started on this request already. */
async function startOn({ env, gh, kube: k, log }: Deps, pr: Pull, ask: Ask): Promise<void> {
  const number = pr.number;
  if (!k) return log(`::notice::Starting no tick: ${missingToken(env).join(', ')} not set.`);
  const by = `owner comment on ${env.GITHUB_REPOSITORY}#${number}`;
  try {
    // One start per request: a tick that left without answering (it failed, or it only took
    // notes) is not started again on every scan. A new /swarm is a new request.
    if (startedSince(await k.onceJobs(), by, ask.at ?? '')) {
      return log(`#${number}: a tick was started on this request already; a new /swarm starts another.`);
    }
    await startOnce(k, profilesOf(env), { item: `#${number}`, by, message: messageFor({ ...ask, number, needsHuman: labelNames(pr).includes(NEEDS_HUMAN) }) }, { log });
  } catch (e) {
    return log(`::warning::Starting a tick on #${number}: ${(e as Error).message}. The next scan tries again.`);
  }
  // A rocket on the owner's comment says a tick is on its way.
  if (!ask.reactions) return;
  try {
    await gh.post(ask.reactions, { content: 'rocket' });
  } catch (e) {
    log(`::warning::Reacting to the request on #${number}: ${(e as Error).message}.`);
  }
}

export async function check({ env, gh, log }: Deps, file: string): Promise<void> {
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8')) as EventPayload;
  const event = eventOf(env.GITHUB_EVENT_NAME ?? '', payload, loginsOf(env.OWNER_LOGINS));
  if (typeof event === 'string') return log(`Nothing to do: ${event}.`);
  const pr = await gh.get<Pull>(`pulls/${event.number}`);
  const why = pullWhyNot(pr);
  if (why) return log(`Nothing to do: ${why}.`);
  log(`${event.sender} ${event.what} #${pr.number} with /swarm (${event.url}): a tick starts on it.`);
  writeFileSync(file, `${pr.number}\n`);
}

export async function start(deps: Deps, file: string): Promise<void> {
  const { env, gh, log } = deps;
  const owners = loginsOf(env.OWNER_LOGINS);
  if (!owners.has((env.ACTOR ?? '').toLowerCase())) return log(`Nothing to do: ${env.ACTOR || 'nobody'} is not the owner.`);
  const number = existsSync(file) ? prFrom(readFileSync(file, 'utf8')) : null;
  if (!number) return log('Nothing to do: the check named no PR.');
  // The PR as it is now, and the request itself, from GitHub rather than from the other run's file.
  const pr = await gh.get<Pull>(`pulls/${number}`);
  const why = pullWhyNot(pr);
  if (why) return log(`Nothing to do: ${why}.`);
  const agent = lockOf(pr);
  if (agent) return log(`${agent} is on #${number}: the scan starts a tick if it leaves the request unanswered.`);
  const ask = waitingSince(pr, await factsOf(gh, number), owners, loginsOf(env.AGENT_LOGINS));
  if (!ask) return log(`#${number}: every /swarm of the owner's has an answer already.`);
  await startOn(deps, pr, ask);
}

export async function scan(deps: Deps): Promise<void> {
  const { env, gh, log } = deps;
  const owners = loginsOf(env.OWNER_LOGINS);
  if (!owners.size) return log('Nothing to do: OWNER_LOGINS names nobody.');
  const agents = loginsOf(env.AGENT_LOGINS);
  const since = new Date(Date.now() - SCAN_DAYS * 86_400_000).toISOString();
  for (const pr of await gh.all<Pull>('pulls?state=open&sort=updated&direction=desc')) {
    if ((pr.updated_at ?? '') < since) break;
    if (pullWhyNot(pr)) continue;
    const ask = waitingSince(pr, await factsOf(gh, pr.number), owners, agents);
    if (!ask) continue;
    log(`#${pr.number}: the owner's /swarm from ${ask.at} waits for an answer.`);
    const agent = lockOf(pr);
    if (agent) { log(`${agent} is on #${pr.number}: the next scan starts a tick if it leaves the request unanswered.`); continue; }
    await startOn(deps, pr, ask);
  }
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [mode, file] = argv;
  const deps: Deps = { env, gh: github(env), kube: missingToken(env).length ? null : kube(env), log: console.log };
  if (mode === 'check' && file) return check(deps, file);
  if (mode === 'start' && file) return start(deps, file);
  if (mode === 'scan') return scan(deps);
  console.error('usage: node ci/owner-comment.ts check|start <file> | scan');
  process.exit(2);
}

if (isEntry(import.meta)) await main(process.argv.slice(2));
