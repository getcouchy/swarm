// The CodeHost for GitHub (hosts/types.ts): a small REST and GraphQL client for
// the agent tools. fromEnv() takes its token from GITHUB_TOKEN_COMMAND when that is
// set, else GITHUB_TOKEN (or GH_TOKEN); DRY_RUN=true logs writes without making
// them. hosts/index.ts picks it by the `host` setting.

import { execSync } from 'node:child_process';
import { BASE_BRANCH, MERGE_METHOD, bodyBlockers, oldName, verdictIn } from '../../rules.ts';
import type { CodeHost } from '../types.ts';
import type { GitHubPull } from './types.ts';

/**
 * A REST or GraphQL answer from GitHub, as the method that asked for it reads it. The types
 * every caller sees are CodeHost's (hosts/types.ts); this names what each method reads on
 * the way there. The one loose type in the adapter.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = any;

/** An error from GitHub: its status, so a 404 can mean "none". */
type HttpError = Error & { status?: number };

/** What client() takes. */
export interface GitHubOptions {
  token: string;
  repo: string;
  dryRun?: boolean;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
}

export function client({ token, repo, dryRun = false, log = console.error, fetchImpl = fetch }: GitHubOptions): CodeHost {
  let remaining: number | null = null; // requests left in the token's hour, as the last response gave it
  async function api(method: string, path: string, body?: unknown): Promise<Data> {
    const url = path.startsWith('http') ? path : `https://api.github.com${path.startsWith('/repos') ? path : `/repos/${repo}${path}`}`;
    if (dryRun && method !== 'GET') {
      log(`[dry run] ${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      return null;
    }
    for (let attempt = 1; ; attempt++) {
      const res = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const left = res.headers?.get?.('x-ratelimit-remaining');
      if (left != null) remaining = Number(left);
      // GitHub's 5xx usually pass in a moment. Only a read is asked again: a write may have happened all the same.
      if (res.status >= 500 && method === 'GET' && attempt < 3) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
        continue;
      }
      if (!res.ok) {
        const err: HttpError = new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
        err.status = res.status;
        throw err;
      }
      return res.status === 204 ? null : res.json();
    }
  }

  /**
   * A GraphQL call. GitHub answers a refused mutation with 200 and `errors`,
   * which this throws, with the status 403 when the token may not do it.
   */
  async function graphql(query: string, variables: Record<string, unknown>): Promise<Data> {
    const res = await api('POST', 'https://api.github.com/graphql', { query, variables });
    if (res?.errors?.length) {
      type GraphQLError = { message: string; type?: string };
      const err: HttpError = new Error(`graphql: ${res.errors.map((e: GraphQLError) => e.message).join('; ')}`);
      err.status = res.errors.some((e: GraphQLError) => e.type === 'FORBIDDEN' || /permission|not authorized|access/i.test(e.message ?? '')) ? 403 : 422;
      throw err;
    }
    return res?.data ?? null;
  }

  async function all(path: string): Promise<Data[]> {
    const out: Data[] = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let page = 1; ; page++) {
      const batch = await api('GET', `${path}${sep}per_page=100&page=${page}`);
      const rows = Array.isArray(batch) ? batch : (batch.check_runs ?? []);
      out.push(...rows);
      if (rows.length < 100) return out;
    }
  }

  const enc = encodeURIComponent;
  /**
   * Open issues and PRs carrying every one of `labels`, oldest first. A swarm
   * label is also looked for under the name it had before the namespace, so
   * the lists are whole while old labels are still about.
   */
  async function withLabels(labels: string[], more = ''): Promise<Data[]> {
    const sets = labels.reduce<string[][]>((acc, l) => acc.flatMap((set) => [l, oldName(l)].filter((n): n is string => Boolean(n)).map((name) => [...set, name])), [[]]);
    const seen = new Map<number, Data>();
    for (const set of sets) {
      const q = [set.length ? `labels=${set.map(enc).join(',')}` : '', more].filter(Boolean).join('&');
      for (const i of await all(`/issues?state=open${q ? `&${q}` : ''}`)) seen.set(i.number, i);
    }
    return sets.length > 1 ? [...seen.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)) : [...seen.values()];
  }
  const writers = new Map<string, Promise<boolean>>(); // login -> whether it may write here, asked once per run
  const canWrite = (login: string): Promise<boolean> => {
    if (!writers.has(login)) {
      writers.set(login, api('GET', `/collaborators/${enc(login)}/permission`).then((p: Data) => ['admin', 'write'].includes(p.permission), (e: HttpError) => {
        // Only "no such collaborator" is an answer. Any other failure is thrown: read as a no, it would turn every verdict off.
        if ((e as HttpError).status === 404) return false;
        throw e;
      }));
    }
    return writers.get(login)!;
  };
  const required = new Map<string, Promise<string[]>>(); // branch -> its required checks, read once per run
  async function readRequired(branch: string): Promise<string[]> {
    try {
      return (await all(`/rules/branches/${enc(branch)}`))
        .filter((r) => r.type === 'required_status_checks')
        .flatMap((r) => r.parameters.required_status_checks.map((c: { context: string }) => c.context));
    } catch (e) {
      if ((e as HttpError).status === 404 || (e as HttpError).status === 403) return [];
      throw e;
    }
  }
  const states = new Map<string, Data>(); // issue path -> state, for one run
  // The GraphQL id of every pull request this client has returned: auto-merge takes a number, and its
  // mutations take the id. A number it has never returned is read once to find it.
  const ids = new Map<number, string>();
  const remember = <T extends Data>(pulls: T): T => {
    for (const p of Array.isArray(pulls) ? pulls : [pulls]) if (p?.node_id) ids.set(p.number, p.node_id);
    return pulls;
  };
  const pull = async (n: number): Promise<GitHubPull> => remember(await api('GET', `/pulls/${n}`));
  const idOf = async (n: number) => ids.get(n) ?? (await pull(n)).node_id;
  const compare = (base: string, head: string) => api('GET', `/compare/${base}...${head}?per_page=1`);
  return {
    repo,
    dryRun,
    /** GitHub API requests left in the token's hour, or null before the first response. */
    rateLimitRemaining: () => remaining,
    /** Open issues (no PRs) carrying every one of `labels`, oldest first. */
    openIssues: async (labels = []) => (await withLabels(labels, 'sort=created&direction=asc')).filter((i) => !i.pull_request),
    /** Open issues and pull requests carrying a label. */
    labelled: (label) => withLabels([label]),
    labels: () => all('/labels'),
    renameLabel: (name, to) => api('PATCH', `/labels/${enc(name)}`, { new_name: to }),
    openPulls: async () => remember(await all('/pulls?state=open&sort=created&direction=asc')),
    /** The 50 most recently updated closed pull requests, merged or not. */
    closedPulls: async () => remember(await api('GET', '/pulls?state=closed&sort=updated&direction=desc&per_page=50')),
    pullsFrom: async (branch) => remember(await api('GET', `/pulls?state=closed&base=${enc(BASE_BRANCH)}&head=${enc(`${repo.split('/')[0]}:${branch}`)}&sort=created&direction=desc&per_page=100`)),
    issue: (n) => api('GET', `/issues/${n}`),
    addLabel: (n, name) => api('POST', `/issues/${n}/labels`, { labels: [name] }),
    removeLabel: async (n, name) => {
      // Under its old name too, in case that is how it was put on.
      for (const label of [name, oldName(name)].filter((x): x is string => Boolean(x))) {
        try {
          await api('DELETE', `/issues/${n}/labels/${enc(label)}`);
        } catch (e) {
          if ((e as HttpError).status !== 404) throw e; // already gone
        }
      }
    },
    comments: (n) => all(`/issues/${n}/comments`),
    comment: (n, body) => api('POST', `/issues/${n}/comments`, { body }),
    editComment: (id, body) => api('PATCH', `/issues/comments/${id}`, { body }),
    events: (n) => all(`/issues/${n}/events`),
    /** A PR's reviews, and the comments that carry a verdict: an agent may leave its verdict in either. */
    reviews: async (n) => {
      const [reviews, comments] = await Promise.all([all(`/pulls/${n}/reviews`), all(`/issues/${n}/comments`)]);
      const said = [...reviews, ...comments.filter((c) => verdictIn(c.body)).map((c) => ({ ...c, state: 'COMMENTED', submitted_at: c.created_at }))];
      return Promise.all(said.map(async (r) => (r.user?.type !== 'User' ? r : { ...r, trusted: await canWrite(r.user.login) })));
    },
    checks: (sha) => all(`/commits/${sha}/check-runs`),
    /** Every run, not only the latest of each name: a skipped one hides a real one. */
    allChecks: (sha) => all(`/commits/${sha}/check-runs?filter=all`),
    commit: (sha) => api('GET', `/commits/${sha}`),
    /** The commit at the head of `branch`. */
    branchHead: async (branch = BASE_BRANCH) => (await api('GET', `/git/ref/heads/${branch.split('/').map(enc).join('/')}`)).object.sha,
    /** A file's text at `ref`, or null where it has none. */
    fileText: async (path, ref = BASE_BRANCH) => {
      try {
        const f = await api('GET', `/contents/${path.split('/').map(enc).join('/')}?ref=${enc(ref)}`);
        return Buffer.from(f.content ?? '', f.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
      } catch (e) {
        if ((e as HttpError).status === 404) return null;
        throw e;
      }
    },
    /** How many pull requests merged here since `since` (ISO) carried `label`: one search request. */
    countMerged: async ({ label, since }) => (await api('GET', `https://api.github.com/search/issues?per_page=1&q=${enc(`repo:${repo} is:pr is:merged label:"${label}" merged:>=${since.slice(0, 10)}`)}`)).total_count,
    /** How `head` stands to `base`: { status: 'ahead' | 'behind' | 'identical' | 'diverged', ahead_by, behind_by, files }. A commit GitHub doesn't know is a 404. `per_page` pages the commits, not the files. */
    compare,
    /** Whether commit `head` has commit `base` in its history (or is it). */
    contains: async (head, base) => ['ahead', 'identical'].includes((await compare(base, head)).status),
    branches: async (prefix) => (await all(`/git/matching-refs/heads/${prefix}`)).map((r: { ref: string }) => r.ref.replace(/^refs\/heads\//, '')),
    createBranch: (name, sha) => api('POST', '/git/refs', { ref: `refs/heads/${name}`, sha }),
    /** GitHub answers 201 with the merge commit, 204 when `base` has `head` already, and 409 on a conflict. */
    mergeBranch: async (base, head, message) => {
      try {
        return (await api('POST', '/merges', { base, head, commit_message: message })) ? 'merged' : 'up to date';
      } catch (e) {
        if ((e as HttpError).status === 409) return 'conflict';
        throw e;
      }
    },
    createPull: ({ title, head, base, body, draft = false }) => api('POST', '/pulls', { title, head, base, body, draft }),
    editPull: (n, patch) => api('PATCH', `/pulls/${n}`, patch),
    markReady: async (n) => graphql('mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }', { id: await idOf(n) }),
    statuses: (sha) => all(`/commits/${sha}/statuses`),
    setStatus: (sha, status) => api('POST', `/statuses/${sha}`, status),
    pull,
    /** A review that comments (agents that share an account can't approve), with the verdict's marker in its body. */
    createReview: (n, body, verdict) =>
      api('POST', `/pulls/${n}/reviews`, { body, event: verdict === 'ok' ? 'APPROVE' : verdict === 'changes' ? 'REQUEST_CHANGES' : 'COMMENT' }),
    dismissReview: (n, id, message) => api('PUT', `/pulls/${n}/reviews/${id}/dismissals`, { message }),
    /** Auto-merge on for pull request `n`, merging by `method`. Needs permission to merge. */
    enableAutoMerge: async (n, method = MERGE_METHOD) => graphql(
      'mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { clientMutationId } }',
      { id: await idOf(n), method: method.toUpperCase() },
    ),
    /** Auto-merge off for pull request `n`. */
    disableAutoMerge: async (n) => graphql('mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }', { id: await idOf(n) }),
    /**
     * Merge pull request `n` now by `method`, only while its head is still `sha`. GitHub holds it to the branch's
     * rules as it does any merge: 405 where they don't let it merge, 409 once the head is another commit.
     */
    mergePull: (n, sha, method = MERGE_METHOD) => api('PUT', `/pulls/${n}/merge`, { sha, merge_method: method }),
    /** Names of the status checks a branch's rules require; [] when they can't be read. */
    requiredChecks: (branch = BASE_BRANCH) => {
      if (!required.has(branch)) required.set(branch, readRequired(branch));
      return required.get(branch)!;
    },
    /**
     * What still blocks an issue, as ["#641", "acme/api#5 (can't read it)"]:
     * the open issues its body names after "Blocked by", plus GitHub's own
     * dependency links. A blocker this token can't read counts as open, since
     * taking blocked work costs more than waiting for a person to look.
     */
    blockers: async (issue) => {
      const open = new Set<string>();
      for (const { repo: other, number } of bodyBlockers(issue.body)) {
        const name = `${other && other !== repo ? other : ''}#${number}`;
        const path = `/repos/${other ?? repo}/issues/${number}`;
        if (!states.has(path)) {
          states.set(path, await api('GET', path).then((i) => i.state, (e) => {
            if ((e as HttpError).status === 404 || e.status === 403) return 'unreadable';
            throw e;
          }));
        }
        if (states.get(path) === 'open') open.add(name);
        if (states.get(path) === 'unreadable') open.add(`${name} (can't read it)`);
      }
      try {
        for (const i of await all(`/issues/${issue.number}/dependencies/blocked_by`)) {
          if (i.state === 'open') open.add(`#${i.number}`);
        }
      } catch (e) {
        if ((e as HttpError).status !== 404) throw e; // no dependencies API on this repo
      }
      return [...open];
    },
    /**
     * The numbers of an issue's sub-issues in this repository, in the order
     * GitHub shows them (the owner's order), each followed by its own
     * sub-issues, three levels down at most. [] where the repository has no
     * sub-issues API.
     */
    subIssues: async function subIssues(number: number, depth = 3): Promise<number[]> {
      let rows: Data[];
      try {
        rows = await all(`/issues/${number}/sub_issues`);
      } catch (e) {
        if ((e as HttpError).status === 404) return [];
        throw e;
      }
      const out: number[] = [];
      for (const i of rows) {
        if (i.repository_url && !i.repository_url.toLowerCase().endsWith(`/repos/${repo.toLowerCase()}`)) continue;
        out.push(i.number);
        if (depth > 1 && i.sub_issues_summary?.total > 0) out.push(...await subIssues(i.number, depth - 1));
      }
      return out;
    },
    ensureLabel: async (name, color, description) => {
      try {
        await api('GET', `/labels/${enc(name)}`);
      } catch (e) {
        if ((e as HttpError).status !== 404) throw e;
        log(`Creating label ${name}`);
        await api('POST', '/labels', { name, color, description });
      }
    },
    createIssue: (title, body, labels) => api('POST', '/issues', { title, body, labels }),
    editIssue: (n, patch) => api('PATCH', `/issues/${n}`, patch),
  };
}

// The token GITHUB_TOKEN_COMMAND printed, once per process: every repository's client shares it.
let commandToken: { command: string; token: string } | null = null;

/**
 * The GitHub token from the environment. GITHUB_TOKEN_COMMAND, when set, is a
 * command that prints one: a tick runner sets it to mint a GitHub App's
 * installation token, which lasts an hour, fresh for each command an agent runs.
 * It wins over GITHUB_TOKEN and GH_TOKEN, which are fixed for the whole run. A
 * command that fails falls back to them, said on stderr. "" when there is none.
 */
export function tokenFromEnv(env: NodeJS.ProcessEnv = process.env, run: (command: string) => string = (c) => execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000 })): string {
  const command = env.GITHUB_TOKEN_COMMAND?.trim();
  if (command) {
    if (commandToken?.command === command) return commandToken.token;
    try {
      const token = run(command).trim();
      if (!token) throw new Error('it printed nothing');
      commandToken = { command, token };
      return token;
    } catch (e) {
      console.error(`GITHUB_TOKEN_COMMAND (${command}) failed: ${(e as Error).message.split('\n')[0]}; using GITHUB_TOKEN or GH_TOKEN instead.`);
    }
  }
  return env.GITHUB_TOKEN || env.GH_TOKEN || '';
}

/** The client for one repository, from the environment: its token (tokenFromEnv), and DRY_RUN. Exits 2 without a token. */
export function fromEnv(repo: string, env: NodeJS.ProcessEnv = process.env): CodeHost {
  const token = tokenFromEnv(env);
  if (!token) {
    console.error('GITHUB_TOKEN (or GH_TOKEN, or GITHUB_TOKEN_COMMAND) is required. Without a token, follow "By hand" in PROTOCOL.md.');
    process.exit(2);
  }
  return client({ token, repo, dryRun: env.DRY_RUN === 'true' });
}
