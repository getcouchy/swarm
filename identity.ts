// An agent acting as its own GitHub App, inside its sandbox (TICK.md, step 5).
// Every tick sets the agent up with these; a person makes and checks the apps
// with scripts/bots.ts. The token code is the GitHub adapter's
// (lib/hosts/github/apps.ts).
//
//   eval "$(node ../swarm/identity.ts env [codex])"   GH_TOKEN, AGENT_NAME and the git author, as exports
//   node ../swarm/identity.ts git-setup [codex]       this clone commits and pushes as the bot
//   node ../swarm/identity.ts git-credential [codex] get   git's credential helper: git-setup names it
//
// Leave the name out inside a sandbox that has the <ENV>_BOT_* variables
// `scripts/bots.ts export` printed (SWARM_BOT_* unless `bots.env` says
// otherwise); with a name, the app is read from <ENV>_BOTS_DIR on this machine.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidProvider } from './lib/rules.ts';
import { isEntry } from './lib/entry.ts';
import { credentialAnswer, envExports, gitIdentity, installationToken, orgOf, resolveIdentity, tokenCache, usageOf } from './lib/hosts/github/apps.ts';

const HELPER = 'credential.https://github.com.helper';
const git = (...a: string[]) => execFileSync('git', ['config', '--local', ...a], { stdio: ['ignore', 'pipe', 'inherit'] });

/** The helper line that runs this file for `agent` (the sandbox's own identity when there is none). */
const helperFor = (agent: string | undefined) => `!node ${JSON.stringify(fileURLToPath(import.meta.url))} git-credential${agent ? ` ${agent}` : ''}`;

/** This clone's credential helper for github.com: only ours, with the helpers it would inherit dropped. */
function setHelper(agent: string | undefined) {
  try { git('--unset-all', HELPER); } catch { /* none set */ }
  git('--add', HELPER, ''); // drop inherited helpers for github.com
  git('--add', HELPER, helperFor(agent));
}

/**
 * A helper an older git-setup wrote names bots.mjs, the shim: make this clone's
 * name this file instead (docs/specs/2026-11-30-typescript.md, "Taking the shims
 * out"). It is one write, so the config never stands without its helper, and it
 * is never the credential's cost: a config that can't be written now (another
 * git holds its lock, it is read-only, git ran the helper outside the clone) is
 * mended the next time. It says nothing, since git shows a helper's stderr to
 * the user.
 */
function mendHelper(agent: string | undefined) {
  const quiet = (...a: string[]) => execFileSync('git', ['config', '--local', ...a], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  try {
    if (!quiet('--get-all', HELPER).includes('bots.mjs')) return; // the helper that names it isn't this clone's own
    quiet('--replace-all', HELPER, helperFor(agent), 'bots\\.mjs');
  } catch { /* next time */ }
}

async function run(argv: string[], env: NodeJS.ProcessEnv, self: URL) {
  const [cmd, ...rest] = argv;
  const [agent, ...more] = rest.filter((a) => !a.startsWith('--'));
  if (agent && cmd !== 'git-credential' && !isValidProvider(agent)) {
    throw new Error(`"${agent}" is not an agent name: lower-case letters, digits and hyphens (see PROTOCOL.md)`);
  }
  switch (cmd) {
    case 'env': {
      const id = resolveIdentity(agent, env);
      console.log(envExports(id, (await installationToken(id, { org: orgOf(env), cache: tokenCache(id, env) })).token, env));
      return;
    }
    case 'git-setup': {
      const id = resolveIdentity(agent, env);
      const { name, email } = gitIdentity(id);
      git('user.name', name);
      git('user.email', email);
      setHelper(agent);
      console.log(`this clone now commits as ${name} <${email}> and pushes with ${id.slug}'s token`);
      return;
    }
    case 'git-credential': {
      // git runs "<helper> get|store|erase" with the request on stdin.
      const action = more.at(-1) ?? agent;
      const named = agent && agent !== action ? agent : undefined;
      try {
        if (action !== 'get') return;
        const request = fs.readFileSync(0, 'utf8');
        const id = resolveIdentity(named, env);
        process.stdout.write(credentialAnswer(request, (await installationToken(id, { org: orgOf(env), cache: tokenCache(id, env) })).token));
      } finally {
        // Run through bots.mjs, the shim: the answer first, then the config that names it mends itself.
        if (basename(fileURLToPath(self)) === 'bots.mjs') mendHelper(named);
      }
      return;
    }
    default:
      console.error(usageOf(fileURLToPath(import.meta.url)));
      process.exitCode = cmd ? 1 : 0;
  }
}

/** The command line: what the bots.mjs shim and a direct run call. `self` is the file the caller ran. */
export async function main(argv: string[], { self }: { self: URL } = { self: new URL(import.meta.url) }) {
  try {
    await run(argv, process.env, self);
  } catch (e) {
    console.error(`identity: ${(e as Error).message}`);
    process.exit(1);
  }
}

if (isEntry(import.meta)) await main(process.argv.slice(2), { self: new URL(import.meta.url) });
