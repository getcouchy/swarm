// breakdown: a pm tick's work (PROTOCOL.md, "PM ticks"): make a work item
// labelled `swarm/task-breakdown` or `swarm/design` buildable, and design it
// for the second. A merged technical design's "Task breakdown" item is filed
// with one command of its own, file-design, and one that can't be filed as
// written goes back to the architect's function with return-design (#58).

import { USAGES, breakdownCommand } from '../breakdown.ts';
import { requestFunction } from './requests.ts';
import type { FunctionCommand } from '../args.ts';

const own = (cmd: keyof typeof USAGES, more: Partial<FunctionCommand> = {}): FunctionCommand => ({ usage: USAGES[cmd], run: (args, ctx) => breakdownCommand(cmd, args, ctx), ...more });

export default requestFunction({
  name: 'breakdown',
  summary: 'breaks work down until an agent can build it',
  kinds: ['design', 'task-breakdown'],
  holds: ['backlog', 'unstarted'],
  idle: 'nothing is waiting for task breakdown',
  commands: {
    'file-design': own('file-design'),
    // The "Technical design" item goes back to Todo, where tech-design takes it.
    'return-design': own('return-design', { handsTo: 'tech-design' }),
  },
});
