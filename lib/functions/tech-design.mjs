// tech-design: an architect tick's work (ARCHITECT.md): a feature's technical
// design, for a work item labelled `swarm/tech-design`. Linear moves the item to
// In Progress when the design's PR opens, while the architect may still hold it.

import { requestFunction } from './requests.mjs';

/** @type {import('./index.mjs').SwarmFunction} */
export default requestFunction({
  name: 'tech-design',
  summary: "writes a feature's technical design",
  kinds: ['tech-design'],
  holds: ['backlog', 'unstarted', 'started'],
  idle: 'nothing is waiting for a technical design',
  doneArgs: '"<summary>" --design=<tech-design.md>',
});
