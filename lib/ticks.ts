// Starting a tick from CI, as `ticks start <tick> --item <item> -m <message>` does
// (getcouchy/agent-runner's README, "Starting a tick from CI"): make a Job from the
// tick's CronJob with the operator's item and message in its environment. The token
// is agent-runner's tick-starter token, which may only read the ticks' CronJobs and
// Jobs and create Jobs from the ticks its starter.ticks lists.
//
// Env: TICKS_KUBE_SERVER, TICKS_KUBE_TOKEN, TICKS_KUBE_CA; TICKS_NAMESPACE (ticks).

import { request } from 'node:https';

/** The label agent-runner puts on every Job of a tick, with the tick's name. */
export const TICK_LABEL = 'agent-runner.getcouchy.ai/tick';
const OPERATOR_ENV = ['TICK_MANUAL', 'TICK_ITEM', 'TICK_ITEM_NOTE', 'TICK_MESSAGE', 'TICK_BY'];
const TOKEN_ENV = ['TICKS_KUBE_SERVER', 'TICKS_KUBE_TOKEN', 'TICKS_KUBE_CA'] as const;

interface EnvVar { name: string; value?: string }
interface Container { name: string; env?: EnvVar[] }
interface JobSpec { template: { spec: { containers: Container[] } } }
interface Condition { type: string; status: string }
export interface CronJob {
  metadata: { name: string; uid: string };
  spec: { suspend?: boolean; jobTemplate: { metadata?: { labels?: Record<string, string> }; spec: JobSpec } };
}
export interface Job {
  apiVersion?: string;
  kind?: string;
  metadata: { name: string; creationTimestamp?: string; labels?: Record<string, string>; annotations?: Record<string, string>; ownerReferences?: unknown[] };
  spec?: JobSpec;
  status?: { conditions?: Condition[] };
}

/** The Job `ticks start <tick> --item <item> -m <message>` makes from the tick's CronJob. */
export function jobFrom(cronjob: CronJob, item: string, by: string, message: string, now: number): Job {
  const name = cronjob.metadata.name;
  const template = cronjob.spec.jobTemplate;
  const spec = structuredClone(template.spec);
  const env: Record<string, string> = { TICK_MANUAL: '1', TICK_ITEM: item, TICK_BY: by, TICK_MESSAGE: message };
  for (const c of spec.template.spec.containers) {
    if (c.name !== 'tick') continue;
    const kept = (c.env ?? []).filter((e) => !OPERATOR_ENV.includes(e.name));
    c.env = [...kept, ...Object.keys(env).sort().filter((k) => env[k]).map((k) => ({ name: k, value: env[k] }))];
  }
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: `${name}-m${Math.floor(now / 1000).toString(36)}`,
      labels: { ...(template.metadata?.labels ?? {}) },
      annotations: { 'cronjob.kubernetes.io/instantiate': 'manual', 'agent-runner.getcouchy.ai/by': by, 'agent-runner.getcouchy.ai/item': item },
      ownerReferences: [{ apiVersion: 'batch/v1', kind: 'CronJob', name, uid: cronjob.metadata.uid, controller: true, blockOwnerDeletion: true }],
    },
    spec,
  };
}

/** Why not to start this tick now, or null: its CronJob is suspended, or a run of it is in flight. */
export function busy(cronjob: CronJob, jobs: Job[]): string | null {
  if (cronjob.spec.suspend) return 'suspended';
  const ended = (j: Job) => (j.status?.conditions ?? []).some((c) => ['Complete', 'Failed'].includes(c.type) && c.status === 'True');
  const running = jobs.filter((j) => !ended(j)).map((j) => j.metadata.name);
  return running.length ? `running ${running.join(', ')}` : null;
}

/** Whether one of `jobs` was started by `by` after `at` (ISO time): a start that need not be repeated. */
export const startedSince = (jobs: Job[], by: string, at: string) =>
  jobs.some((j) => j.metadata.annotations?.['agent-runner.getcouchy.ai/by'] === by && (j.metadata.creationTimestamp ?? '') > at);

/** What starting a tick needs of the cluster. */
export interface Kube {
  cronjob(tick: string): Promise<CronJob>;
  jobs(tick: string): Promise<Job[]>;
  create(job: Job): Promise<Job>;
}

/** The cluster, through the tick-starter token in env. */
export function kube(env: NodeJS.ProcessEnv): Kube {
  const server = (env.TICKS_KUBE_SERVER ?? '').replace(/\/$/, '');
  const token = (env.TICKS_KUBE_TOKEN ?? '').trim();
  const ns = env.TICKS_NAMESPACE || 'ticks';
  const call = <T>(method: string, path: string, body?: unknown, query = ''): Promise<T> => new Promise((resolve, reject) => {
    const url = new URL(`${server}/apis/batch/v1/namespaces/${ns}/${path}${query}`);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' };
    const req = request(url, { method, ca: env.TICKS_KUBE_CA, headers, timeout: 30_000 }, (res) => {
      let text = '';
      res.on('data', (d: Buffer) => { text += d; });
      res.on('end', () => {
        if ((res.statusCode ?? 500) >= 300) {
          let why = text;
          try { why = (JSON.parse(text) as { message?: string }).message ?? text; } catch { /* not JSON */ }
          reject(new Error(`${method} ${path}: HTTP ${res.statusCode}: ${why}`));
          return;
        }
        resolve(JSON.parse(text) as T);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${method} ${path}: timed out`)));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  return {
    cronjob: (tick) => call<CronJob>('GET', `cronjobs/tick-${tick}`),
    jobs: async (tick) => (await call<{ items: Job[] }>('GET', 'jobs', undefined, `?labelSelector=${encodeURIComponent(`${TICK_LABEL}=${tick}`)}`)).items,
    create: (job) => call<Job>('POST', 'jobs', job),
  };
}

/** The token variables env lacks; starting a tick needs none missing. */
export const missingToken = (env: NodeJS.ProcessEnv) => TOKEN_ENV.filter((k) => !(env[k] ?? '').trim());

/**
 * Start the first idle tick of `ticks` pointed at `item`, with the operator's message.
 * The tick's name when one started, else null (each tick busy, or each start failed).
 */
export async function startFirstIdle(
  k: Kube, ticks: string[], { item, by, message }: { item: string; by: string; message: string },
  { log = console.log, now = Date.now }: { log?: (line: string) => void; now?: () => number } = {},
): Promise<string | null> {
  for (const tick of ticks) {
    try {
      const cronjob = await k.cronjob(tick);
      const reason = busy(cronjob, await k.jobs(tick));
      if (reason) { log(`${tick}: ${reason}`); continue; }
      const job = await k.create(jobFrom(cronjob, item, by, message, now()));
      log(`Started ${tick} at ${item}: Job ${job.metadata.name}.`);
      return tick;
    } catch (e) {
      log(`::warning::${tick}: ${(e as Error).message}`);
    }
  }
  return null;
}
