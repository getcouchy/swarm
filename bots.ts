// A GitHub identity of its own for each agent (see README.md).
//
// Each agent name (codex, grok, claude-2…) gets a private GitHub App in the
// org, `<prefix><name>`, which comments, reviews and pushes as
// `<prefix><name>[bot]`. The prefix, the org and the first word of the
// variables below are the settings' `bots` (lib/config.ts): `acme-`, `acme`
// and `ACME`, say. Nothing here needs a dependency beyond Node 20+.
//
//   node ../swarm/bots.mjs create codex       make the app (two clicks in a browser)
//   node ../swarm/bots.mjs list               the apps made on this machine, and whether each is installed
//   node ../swarm/bots.mjs export codex       the secrets to give the agent's sandbox
//   node ../swarm/bots.mjs check [codex]      mint a token and list the repos it reaches
//   node ../swarm/bots.mjs token [codex]      a one-hour installation token
//   eval "$(node ../swarm/bots.mjs env [codex])"   GH_TOKEN, AGENT_NAME and the git author, as exports
//   node ../swarm/bots.mjs git-setup [codex]  this clone commits and pushes as the bot
//
// Leave the name out inside a sandbox that has the <ENV>_BOT_* variables
// `export` printed (SWARM_BOT_* unless `bots.env` says otherwise); with a
// name, the app is read from <ENV>_BOTS_DIR (~/.config/<env>-bots/<name>/).
// <ENV>_ORG names the org when `bots.org` doesn't.

import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './lib/config.ts';
import { isValidProvider } from './lib/rules.ts';
import {
  ENV, appName, botUserId, botsDir, convertManifest, credentialAnswer, envExports, exportBlock, gh, gitIdentity, identityFromEnv, installationToken,
  loadIdentity, manifest, orgInstallation, saveIdentity, tokenCache, writePrivate,
} from './lib/hosts/github/apps.ts';
import type { Identity } from './lib/hosts/github/apps.ts';
import { isEntry } from './lib/entry.ts';

// The token code is the GitHub adapter's (lib/hosts/github/apps.ts); this is its command line.

// ---- the CLI ----

function resolveIdentity(agent: string | undefined, env = process.env): Identity {
  if (agent) return loadIdentity(botsDir(env), agent);
  const id = identityFromEnv(env);
  if (!id) throw new Error(`name an agent, or set the ${ENV}_BOT_* variables \`bots.mjs export <name>\` prints`);
  return id;
}

function openBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try { spawn(cmd, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* print the URL instead */ }
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Run the manifest flow on localhost: one click to create, one to install. */
async function create(agent: string, { org, port, dir }: { org: string; port: number; dir: string }): Promise<Identity> {
  if (fs.existsSync(path.join(dir, agent, 'app.json'))) throw new Error(`${agent} already has an app in ${dir}`);
  const state = randomBytes(16).toString('hex');
  const redirectUrl = `http://127.0.0.1:${port}/callback`;
  const json = JSON.stringify(manifest(agent, { redirectUrl, org }));
  const action = `https://github.com/organizations/${org}/settings/apps/new?state=${state}`;
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', redirectUrl);
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><meta charset="utf-8"><title>Create ${appName(agent)}</title>
<form method="post" action="${action}"><input type="hidden" name="manifest" value="${escapeHtml(json)}">
<p>Creating the GitHub App <b>${appName(agent)}</b> in <b>${org}</b>…</p><button>Continue to GitHub</button></form>
<script>document.forms[0].submit()</script>`);
        return;
      }
      if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
      if (url.searchParams.get('state') !== state) { res.writeHead(400).end('state does not match; start again'); return; }
      if (!url.searchParams.get('code')) { res.writeHead(400).end('GitHub sent no code; start again'); return; }
      try {
        const app = await convertManifest(url.searchParams.get('code')!); // there is one: checked above
        let userId: number | null = null;
        try { userId = await botUserId(app.slug); } catch { /* `check` fills it in later */ }
        const id = saveIdentity(dir, agent, app, userId);
        const install = `https://github.com/apps/${app.slug}/installations/new`;
        res.writeHead(302, { Location: install }).end();
        console.log(`made ${app.slug} (app id ${app.id}); saved to ${path.join(dir, agent)}`);
        console.log(`\nNext, in the browser: install it on ${org} and pick its repositories (${install}).`);
        console.log(`Then: node ../swarm/bots.mjs check ${agent}`);
        server.close();
        resolve(id);
      } catch (e) {
        res.writeHead(500).end(String((e as Error).message));
        server.close();
        reject(e);
      }
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const start = `http://127.0.0.1:${port}/`;
      console.log(`Open ${start} if a browser doesn't open, and click "Create GitHub App for ${org}".`);
      openBrowser(start);
    });
  });
}

