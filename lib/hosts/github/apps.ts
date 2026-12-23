// GitHub App identities for the agents, and the tokens and git credentials they
// mint (docs/specs/2026-11-30-typescript.md, "Adapters": credentials stay in the
// adapter). Each agent name gets a private GitHub App in the org, `<prefix><name>`;
// scripts/bots.ts is the command line people make and check them with, and
// identity.ts the one an agent's sandbox uses them with.

import { createSign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../../config.ts';
import { isValidProvider } from '../../rules.ts';

/** GitHub's answer, as it sends it: the few fields read off it are named where they are read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = any;
type Fetch = typeof fetch;

/** An agent's GitHub App, as scripts/bots.ts saves and reads it. `pem` is its private key. */
export interface Identity {
  agent: string;
  appId: number;
  slug: string;
  clientId?: string;
  userId: number | null;
  htmlUrl?: string;
  pem: string;
}
/** The app GitHub's manifest flow makes. */
interface NewApp { id: number; slug: string; client_id: string; html_url: string; pem: string }
/** An installation token, and when it stops working. */
export interface Token { token: string; expires_at: string }
export interface TokenCache { read(): Token | null; write(t: Token): void }

const API = 'https://api.github.com';
const HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'swarm-bots' };

// The first word of every variable this tool reads and prints: SWARM_BOT_KEY, SWARM_BOTS_DIR, SWARM_ORG.
export const ENV = config.bots.env;
const botVar = (name: string) => `${ENV}_BOT_${name}`;

/** The app's name and its bot's login stem: `acme-codex` → `acme-codex[bot]`. */
export function appName(agent: string): string {
  if (!config.bots.prefix) throw new Error('the settings give no `bots.prefix`: set one in swarm.config.json ("acme-"), so each agent\'s app is named <prefix><agent>');
  return `${config.bots.prefix}${agent}`;
}

/** What an agent's app may do: the agent protocol and ordinary PR work, nothing org-wide. */
export const PERMISSIONS = {
  contents: 'write', // push branches
  pull_requests: 'write', // open PRs, review, comment on lines
  issues: 'write', // labels, claims, comments, the heartbeat
  workflows: 'write', // PRs that touch .github/workflows
  checks: 'read',
  statuses: 'read',
  actions: 'read', // read CI logs to fix a red PR
  metadata: 'read',
};

/** The manifest GitHub's "create from manifest" flow takes. */
export function manifest(agent: string, { redirectUrl, org }: { redirectUrl: string; org: string }) {
  return {
    name: appName(agent),
    url: `https://github.com/${org}`,
    description: `The ${agent} coding agent's identity in ${org}. Made by the swarm's scripts/bots.ts.`,
    public: false, // only this org can install it
    redirect_url: redirectUrl,
    hook_attributes: { url: `https://github.com/${org}`, active: false }, // no webhooks
    default_permissions: PERMISSIONS,
    default_events: [],
  };
}

const b64url = (buf: string | Buffer) => Buffer.from(buf).toString('base64url');

/** An app JWT (RS256, ten minutes, backdated a minute for clock drift). */
export function appJwt({ appId, pem, now = Date.now() }: { appId: number; pem: string; now?: number }): string {
  const iat = Math.floor(now / 1000) - 60;
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat, exp: iat + 600, iss: String(appId) }));
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(pem);
  return `${head}.${body}.${b64url(sig)}`;
}

/** The address GitHub credits a bot's commits to, so they link to its profile. */
export const botEmail = ({ slug, userId }: { slug: string; userId: number | null }) => `${userId}+${slug}[bot]@users.noreply.github.com`;

/** The git author and committer an identity's commits carry. */
export function gitIdentity(id: Pick<Identity, 'agent' | 'slug' | 'userId'>): { name: string; email: string } {
  if (!id.userId) throw new Error(`no bot user id for ${id.slug}; run: node ../swarm/scripts/bots.ts check ${id.agent}`);
  return { name: `${id.slug}[bot]`, email: botEmail(id) };
}

