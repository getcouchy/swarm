// When each agent.mjs command started and how long it took, for TICK_EVENTS_FILE.
// The other lines are written when a command returns, so one that hangs and is
// killed leaves nothing; its start line here has no end line.

import { appendFileSync } from 'node:fs';
import type { TimingLine } from './events.ts';

/**
 * Append a line to `file` now and another as the process exits, however it
 * exits short of a signal. A copy of the tools that is handed the command
 * (origin/main's, or the same one after a pull) is the same command: the
 * environment says so, and it writes nothing.
 */
export function timeCommand(
  file: string | undefined,
  cmd: string,
  { env = process.env, proc = process }: { env?: NodeJS.ProcessEnv; proc?: { pid: number; on(event: 'exit', listener: (code: number) => void): unknown } } = {},
): void {
  if (!file || env.AGENT_COMMAND_ID) return;
  const started = Date.now();
  const id = `${proc.pid}-${started}`;
  env.AGENT_COMMAND_ID = id;
  const write = (line: Omit<TimingLine, 'v' | 'at'>) => {
    try {
      appendFileSync(file, `${JSON.stringify({ v: 1, at: new Date().toISOString(), ...line })}\n`);
    } catch (e) {
      console.error(`events: ${(e as Error).message}`);
    }
  };
  write({ cmd: 'start', of: cmd, id });
  proc.on('exit', (rc) => write({ cmd: 'end', of: cmd, id, rc, seconds: (Date.now() - started) / 1000 }));
}
