// ui-review: walk merged work in a browser (docs/specs/2026-11-30-ui-review-after-merge.md).
// Pull requests merge as they always have. What a ui tick takes is a work
// item in Review that no ui-review has given a verdict since its last merge:
// an agent starts the app once on the base branch, walks the item's acceptance
// checks at desk and phone width, and gives a verdict. A pass stays in Review
// for the owner; a fail goes back to Todo, where `start` offers it as work
// that came back from QA. It gates no merge.
//
// Whether an item still waits is read from its labels alone (rules.ts,
// waitsForUiReview). The pull requests that shipped an item are read for the
// one a job is about, and for each that waits in a project: its work may be on
// the project's branch alone, where there is nothing to walk yet. Each is read
// once in a command, and so are a project's own.
//
// The order is by the sweep's record of each item's merge (verified.ts), the
// oldest first: that item holds the verified commit, so walking it is what
// moves the commit on. One read of the desk's comments gives every record.

import { readFileSync } from 'node:fs';
import { release } from '../locks.ts';
import {
  BASE_BRANCH, UI_VERDICTS, hoursSince, labelNames, providers, refText, requestKind, uiVerdictLabel, uiVerdictLabels, uiVerdictMarker,
  waitsForUiReview,
} from '../rules.ts';
import { PASSED, age, budgetSpent, lastLanding, passedOver, shippedBy, unlanded, url } from '../work.ts';
import { waitingSince } from '../verified.ts';
import { isKey } from '../trackers/index.ts';
import { FunctionUsage } from './usage.ts';
import { bodyText } from './verdicts.ts';
import { completion, inputs } from '../args.ts';
import type { UiReviewOffer } from './jobs.ts';
import type { ReadView } from '../client.ts';
import type { WorkItem } from '../trackers/types.ts';
import type { Landing, Shipped } from '../work.ts';
import type { Candidate, Skipped, Takeable, SwarmFunction } from './types.ts';

const NAME = 'ui-review';
const SECTION = 'Merged work waiting for a UI review';

/** What its done takes: the verdict, the commit walked, and what was checked; each with its own words when it's wrong. */
export const DONE = inputs({
  verdict: {
    kind: 'choice', values: UI_VERDICTS, required: true,
    message: `done --as=${NAME} takes --verdict=${UI_VERDICTS.join(', ').replace(/, ([^,]+)$/, ' or $1')}, --at=<the commit you walked>, and what you checked: --body=<file.md>, or its text after the work item.`,
  },
  at: {
    kind: 'value', pattern: /^[0-9a-f]{7,40}$/, required: true, hint: 'the commit you walked',
    message: `done --as=${NAME} needs --at=<commit>: the commit of ${BASE_BRANCH} the app you walked was built from (git rev-parse HEAD in its checkout).`,
  },
  body: {
    kind: 'file', orText: true, required: true, hint: 'what you checked.md',
    message: `done --as=${NAME} needs what you checked: --body=<file.md>, or its text after the work item. Name each acceptance check and what you saw.`,
  },
});

/**
 * The work items in Review that wait for a ui-review: the one whose merge is
 * oldest first, by the sweep's records. One the sweep has no record of yet (it
 * merged since the last run) comes after those, the one longest in Review
 * first (trackers/index.ts, inQA).
 */
