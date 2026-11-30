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

/** This clone's credential helper for github.com: only ours, with the helpers it would inherit dropped. */
function setHelper(agent: string | undefined) {
  const helper = `!node ${JSON.stringify(fileURLToPath(import.meta.url))} git-credential${agent ? ` ${agent}` : ''}`;
  try { git('--unset-all', HELPER); } catch { /* none set */ }
  git('--add', HELPER, ''); // drop inherited helpers for github.com
  git('--add', HELPER, helper);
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
      // A helper an older git-setup wrote names bots.mjs, the shim: it mends itself to name this file
      // (docs/specs/2026-11-30-typescript.md, "Taking the shims out"), then answers as before.
      if (basename(fileURLToPath(self)) === 'bots.mjs') setHelper(named);
      if (action !== 'get') return;
      const request = fs.readFileSync(0, 'utf8');
      const id = resolveIdentity(named, env);
      process.stdout.write(credentialAnswer(request, (await installationToken(id, { org: orgOf(env), cache: tokenCache(id, env) })).token));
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
