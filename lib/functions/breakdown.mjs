// breakdown: a pm tick's work (PROTOCOL.md, "PM ticks"): make a work item
// labelled `swarm/task-breakdown` or `swarm/design` buildable, and design it
// for the second.

import { requestFunction } from './requests.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default requestFunction({
  name: 'breakdown',
  summary: 'breaks work down until an agent can build it',
  kinds: ['design', 'task-breakdown'],
  holds: ['backlog', 'unstarted'],
  idle: 'nothing is waiting for task breakdown',
});