async function waiting(view: ReadView): Promise<WorkItem[]> {
  const items = ((await view.inQA?.()) ?? []).filter(waitsForUiReview);
  const since = await waitingSince(view);
  const recorded = items.flatMap((item) => {
    const at = since(item);
    return at ? [{ item, at }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.item);
  return [...recorded, ...items.filter((i) => !since(i))];
}

/** What says an item's work can't be walked yet: it is on its project's branch, and no merge of the project has it. Null for any other. */
function notShipped(shipped: Shipped[]): string | null {
  const pending = unlanded(shipped);
  return pending && `#${pending.pull} merged into its project's branch, and no merged pull request from that branch into ${BASE_BRANCH} is found since: its work isn't known to be there to walk`;
}

/** The merge a walk must have in it, as a job and a refusal name it: the item's own, or the project's that shipped it. */
const merge = ({ pull }: Landing, shipped: Shipped[]) => {
  const own = shipped.findLast((s) => s.landed?.pull === pull)!.pull;
  return own === pull ? `#${pull}, its last merge` : `#${pull}, its project's, which shipped its last merge, #${own}`;
};

/** The job for one item that waits: what shipped it, and how to walk it. */
async function offerFor(view: ReadView, item: WorkItem): Promise<UiReviewOffer> {
  const shipped = await shippedBy(view, item);
  const last = lastLanding(shipped);
  const on = last?.sha ? `${BASE_BRANCH} at or after ${last.sha.slice(0, 7)} (${merge(last, shipped)})` : BASE_BRANCH;
  return {
    job: NAME, issue: item.number, title: item.title, ...url(item), labels: labelNames(item),
    shipped: shipped.map(({ pull, url: at, merged_at }) => ({ pull, url: at, merged_at })),
    ...(last?.sha ? { contains: last.sha } : {}),
    how: `Read ${item.number} with its comments (agent.ts show ${item.number}), and check first whatever an earlier failure says failed. Walk each of its acceptance checks in a browser as the repository's AGENTS.md says for a ui tick, on ${on}: the app this tick already has running will do if its commit contains that one. Walk at 1440×900 and at 390×844, save a screenshot of each check, and attach them (agent.ts attach ${item.number} <file.png>…). Then give your verdict with done, with the commit you walked as --at: pass (every check seen working), partial (nothing failed, but some checks couldn't be shown: say which; polish and out-of-scope bugs you found are filed with agent.ts create ${item.number} <file.md> --qa-feedback and make it no partial), not-judged (a browser can't show it at all), or fail (say which check, the steps to reproduce it and what you saw: that comment is all the builder who fixes it gets).`,
  };
}

export default {
  name: NAME,
  summary: 'walks merged work in a browser',
  jobs: [NAME],
  on: 'item',
  locks: true,
  passable: true,
  // The one stage it locks in: merged work, which no other function touches.
  holds: ['qa'],
  // Merged work is neither in focus nor outside it: see candidates().
  unfocused: true,
  wants: waitsForUiReview,

  /**
   * Every item that waits, whatever is in focus: merged work has left the
   * queue focus orders. One this agent holds already comes first (a lock left
   * by a tick that died); one another agent holds is theirs, and isn't listed.
   */
  async candidates(view, ctx) {
    const passed = passedOver(view, ctx.skip);
    const mine: Takeable<UiReviewOffer>[] = [];
    const free: Takeable<UiReviewOffer>[] = [];
    const skipped: Skipped[] = [];
    for (const item of await waiting(view)) {
      const held = providers(item);
      if (held.length && !held.includes(ctx.me)) continue;
      if (passed(item)) {
        skipped.push({ ref: item.number, why: PASSED, focus: null });
        continue;
      }
      let why: string | null = null;
      try {
        // Never two roles on the same work. A ui tick writes no PR, so this reads nothing for one.
        if (ctx.wrote.size && (await shippedBy(view, item)).some((p) => ctx.wrote.has(p.pull))) why = 'this session wrote a pull request that closes it';
        // Work on its project's branch alone, which done would refuse. Read only for an item in a project.
        else if (item.project) why = notShipped(await shippedBy(view, item));
      } catch (e) {
        if (budgetSpent(e)) throw e; // everyone's: each item after it would wait for the budget again
        why = `its pull requests can't be read (${(e as Error).message})`; // that item's trouble, not the others'
      }
      if (why) {
        skipped.push({ ref: item.number, why, focus: null });
        continue;
      }
      const isMine = held.includes(ctx.me);
      (isMine ? mine : free).push({ ref: item.number, why: null, focus: null, weight: 0, lock: item.number, ...(isMine ? { mine: true } : {}), offer: () => offerFor(view, item) });
    }
    return [...mine, ...free, ...skipped] satisfies Candidate<UiReviewOffer>[];
  },


  idle: () => 'no merged work waits for a ui-review',

  /**
   * `done <key> --as=ui-review --verdict=… --at=<commit> --body=<file>`: the
   * verdict as a comment that ends with the agent's marker, its label in place
   * of any earlier one, a failed item back to Todo, and the lock off. Refused
   * for a commit that lacks the item's last merge into the base branch, its
   * project's where it shipped with that (work.ts, lastLanding): a stale
   * checkout can't pass new work.
   */
  complete: completion(DONE, async (ref, { verdict, at, body }, { client, me, readFile = readFileSync }) => {
    if (!isKey(ref)) throw new FunctionUsage(`done --as=${NAME} is for a merged work item (ABC-12), not pull request ${ref}: a ui-review walks what merged.`);
    const text = bodyText(body, readFile);
    if (!text) throw new FunctionUsage(DONE.flags.body.message);
    const item = await client.issue(ref);
    if (!item) throw new FunctionUsage(`done --as=${NAME}: there is no work item ${ref}.`);
    if (item.stage !== 'qa' || requestKind(item)) throw new FunctionUsage(`${ref} is not merged work in Review (it is in ${item.stage}${requestKind(item) ? `, and waits for ${requestKind(item)}` : ''}): there is nothing to give a verdict on.`);
    const others = providers(item).filter((p) => p !== me);
    if (others.length) throw new FunctionUsage(`${ref} is held by ${others.join(', ')}: its walk is theirs.`);
    const shipped = await shippedBy(client, item);
    const early = notShipped(shipped);
    if (early) throw new FunctionUsage(`${ref} can't be given a verdict yet: ${early}.`);
    const last = lastLanding(shipped);
    if (last?.sha && client.contains) {
      let has: boolean;
      try {
        has = await client.contains(at, last.sha);
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e;
        throw new FunctionUsage(`--at=${at}: ${client.repo} has no such commit.`);
      }
      if (!has) throw new FunctionUsage(`--at=${at} doesn't contain ${last.sha.slice(0, 7)} (${merge(last, shipped)}), so it lacks work of ${ref}: walk it on ${BASE_BRANCH} at or after that commit.`);
    }
    await client.comment(ref, `${text}\n\n${uiVerdictMarker(me, verdict, at)}`);
    // The group takes one label, so the earlier verdict comes off first.
    for (const name of uiVerdictLabels(item).filter((n) => n !== uiVerdictLabel(verdict))) await client.removeLabel(ref, name);
    await client.addLabel(ref, uiVerdictLabel(verdict));
    const stage = verdict === 'fail' ? await client.setStage(ref, 'unstarted') : item.stage;
    await release(client, ref, me);
    return { issue: ref, verdict, at, stage, released: [ref] };
  }),

  /** Merged work that has waited longer than `limits.uiReview` for its walk. */
  async overdue(view, { now, limits }) {
    const out = [];
    for (const item of await waiting(view)) {
      // Since its last change, which is when it reached Review unless someone has edited it since.
      const since = item.updated_at ?? item.created_at;
      if (hoursSince(since, now) <= limits.uiReview) continue;
      out.push({ section: SECTION, key: `${NAME}:${item.number}`, line: `${refText(item.number)} ${item.title} has waited ${age(hoursSince(since, now))} in Review for a ui-review in a browser.`, number: item.number, agent: providers(item)[0] ?? '', since });
    }
    return out;
  },
} satisfies SwarmFunction<UiReviewOffer>;
