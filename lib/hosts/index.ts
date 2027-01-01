// Code hosts behind one interface (docs/specs/2026-11-30-typescript.md, "Adapters"):
// where the pull requests are. GitHub is the one host today (hosts/github/). A new
// host is a module whose fromEnv(repo, env) returns an object with every method of
// HOST_METHODS, registered in HOSTS below; the contract test (test/hosts.test.ts,
// hostContract) holds it to this file, as providerContract holds a tracker.

import { config } from '../config.ts';
import type { RepoName } from '../refs.ts';
import type { CodeHost } from './types.ts';

/** Every method and field a code host has; hostContract checks each. */
export const HOST_METHODS: readonly (keyof CodeHost)[] = [
  'repo', 'dryRun', 'rateLimitRemaining', 'openPulls', 'closedPulls', 'pullsFrom', 'pull', 'reviews', 'createReview', 'dismissReview', 'checks', 'allChecks', 'commit',
  'branchHead', 'fileText', 'countMerged',
  'compare', 'contains', 'branches', 'createBranch', 'mergeBranch', 'createPull', 'markReady', 'statuses', 'setStatus', 'requiredChecks', 'enableAutoMerge', 'disableAutoMerge', 'mergePull', 'openIssues', 'labelled',
  'issue', 'addLabel', 'removeLabel', 'comments', 'comment', 'editComment', 'events', 'blockers', 'subIssues', 'labels', 'ensureLabel',
  'renameLabel', 'createIssue', 'editIssue',
];

/** Throws unless `h` has every method and field of the interface. */
export function assertHost(h: unknown): CodeHost {
  const host = h as Record<string, unknown> | null;
  const fields: readonly string[] = ['repo', 'dryRun'];
  const missing = HOST_METHODS.filter((m) => (fields.includes(m) ? !host || !(m in host) : typeof host?.[m] !== 'function'));
  if (missing.length) throw new Error(`code host is missing ${missing.join(', ')}`);
  return h as CodeHost;
}

/** The code hosts the tools can work in, by the name CODE_HOST picks (else the settings' `host`). */
export const HOSTS = {
  github: async (repo: RepoName, env: NodeJS.ProcessEnv) => (await import('./github/client.ts')).fromEnv(repo, env),
} satisfies Record<string, (repo: RepoName, env: NodeJS.ProcessEnv) => Promise<CodeHost>>;

const hosts: Record<string, (repo: RepoName, env: NodeJS.ProcessEnv) => Promise<CodeHost>> = HOSTS;

/** The home repository: GITHUB_REPOSITORY, else the first the settings name. Exits 2 when neither does. */
export function homeRepo(env: NodeJS.ProcessEnv = process.env): RepoName {
  const repo = env.GITHUB_REPOSITORY || config.repos[0];
  if (!repo) {
    console.error('GITHUB_REPOSITORY is not set and the settings name no repository: set it to owner/name, or list `repos` in swarm.config.json.');
    process.exit(2);
  }
  return repo;
}

/**
 * A repository's code host, from the environment: the home repository's, unless
 * told which. The repository and the credentials come from the same `env`.
 * Exits 2 for a host there isn't.
 */
export async function hostFromEnv(repo?: RepoName, env: NodeJS.ProcessEnv = process.env): Promise<CodeHost> {
  const which = repo ?? homeRepo(env);
  const name = env.CODE_HOST || config.host;
  const make = Object.hasOwn(hosts, name) ? hosts[name] : undefined;
  if (!make) {
    console.error(`CODE_HOST=${name}: no such code host (${Object.keys(hosts).join(', ')}).`);
    process.exit(2);
  }
  return assertHost(await make(which, env));
}

/**
 * The repositories one tick covers, the home repository first: AGENT_REPOS,
 * else the home repository and whatever else the settings list.
 */
export async function reposFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<CodeHost[]> {
  const first = homeRepo(env);
  const names = (env.AGENT_REPOS ?? [first, ...config.repos].join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  return Promise.all([...new Set(names)].map((repo) => hostFromEnv(repo, env)));
}
