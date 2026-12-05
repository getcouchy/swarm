// Starting an ad-hoc tick from CI, as `ticks create <profile> --item <item> -m <message>`
// does (getcouchy/agent-runner's ops.Once and K8s.Once): a Job from the profile tick's
// CronJob template under a free `adhoc-<n>` name, with its own state, labels and identity,
// so it never waits on the profile tick or shares its lock. The operator's item and
// message go in its environment. The token is agent-runner's tick-starter token
// (its README, "Starting a tick from CI"): it may read the profile ticks' CronJobs, list
// and create Jobs, and patch the tick-control ConfigMap.
//
// Env: TICKS_KUBE_SERVER, TICKS_KUBE_TOKEN, TICKS_KUBE_CA; TICKS_NAMESPACE (ticks).

import { request } from 'node:https';

// agent-runner's names (runner/internal/ops/k8s.go); they must stay the same as there.
export const TICK_LABEL = 'agent-runner.getcouchy.ai/tick';
export const ONCE_LABEL = 'agent-runner.getcouchy.ai/once';
export const BY_ANNOTATION = 'agent-runner.getcouchy.ai/by';
export const ITEM_ANNOTATION = 'agent-runner.getcouchy.ai/item';
const LOKI_AGENT_LABEL = 'loki.home/agent';
const CONTROL_MAP = 'tick-control';
const ONCE_TTL_SECONDS = 24 * 3600;
const TOKEN_ENV = ['TICKS_KUBE_SERVER', 'TICKS_KUBE_TOKEN', 'TICKS_KUBE_CA'] as const;

interface EnvVar { name: string; value?: string }
interface Container { name: string; env?: EnvVar[]; command?: string[] }
interface Volume { name: string; [source: string]: unknown }
interface PodTemplate { metadata?: { labels?: Record<string, string> }; spec: { containers: Container[]; volumes?: Volume[] } }
interface JobSpec { template: PodTemplate; ttlSecondsAfterFinished?: number }
interface Condition { type: string; status: string }
export interface CronJob {
  metadata: { name: string; uid?: string };
  spec: { jobTemplate: { metadata?: { labels?: Record<string, string> }; spec: JobSpec } };
}
export interface Job {
  apiVersion?: string;
  kind?: string;
  metadata: { name: string; creationTimestamp?: string; labels?: Record<string, string>; annotations?: Record<string, string> };
  spec?: JobSpec;
  status?: { conditions?: Condition[] };
}

/** What the operator hands the run. */
export interface StartOptions { item: string; by: string; message: string }

/** Set (or, for '', leave out) variables on the tick container, as agent-runner's setEnv does. */
function setEnv(spec: JobSpec, env: Record<string, string>) {
  for (const c of spec.template.spec.containers) {
    if (c.name !== 'tick') continue;
    const kept = (c.env ?? []).filter((e) => !(e.name in env));
    c.env = [...kept, ...Object.keys(env).sort().filter((k) => env[k]).map((k) => ({ name: k, value: env[k] }))];
  }
}

const base36 = (now: number) => Math.floor(now / 1000).toString(36);

/** The Job `ticks create <profile>` makes from the profile tick's CronJob, run as `name`. */
export function onceFrom(cronjob: CronJob, name: string, { item, by, message }: StartOptions, now: number): Job {
  const template = cronjob.spec.jobTemplate;
  const spec = structuredClone(template.spec);
  const labels: Record<string, string> = { ...(template.metadata?.labels ?? {}) };
  spec.template.metadata = { ...spec.template.metadata, labels: { ...(spec.template.metadata?.labels ?? {}) } };
  const podLabels = spec.template.metadata.labels!;
  for (const m of [labels, podLabels]) { m[TICK_LABEL] = name; m[ONCE_LABEL] = 'true'; }
  if (LOKI_AGENT_LABEL in podLabels) podLabels[LOKI_AGENT_LABEL] = name;
  spec.ttlSecondsAfterFinished = ONCE_TTL_SECONDS;
  setEnv(spec, { TICK_MANUAL: '1', TICK_ITEM: item, TICK_ITEM_NOTE: '', TICK_MESSAGE: message, TICK_BY: by });
  setEnv(spec, { TICK_NAME: name, TICK_FROM: cronjob.metadata.name.replace(/^tick-/, ''), TICK_CONFIG_REV: '' });
  for (const c of spec.template.spec.containers) if (c.name === 'tick') c.command = ['tini', '--', 'tick', 'job', name];
  spec.template.spec.volumes = (spec.template.spec.volumes ?? []).map((v) => (v.name === 'state' ? { name: 'state', emptyDir: {} } : v));
  const annotations: Record<string, string> = { 'cronjob.kubernetes.io/instantiate': 'manual', [BY_ANNOTATION]: by };
  if (item) annotations[ITEM_ANNOTATION] = item;
  return { apiVersion: 'batch/v1', kind: 'Job', metadata: { name: `tick-${name}-${base36(now)}`, labels, annotations }, spec };
}