async function run(argv: string[], env = process.env, self = new URL(import.meta.url)) {
  const [cmd, ...rest] = argv;
  const flags: Record<string, string | undefined> = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=') as [string, string]));
  const [agent, ...more] = rest.filter((a) => !a.startsWith('--'));
  const dir = botsDir(env);
  // Asked for only by the commands that reach GitHub: git runs its credential helper for every host.
  const orgName = env[`${ENV}_ORG`] || config.bots.org;
  const needOrg = () => {
    if (!orgName) throw new Error(`no org: set \`bots.org\` in swarm.config.json, or ${ENV}_ORG`);
    return orgName;
  };
  if (agent && cmd !== 'git-credential' && !isValidProvider(agent)) {
    throw new Error(`"${agent}" is not an agent name: lower-case letters, digits and hyphens (see PROTOCOL.md)`);
  }

  switch (cmd) {
    case 'create':
      if (!agent) throw new Error('usage: bots.mjs create <agent>');
      if (appName(agent).length > 34) throw new Error(`"${agent}" is too long: GitHub caps app names at 34 characters, so a name may have 27`);
      await create(agent, { org: needOrg(), port: Number(flags.port ?? 8787), dir });
      return;
    case 'list': {
      const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'app.json'))) : [];
      if (!names.length) console.log(`no apps in ${dir}`);
      const org = names.length ? needOrg() : null;
      for (const name of names) {
        const id = loadIdentity(dir, name);
        const inst = await orgInstallation(id, { org }).catch((e: Error) => ({ error: e.message }));
        const state = inst?.error ? `error: ${inst.error}` : inst ? `installed (${inst.repository_selection} repositories)` : 'not installed';
        console.log(`${name.padEnd(20)} ${`${id.slug}[bot]`.padEnd(32)} app ${id.appId}  ${state}`);
      }
      return;
    }
    case 'export': {
      if (!agent) throw new Error('usage: bots.mjs export <agent>');
      const id = loadIdentity(dir, agent);
      if (!id.userId) throw new Error(`run check ${agent} first, so the export carries the bot's user id`);
      console.log(exportBlock(id));
      return;
    }
    case 'check': {
      const id = resolveIdentity(agent, env);
      if (!id.userId) {
        id.userId = await botUserId(id.slug);
        if (agent) {
          const file = path.join(dir, agent, 'app.json');
          writePrivate(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), userId: id.userId }, null, 2)}\n`);
        }
      }
      const { token } = await installationToken(id, { org: needOrg(), cache: tokenCache(id, env) });
      const { repositories } = await gh(fetch, 'GET', '/installation/repositories?per_page=100', { token });
      const who = gitIdentity(id);
      console.log(`${id.slug}[bot] for agent ${id.agent}`);
      console.log(`git author: ${who.name} <${who.email}>`);
      console.log(`repositories: ${repositories.map((r: { full_name: string }) => r.full_name).join(', ') || 'none; add some on the installation page'}`);
      return;
    }
    case 'token': {
      const id = resolveIdentity(agent, env);
      console.log((await installationToken(id, { org: needOrg(), cache: tokenCache(id, env) })).token);
      return;
    }
    case 'env': {
      const id = resolveIdentity(agent, env);
      console.log(envExports(id, (await installationToken(id, { org: needOrg(), cache: tokenCache(id, env) })).token, env));
      return;
    }
    case 'git-setup': {
      const id = resolveIdentity(agent, env);
      const { name, email } = gitIdentity(id);
      // The file the caller ran: the shim's path while there is one, so git configs keep naming it.
      const helper = `!node ${JSON.stringify(fileURLToPath(self))} git-credential${agent ? ` ${agent}` : ''}`;
      const git = (...a: string[]) => execFileSync('git', ['config', '--local', ...a], { stdio: ['ignore', 'pipe', 'inherit'] });
      git('user.name', name);
      git('user.email', email);
      try { git('--unset-all', 'credential.https://github.com.helper'); } catch { /* none set */ }
      git('--add', 'credential.https://github.com.helper', ''); // drop inherited helpers for github.com
      git('--add', 'credential.https://github.com.helper', helper);
      console.log(`this clone now commits as ${name} <${email}> and pushes with ${id.slug}'s token`);
      return;
    }
    case 'git-credential': {
      // git runs "<helper> get|store|erase" with the request on stdin.
      const action = more.at(-1) ?? agent;
      const named = agent && agent !== action ? agent : undefined;
      if (action !== 'get') return;
      const request = fs.readFileSync(0, 'utf8');
      const id = resolveIdentity(named, env);
      process.stdout.write(credentialAnswer(request, (await installationToken(id, { org: needOrg(), cache: tokenCache(id, env) })).token));
      return;
    }
    default:
      console.error(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
      process.exitCode = cmd ? 1 : 0;
  }
}

/** The command line: what the .mjs shim and a direct run call. `self` is the file the caller ran. */
export async function main(argv: string[], { self }: { self: URL } = { self: new URL(import.meta.url) }) {
  try {
    await run(argv, process.env, self);
  } catch (e) {
    console.error(`bots: ${(e as Error).message}`);
    process.exit(1);
  }
}

if (isEntry(import.meta)) await main(process.argv.slice(2), { self: new URL(import.meta.url) });
