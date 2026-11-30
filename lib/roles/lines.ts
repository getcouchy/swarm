// The line a command adds to TICK_EVENTS_FILE (events.ts), and what it reads to
// say what a job was chosen from. The loop's steps (tick.ts) and the other
// commands (commands.ts) build their lines here, so both write the same lines.
// Moved from commands.ts and tick.ts as they were.

import { isKey } from '../trackers/index.ts';
import { AGENT_PREFIX, closingIssues, handsOff, isReady, labelNames, linkedPulls, openParents, partOfIssues, providers, whyNotClaimable } from '../rules.ts';
import { FUNCTIONS } from '../functions/index.ts';
import { snapshot } from '../snapshot.ts';
import { byRank, focusOf, isSweeps, rankCandidates } from '../work.ts';
import { cameBack } from '../verified.ts';
import type { Client } from '../client.ts';
import type { CommandLine, EventItem } from '../events.ts';
import type { FunctionName } from '../functions/types.ts';
import type { PullRequest } from '../hosts/types.ts';
import type { Key, Ref, RepoName } from '../refs.ts';
import type { Priority, WorkItem } from '../trackers/types.ts';
import type { Ranked } from '../work.ts';
import type { ChosenFrom, IdleRepo, Role } from './types.ts';

/**
 * What a line reads of a job, whichever function's: each field is there on
 * the jobs that carry it (functions/jobs.ts), and on none when there is no job.
 */
export type JobFields = {
  job: string; function?: FunctionName; repo?: RepoName; lock?: Ref; pull?: number; issue?: Ref; title?: string;
  why?: string; repos?: IdleRepo[]; released?: string[];
};
/** What a command's line says of itself: lineOf() adds the rest. */
export type LineFields = Omit<CommandLine, 'v' | 'at' | 'cmd' | 'role' | 'swarm' | 'rateLimitRemaining' | 'trackerComplexityRemaining'>;

// Every kind of job a function hands out: each is on one item.
const WORK: string[] = [...new Set(Object.values(FUNCTIONS).flatMap((f) => f.jobs))];

/**
 * An item as a line names it. A work item goes out under its sequence number
 * with its key beside it, so a line's repo, number and type still name one
 * thing. A title that isn't there costs the field, nothing more.
 */
export const item = (repo: RepoName, ref: Ref, type: 'issue' | 'pull', title?: string): EventItem => ({
  ...(isKey(ref) ? { repo, number: Number(ref.split('-').pop()), type: 'issue', key: ref } : { repo, number: ref, type }),
  ...(typeof title === 'string' ? { title } : {}),
});

/**
 * A job's item is its lock, else its pull, else its issue; a pull when that number is the job's pull.
 * Every job a line names is on an item, and came from across the repositories, which adds its repo.
 */
export const jobItem = (job: JobFields) => {
  const number = (job.lock ?? job.pull ?? job.issue)!;
  return item(job.repo!, number, number === job.pull ? 'pull' : 'issue', job.title);
};

/** What a next or more line says about the job it offered. */
export const offered = (out: JobFields): LineFields => ({
  // A job is one of the kinds the line names, or none, or checkout.
  job: out.job as LineFields['job'],
  ...(out.function ? { function: out.function } : {}),
  ...(WORK.includes(out.job) ? jobItem(out) : {}),
  ...(out.job === 'none' ? { why: out.why, skipped: (out.repos ?? []).flatMap((r) => (r.skipped ?? []).map((s) => ({ repo: r.repo, ...s }))) } : {}),
});

/** How a line names what was released: keys, and owner/name#number. */
export const named = (items: EventItem[]) => items.map((i) => i.key ?? `${i.repo}#${i.number}`);

/** The item a claim, release or handoff acted on: a work item as the tracker last read it during the command, a PR from one more read of it. */
export const read = async (client: Client, ref: Ref): Promise<EventItem> => {
  if (isKey(ref)) return item(client.repo, ref, 'issue', client.seen?.(ref)?.title);
  const i = await client.issue(ref);
  return item(client.repo, ref, i.pull_request ? 'pull' : 'issue', i.title);
};

/**
 * A line with what ties each of its items to the other tracker: a pull request
 * gets `workItem`, the key its body closes or is part of, and a work item gets
 * `pulls`, the numbers of the open pull requests that name it. Neither is there
 * when nothing links. One read of each repository's open pull requests; a
 * repository that can't be read costs its links, not the line.
 */
async function withLinks(clients: readonly Client[], line: LineFields): Promise<LineFields> {
  const open = new Map<RepoName, Promise<PullRequest[]>>(); // repo -> its open pull requests, read once
  const pullsOf = (repo: RepoName) => {
    // A repository none of the clients is throws inside, and reads as no pull requests.
    if (!open.has(repo)) open.set(repo, (async () => clients.find((c) => c.repo === repo)!.openPulls())().catch(() => []));
    return open.get(repo)!;
  };
  const link = async (it: Partial<EventItem>): Promise<Pick<EventItem, 'workItem' | 'pulls'>> => {
    if (it?.type !== 'issue' && it?.type !== 'pull') return {};
    const pulls = await pullsOf(it.repo!); // an issue or a pull: an item, with its repo
    if (it.type === 'pull') {
      const body = pulls.find((p) => p.number === it.number)?.body;
      const workItem = [...closingIssues(body), ...partOfIssues(body)].find(isKey);
      return workItem ? { workItem } : {};
    }
    const numbers = (linkedPulls(pulls).get((it.key ?? it.number)!) ?? []).map((p) => p.number);
    return numbers.length ? { pulls: numbers } : {};
  };
  const each = async (items: EventItem[]): Promise<EventItem[]> => Promise.all(items.map(async (it) => ({ ...it, ...await link(it) })));
  return {
    ...line,
    ...await link(line),
    ...(line.claimed ? { claimed: await each(line.claimed) } : {}),
    ...(line.released ? { released: await each(line.released) } : {}),
  };
}

