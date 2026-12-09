// An agent's side of the multi-provider protocol (see PROTOCOL.md).
// Run it from the checkout you work in, with this repository cloned beside it:
//
//   node ../swarm/agent.ts next             what to do now, as JSON; claims the issue it hands out.
//                                                First it fast-forwards a clean main to origin/main and, if
//                                                that moved, starts again on the new code. A checkout that is
//                                                dirty, on another branch, or ahead of origin is left alone
//                                                and is itself the job (`checkout`): nothing is claimed or
//                                                offered until it is dealt with. AGENT_NO_SYNC=1 skips this.
//
// Whatever the command, if this clone of the tools differs from origin/main's
// (an old clone, or the branch of a swarm PR), origin/main's copy is run
// instead, from a temporary directory.
//   node ../swarm/agent.ts next --look      the same, without claiming
//   node ../swarm/agent.ts waiting [role]   the job a tick of the role (else AGENT_ROLE's) would be handed now,
//                                                or why there is none; only reads: no heartbeat, no lock, and
//                                                AGENT_NAME is optional (set, the items it holds count as its own)
//   node ../swarm/agent.ts candidates [role]   every work item and PR each of the role's functions could act on, in its
//                                                order: `why` null when it can be taken, else why not; reads only, as waiting
//   node ../swarm/agent.ts more --started=<ISO time> [--wrote=12,15] [--skip=ABC-12,57]
//                                                after any job: the next one, while the tick has time left;
//                                                --wrote lists the PRs this session wrote, which it won't review;
//                                                --skip, the work items and PRs it passed over, not to offer again
//   node ../swarm/agent.ts finish           the end of the tick: take my lock off everything
//   node ../swarm/agent.ts claim ABC-12   lock one work item (by key) or PR (by number)
//   node ../swarm/agent.ts release ABC-12 "why"   unlock it, with a comment
//   node ../swarm/agent.ts needs-human ABC-12 "question"
//                                                hand it to a person: the comment, then swarm/needs-human
//   node ../swarm/agent.ts hold 57 "what it waits for"
//                                                hold a PR's merge: the comment, then swarm/hold
//   node ../swarm/agent.ts done 57 --verdict=ok --body=review.md
//                                                a job done, as its function says (--as=<function>, else the
//                                                item's): a review's verdict posted with its marker, a pm's or
//                                                architect's submit, else the lock off; each job carries its own
//   node ../swarm/agent.ts show ABC-12      a work item as Markdown, with its comments and attachments
//   node ../swarm/agent.ts verified         the newest commit on the base branch with no unwalked or failed work in it,
//                                            as the sweep last recorded it (lib/verified.ts); needs no AGENT_NAME,
//                                            and exits 1 when there is none to give
//   node ../swarm/agent.ts images ABC-12    download its description's images and its attachments to read
// Every tick also has describe, create, blocked-by, labels, attach and
// submit on a work item (breakdown.ts; PROTOCOL.md, "PM ticks"), and each
// function's own commands (lib/functions/): file-design and return-design are
// breakdown's, and return-design hands a design back to tech-design.
//
// Work items are in the tracker (lib/trackers/) and pull requests on the code host (lib/hosts/).
// A tick covers every repository in AGENT_REPOS (default: GITHUB_REPOSITORY and
// the others the settings list), and each job names its `repo`. For a PR in another
// repository than the first, write it with the repository:
// `claim acme/api#12`, `--wrote=12,acme/api#15`.
//
// The settings (the repositories, the labels' names, a tick's times) are in
// swarm.config.json beside this file, or the file SWARM_CONFIG names
// (lib/config.ts). The variables below are each tick's own, and win.
//
// AGENT_NAME is this agent's name (codex, grok, claude-2…), which makes its
// label swarm/agent/<name>; AGENT_CAN lists what its sandbox has, matching
// swarm/needs/* labels ("ios-sim,design"); AGENT_ROLE is the tick's role
// (PROTOCOL.md, "Roles"), one of the settings' `roles`: by default general
// when unset, builder ("Builder ticks"), pm ("PM ticks") or architect
// (ARCHITECT.md), and a role's `aliases` still work (focus for builder,
// task-breakdown and shape for pm). `node agent.ts roles` prints them, and the functions they run.
// AGENT_TICK_MINUTES and AGENT_TICK_CEILING are the tick's limit and
// ceiling, in minutes (PROTOCOL.md, "When a tick ends"; the role's `tick`,
// else the settings' `tick`, when unset: 20 and 45 by default).
// Needs GITHUB_TOKEN and GITHUB_REPOSITORY (else the settings' first repository), and
// the work item tracker's credentials (Linear's: lib/trackers/linear/).
// TICK_EVENTS_FILE, when set, gets one JSON line per command that ran: the
// job, the queue it came from, the locks taken and released, the handoff, the
// GitHub requests left (commands.ts).

import { spawnSync } from 'node:child_process';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, UsageError, writeEvent } from './lib/commands.ts';
import { reposFromEnv } from './lib/hosts/index.ts';
import { providerFromEnv } from './lib/trackers/index.ts';
import { joinClient } from './lib/client.ts';
import { mendClone, syncHere, toolsCommit, toolsDir, toolsFromMain } from './lib/preflight.ts';
import { config } from './lib/config.ts';
import { isValidProvider } from './lib/rules.ts';
import { rolesFrom } from './lib/roles/index.ts';
import type { Roles } from './lib/roles/index.ts';
import { timeCommand } from './lib/timing.ts';
import { isEntry } from './lib/entry.ts';