export async function gh(fetchImpl: Fetch, method: string, url: string, { token, jwt, body }: { token?: string; jwt?: string; body?: unknown } = {}): Promise<Data> {
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : jwt ? { Authorization: `Bearer ${jwt}` } : {};
  const res = await fetchImpl(url.startsWith('http') ? url : `${API}${url}`, {
    method,
    headers: { ...HEADERS, ...auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    throw Object.assign(new Error(`${method} ${url}: ${res.status} ${await res.text()}`), { status: res.status });
  }
  return res.status === 204 ? null : res.json();
}

/** Trade the manifest flow's one-time code for the new app: id, slug, pem… */
export const convertManifest = (code: string, { fetchImpl = fetch }: { fetchImpl?: Fetch } = {}): Promise<NewApp> =>
  gh(fetchImpl, 'POST', `/app-manifests/${encodeURIComponent(code)}/conversions`);

/** The bot account's user id, which its commit email needs. */
export async function botUserId(slug: string, { fetchImpl = fetch }: { fetchImpl?: Fetch } = {}): Promise<number> {
  return (await gh(fetchImpl, 'GET', `/users/${encodeURIComponent(`${slug}[bot]`)}`)).id;
}

/** The app's installation on the org, or null if it isn't installed yet. */
export async function orgInstallation(
  id: Pick<Identity, 'appId' | 'pem'>,
  { org, fetchImpl = fetch, now = Date.now() }: { org: string | null; fetchImpl?: Fetch; now?: number },
): Promise<Data | null> {
  try {
    return await gh(fetchImpl, 'GET', `/orgs/${org}/installation`, { jwt: appJwt({ ...id, now }) });
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

/** Look up the current installation without minting a token or trusting a cached ID. */
export async function installationId(
  id: Pick<Identity, 'appId' | 'pem' | 'slug'>,
  { org, fetchImpl = fetch, now = Date.now() }: { org: string; fetchImpl?: Fetch; now?: number },
): Promise<number> {
  const inst = await orgInstallation(id, { org, fetchImpl, now });
  if (!inst) throw new Error(`${id.slug} is not installed on ${org}: https://github.com/apps/${id.slug}/installations/new`);
  if (!Number.isSafeInteger(inst.id) || inst.id <= 0) throw new Error(`invalid installation ID for ${id.slug} on ${org}`);
  return inst.id;
}

/**
 * A one-hour installation token for the org, reused from `cache` while it has
 * five minutes left.
 */
export async function installationToken(
  id: Pick<Identity, 'appId' | 'pem' | 'slug'>,
  { org, fetchImpl = fetch, now = Date.now(), cache }: { org: string; fetchImpl?: Fetch; now?: number; cache?: TokenCache | null },
): Promise<Token> {
  const cached = cache?.read();
  if (cached?.token && Date.parse(cached.expires_at) - now > 5 * 60_000) return cached;
  const installId = await installationId(id, { org, fetchImpl, now });
  const tok = await gh(fetchImpl, 'POST', `/app/installations/${installId}/access_tokens`, { jwt: appJwt({ ...id, now }) });
  const out: Token = { token: tok.token, expires_at: tok.expires_at };
  cache?.write(out);
  return out;
}

// ---- where identities live ----

export const botsDir = (env = process.env) => env[`${ENV}_BOTS_DIR`] || path.join(os.homedir(), '.config', `${ENV.toLowerCase()}-bots`);

export function writePrivate(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/** Save a new app: app.json (ids, no secrets) and private-key.pem, both 0600. */
export function saveIdentity(dir: string, agent: string, app: NewApp, userId: number | null): Identity {
  const id = { agent, appId: app.id, slug: app.slug, clientId: app.client_id, userId, htmlUrl: app.html_url };
  writePrivate(path.join(dir, agent, 'app.json'), `${JSON.stringify(id, null, 2)}\n`);
  writePrivate(path.join(dir, agent, 'private-key.pem'), app.pem);
  return { ...id, pem: app.pem };
}

export function loadIdentity(dir: string, agent: string): Identity {
  const base = path.join(dir, agent);
  if (!fs.existsSync(path.join(base, 'app.json'))) {
    throw new Error(`no app for ${agent} in ${dir}; make one with: node ../swarm/scripts/bots.ts create ${agent}`);
  }
  const id = JSON.parse(fs.readFileSync(path.join(base, 'app.json'), 'utf8'));
  return { ...id, pem: fs.readFileSync(path.join(base, 'private-key.pem'), 'utf8') };
}

/** The <ENV>_BOT_* lines a sandbox needs, the key base64'd onto one line. */
export function exportBlock(id: Identity, installId: number): string {
  return [
    `${botVar('AGENT')}=${id.agent}`,
    `${botVar('APP_ID')}=${id.appId}`,
    `${botVar('INSTALLATION_ID')}=${installId}`,
    `${botVar('SLUG')}=${id.slug}`,
    `${botVar('USER_ID')}=${id.userId ?? ''}`,
    `${botVar('KEY')}=${Buffer.from(id.pem).toString('base64')}`,
  ].join('\n');
}

/** An identity from the <ENV>_BOT_* variables, or null if they aren't set. */
export function identityFromEnv(env = process.env): Identity | null {
  const get = (name: string) => env[botVar(name)];
  if (!get('APP_ID') || !get('KEY')) return null;
  const agent = get('AGENT');
  if (!isValidProvider(agent)) throw new Error(`${botVar('AGENT')} is missing or not an agent name; set all the lines \`scripts/bots.ts export\` prints`);
  const key = get('KEY')!.trim(); // set, or it returned above
  return {
    agent,
    appId: Number(get('APP_ID')),
    slug: get('SLUG') || appName(agent),
    userId: get('USER_ID') ? Number(get('USER_ID')) : null,
    pem: key.startsWith('-----BEGIN') ? key.replace(/\\n/g, '\n') : Buffer.from(key, 'base64').toString('utf8'),
  };
}

/**
 * Shell exports that make gh, the agent tools and git act as the bot. The
 * prompt names the agent (PROTOCOL.md), so a different AGENT_NAME already set is
 * an error, not something to overwrite.
 */
export function envExports(id: Identity, token: string, env = process.env): string {
  if (env.AGENT_NAME && env.AGENT_NAME !== id.agent) {
    throw new Error(`AGENT_NAME is ${env.AGENT_NAME} but these secrets are ${id.slug}'s (agent ${id.agent}); give this agent its own bot`);
  }
  const { name, email } = gitIdentity(id);
  const q = (v: string) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  const vars: [string, string][] = [
    ['GH_TOKEN', token],
    ['GITHUB_TOKEN', token],
    ['AGENT_NAME', id.agent],
    ['GIT_AUTHOR_NAME', name],
    ['GIT_AUTHOR_EMAIL', email],
    ['GIT_COMMITTER_NAME', name],
    ['GIT_COMMITTER_EMAIL', email],
  ];
  return vars.map(([k, v]) => `export ${k}=${q(v)}`).join('\n');
}

/** git's credential-helper answer: the token for github.com, nothing for other hosts. */
export function credentialAnswer(request: string, token: string): string {
  const fields = Object.fromEntries(request.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  if (fields.host && fields.host !== 'github.com') return '';
  return `username=x-access-token\npassword=${token}\n`;
}

/** A directory only this user can use, or null: it must be ours, a real directory and 0700. */
export function privateDir(dir: string): string | null {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir);
    const mine = typeof process.getuid !== 'function' || st.uid === process.getuid();
    return st.isDirectory() && mine && (st.mode & 0o077) === 0 ? dir : null;
  } catch {
    return null;
  }
}

/**
 * Where a token is cached: beside the app on the machine that made it, else in
 * <ENV>_BOTS_DIR/tokens/ (never a shared temp directory). With no private
 * place to put it, nothing is cached and every call mints.
 */
export function tokenCache(id: Pick<Identity, 'agent' | 'appId'>, env = process.env): TokenCache | null {
  const local = id.agent && fs.existsSync(path.join(botsDir(env), id.agent, 'app.json'));
  const dir = privateDir(local ? path.join(botsDir(env), id.agent) : path.join(botsDir(env), 'tokens'));
  if (!dir) return null;
  const file = path.join(dir, local ? 'token.json' : `${id.appId}.json`);
  return {
    read: () => {
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || (st.mode & 0o077) !== 0) return null;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch { return null; }
    },
    write: (t: Token) => {
      fs.rmSync(file, { force: true }); // never write through a link someone left
      fs.writeFileSync(file, JSON.stringify(t), { mode: 0o600, flag: 'wx' });
    },
  };
}

/** The identity a command is for: the named agent's app on this machine, else the sandbox's <ENV>_BOT_* variables. */
export function resolveIdentity(agent: string | undefined, env: NodeJS.ProcessEnv = process.env): Identity {
  if (agent) return loadIdentity(botsDir(env), agent);
  const id = identityFromEnv(env);
  if (!id) throw new Error(`name an agent, or set the ${ENV}_BOT_* variables \`scripts/bots.ts export <name>\` prints`);
  return id;
}

/** The org the apps are in: <ENV>_ORG, else the settings' `bots.org`. Asked for only by what reaches GitHub. */
export function orgOf(env: NodeJS.ProcessEnv = process.env): string {
  const org = env[`${ENV}_ORG`] || config.bots.org;
  if (!org) throw new Error(`no org: set \`bots.org\` in swarm.config.json, or ${ENV}_ORG`);
  return org;
}

/** The usage a command line prints: the comment its file starts with. */
export const usageOf = (file: string) => fs.readFileSync(file, 'utf8').split('\n').slice(1)
  .filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');