const ended = (j: Job) => (j.status?.conditions ?? []).some((c) => ['Complete', 'Failed'].includes(c.type) && c.status === 'True');

/** `adhoc-<n>` for the lowest n no ad-hoc run in flight has, as agent-runner's FreeOnceName. */
export function freeOnceName(onceJobs: Job[]): string {
  const used = new Set(onceJobs.filter((j) => !ended(j)).map((j) => j.metadata.labels?.[TICK_LABEL]));
  for (let n = 1; ; n++) if (!used.has(`adhoc-${n}`)) return `adhoc-${n}`;
}

/** Whether one of `jobs` was started by `by` after `at` (ISO time): a start that need not be repeated. */
export const startedSince = (jobs: Job[], by: string, at: string) =>
  jobs.some((j) => j.metadata.annotations?.[BY_ANNOTATION] === by && (j.metadata.creationTimestamp ?? '') > at);

/** What starting an ad-hoc tick needs of the cluster. */
export interface Kube {
  cronjob(tick: string): Promise<CronJob>;
  /** The ad-hoc runs, ended or not. */
  onceJobs(): Promise<Job[]>;
  create(job: Job): Promise<Job>;
  /** Clear what the operator left in the control file of a reused ad-hoc name. */
  clearControl(name: string): Promise<void>;
}

/** The cluster, through the tick-starter token in env. */
export function kube(env: NodeJS.ProcessEnv): Kube {
  const server = (env.TICKS_KUBE_SERVER ?? '').replace(/\/$/, '');
  const token = (env.TICKS_KUBE_TOKEN ?? '').trim();
  const ns = env.TICKS_NAMESPACE || 'ticks';
  const call = <T>(method: string, path: string, body?: unknown, type = 'application/json'): Promise<T> => new Promise((resolve, reject) => {
    const url = new URL(`${server}/${path.replace('{ns}', ns)}`);
    const headers = { authorization: `Bearer ${token}`, 'content-type': type, accept: 'application/json' };
    const req = request(url, { method, ca: env.TICKS_KUBE_CA, headers, timeout: 30_000 }, (res) => {
      let text = '';
      res.on('data', (d: Buffer) => { text += d; });
      res.on('end', () => {
        if ((res.statusCode ?? 500) >= 300) {
          let why = text;
          try { why = (JSON.parse(text) as { message?: string }).message ?? text; } catch { /* not JSON */ }
          reject(Object.assign(new Error(`${method} ${url.pathname}: HTTP ${res.statusCode}: ${why}`), { status: res.statusCode }));
          return;
        }
        resolve(JSON.parse(text) as T);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${method} ${path}: timed out`)));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const batch = 'apis/batch/v1/namespaces/{ns}';
  return {
    cronjob: (tick) => call<CronJob>('GET', `${batch}/cronjobs/tick-${tick}`),
    onceJobs: async () => (await call<{ items: Job[] }>('GET', `${batch}/jobs?labelSelector=${encodeURIComponent(`${ONCE_LABEL}=true`)}`)).items,
    create: (job) => call<Job>('POST', `${batch}/jobs`, job),
    clearControl: async (name) => {
      try {
        await call('PATCH', `api/v1/namespaces/{ns}/configmaps/${CONTROL_MAP}`, { data: { [`${name}.json`]: null } }, 'application/merge-patch+json');
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e; // no control files at all: nothing to clear
      }
    },
  };
}

/** The token variables env lacks; starting a tick needs none missing. */
export const missingToken = (env: NodeJS.ProcessEnv) => TOKEN_ENV.filter((k) => !(env[k] ?? '').trim());

/**
 * Start an ad-hoc tick from one of `profiles`, picked at random, as `ticks create` does.
 * The run's name (`adhoc-<n>`).
 */
export async function startOnce(
  k: Kube, profiles: string[], o: StartOptions,
  { log = console.log, now = Date.now, random = Math.random }: { log?: (line: string) => void; now?: () => number; random?: () => number } = {},
): Promise<string> {
  if (!profiles.length) throw new Error('no tick profile to start from');
  const from = profiles[Math.floor(random() * profiles.length)]!;
  const name = freeOnceName(await k.onceJobs());
  await k.clearControl(name);
  const job = await k.create(onceFrom(await k.cronjob(from), name, o, now()));
  log(`Started ${name} from ${from} at ${o.item}: Job ${job.metadata.name}.`);
  return name;
}