/**
 * How the agent ran this script, for the `then` commands it prints: the file it
 * ran, from where it ran it. A copy run from
 * origin/main is handed the original's path in SWARM_ENTRY.
 */
export const entryOf = (self: URL, { cwd = process.cwd(), env = process.env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
  env.SWARM_ENTRY || relative(cwd, fileURLToPath(self));

/** The command line. */
export async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  let roles: Roles;
  try {
    roles = rolesFrom(config, process.env); // a role that runs a function there isn't stops every command
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  if (cmd === 'roles') {
    // The roles this clone's settings define, for an operator or a runner's check; needs no name or token.
    // `functions`: every function some role runs, each once, which the sweep and the reviewed status take
    // to be in use; a runner checks that each has a tick to run it.
    console.log(JSON.stringify({ default: roles.default.name, roles: config.roles, functions: roles.functionsInUse().map((f) => f.name) }, null, 2));
    process.exit(0);
  }
  const me = process.env.AGENT_NAME || process.env.AGENT_PROVIDER; // the old variable still works
  // `verified`, `waiting` and `candidates` only read, and a person or script runs them: they need no name.
  if (cmd !== 'verified' && !((cmd === 'waiting' || cmd === 'candidates') && !me) && !isValidProvider(me)) {
    console.error('Set AGENT_NAME to your name: lower-case letters, digits and hyphens (codex, grok, claude-2).');
    process.exit(2);
  }
  // Before anything that reaches the network: the fetch below can hang too.
  timeCommand(process.env.TICK_EVENTS_FILE, cmd ?? ''); // with no command, the line says so, as the runner reads it
  const can = new Set((process.env.AGENT_CAN ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const roleName = ((cmd === 'waiting' || cmd === 'candidates') && args[0]) || process.env.AGENT_ROLE;
  const role = roleName ? roles.get(roleName) : roles.default;
  if (!role) {
    // Not a quiet fall back to a general tick: an architect told to run as `architekt` would start building.
    console.error(`AGENT_ROLE=${roleName}: no such role. Leave it unset for a general tick, or set one of: ${roles.all().map((r) => r.name).join(', ')}.`);
    process.exit(2);
  }
  // How the agent ran this script, for the `then` commands it prints; a copy run
  // from origin/main is handed the original's path.
  const entry = entryOf(new URL(import.meta.url));
  // A copy run from origin/main for an old clone: it brings that clone forward, so the handing off stops.
  // A clone it has to leave alone hears so once, by a note the copy keeps in its own directory.
  if (process.env.AGENT_TOOLS_FROM_MAIN && process.env.SWARM_ENTRY) {
    const mended = mendClone(resolve(process.env.SWARM_ENTRY), undefined, { marks: dirname(toolsDir) });
    if (mended) console.error(mended);
  }
  // Every command runs origin/main's tools, whatever branch this checkout is on:
  // a PR branch carries the tools from when it was cut, and those may read the
  // labels by rules that have since changed. AGENT_NO_SYNC=1 turns this off.
  if (!process.env.AGENT_NO_SYNC && !process.env.AGENT_TOOLS_FROM_MAIN) {
    let current = null;
    try {
      current = toolsFromMain();
    } catch (e) {
      console.error(`tools: ${(e as Error).message.split('\n')[0]}`); // not a git checkout, or no network: carry on with these
    }
    if (current) {
      console.error("tools: this clone of the swarm's tools differs from origin/main's; running origin/main's. To run local edits to the tools, set AGENT_NO_SYNC=1.");
      const again = spawnSync(process.execPath, [current, ...argv], { stdio: 'inherit', env: { ...process.env, AGENT_TOOLS_FROM_MAIN: '1', SWARM_ENTRY: entry } });
      process.exit(again.status ?? 1);
    }
  }

  const clients = await Promise.all((await reposFromEnv()).map(async (gh) => joinClient(gh, await providerFromEnv(gh.repo))));

  let checkout = null;
  if (cmd === 'next' && !process.env.AGENT_NO_SYNC) {
    try {
      checkout = syncHere();
    } catch (e) {
      console.error(`preflight: ${(e as Error).message.split('\n')[0]}`); // not a git checkout, or no network: carry on
    }
    if (checkout?.state === 'updated') {
      // The rules and this tool just changed under us: run the new copy.
      console.error(`preflight: main ${checkout.from} -> ${checkout.to}; starting again on the new code. Re-read the repository's AGENTS.md if it changed.`);
      const again = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, AGENT_NO_SYNC: '1' } });
      process.exit(again.status ?? 1);
    }
  }
  let result;
  try {
    // Only `verified`, `waiting` and `candidates` run without a name; with none, nothing counts as held by it.
    result = await run(cmd ?? '', args, { clients, me: me ?? '', can, role, entry, checkout, swarm: toolsCommit() });
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message);
    process.exit(2);
  }
  const { out, event } = result;
  console.log(JSON.stringify(out, null, 2));
  await writeEvent(process.env.TICK_EVENTS_FILE, event);
  if (out.claimed === false || out.labelled === false || out.commit === null) process.exit(1);
}

if (isEntry(import.meta)) await main(process.argv.slice(2));