/** The least any of the clients has left of a budget, or null before any response. */
const least = (clients: readonly Client[], budget: 'rateLimitRemaining' | 'workItemsComplexityRemaining') => {
  const left = clients.map((c) => c[budget]?.()).filter((n): n is number => n != null);
  return left.length ? Math.min(...left) : null;
};

/** Who a line is about: the role, the clients it read, and the tools' commit. */
export interface LineOf { role: Role; clients: readonly Client[]; swarm?: string | null; via?: string | null }

/**
 * How to build a command's line: built only when asked for, since it can cost
 * reads (withLinks reads the open pull requests).
 */
export const lineOf = (cmd: string, { role, clients, swarm, via }: LineOf, fields: () => LineFields | Promise<LineFields>) => async (): Promise<CommandLine> => {
  const line = await withLinks(clients, await fields());
  const complexity = least(clients, 'workItemsComplexityRemaining');
  return {
    v: 1, at: new Date().toISOString(), cmd, role: role.name, ...line, ...(swarm ? { swarm } : {}), ...(via ? { via } : {}), rateLimitRemaining: least(clients, 'rateLimitRemaining'),
    ...(complexity === null ? {} : { trackerComplexityRemaining: complexity }),
  };
};

/** An item `queueOf` lists, in the order to start them. */
export interface Queued { key: Key; repo: RepoName; priority: Priority; unblocks: number }

/**
 * Every item `me` could start now, or has just claimed, across the
 * repositories: [{ key, repo, priority, unblocks }], the one to start first
 * first: what came back from QA, in focus or not, then the rest. A role
 * orders within each function; this is one order over all of them, for the
 * record of what a run chose from. A repository this token can't read is left out.
 */
export async function queueOf(clients: readonly Client[], { me, can = new Set() }: { me: string; can?: ReadonlySet<string> }): Promise<Queued[]> {
  const ranked: (Ranked & { repo: RepoName; back: boolean })[] = [];
  for (const gh of clients.map((c) => snapshot(c))) {
    try {
      const issues = await gh.openIssues();
      const open = issues.filter((i) => !handsOff(i));
      const focused = await focusOf(gh, open);
      const ctx = { can, linked: linkedPulls(await gh.openPulls()), parents: openParents(issues) };
      // My own lock is no reason it couldn't be taken: it is on what this command claimed.
      const mineOff = (i: WorkItem) => ({ ...i, labels: i.labels.filter((l) => labelNames({ labels: [l] })[0] !== AGENT_PREFIX + me) });
      const back = await cameBack(gh);
      const candidates: WorkItem[] = [];
      for (const issue of open.filter((i) => isReady(i) && (focused.of(i) || back(i)) && !whyNotClaimable(mineOff(i), ctx))) {
        if ((await gh.blockers(issue)).length || (!providers(issue).includes(me) && await isSweeps(gh, issue))) continue;
        candidates.push(issue);
      }
      ranked.push(...(await rankCandidates(gh, candidates, open)).map((r) => ({ ...r, repo: gh.repo, back: back(r.issue) })));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 403 && status !== 404) throw e;
    }
  }
  return ranked.sort((a, b) => Number(b.back) - Number(a.back) || byRank(a, b)).map(({ issue, repo, unblocks }) => ({ key: issue.number, repo, priority: issue.priority ?? 'none', unblocks }));
}

const QUEUE_KEPT = 20; // items of the queue a line carries

/**
 * What a tick chose from, for its next or more line. `ready`: how many
 * candidates each of its role's functions could take. For a role that starts
 * work items, `queue` too: the size of the queue of items it could start, its
 * first items, and where the job offered stood in it (null for a job that
 * starts no new item); the runner's refill reads its size. Each is left out
 * when it can't be read: never the line's cost. Read through the snapshots
 * the choice read last (`from`, as choose() reported it: fresh ones after a
 * lost claim), and counted under what its functions were asked for then, so
 * the line never counts what the choice no longer saw.
 */
export async function chosenFrom(
  role: Role,
  { views, asked }: ChosenFrom,
  out: JobFields,
  { me, can, wrote, skip }: { me: string; can: ReadonlySet<string>; wrote: ReadonlyMap<RepoName, ReadonlySet<number>>; skip: ReadonlySet<string> },
): Promise<Pick<CommandLine, 'queue' | 'rank' | 'ready'>> {
  const fields: Pick<CommandLine, 'queue' | 'rank' | 'ready'> = {};
  if (role.functions.some((f) => f.queues)) {
    try {
      const items = await queueOf(views, { me, can });
      const at = items.findIndex((i) => out.job === 'implement' && i.repo === out.repo && i.key === out.issue);
      Object.assign(fields, { queue: { size: items.length, items: items.slice(0, QUEUE_KEPT) }, rank: at < 0 ? null : at + 1 });
    } catch (e) {
      console.error(`events: queue: ${(e as Error).message}`);
    }
  }
  try {
    const except = out.repo ? { repo: out.repo, refs: [out.lock, out.pull, out.issue].filter((r): r is Ref => r != null) } : null;
    fields.ready = await role.ready(views, { me, can, wrote, skip, asked, except });
  } catch (e) {
    console.error(`events: ready: ${(e as Error).message}`);
  }
  return fields;
}
