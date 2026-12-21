// validation: a pm tick's work (PROTOCOL.md, "Validating a project"): the
// acceptance checklist of a project whose work has all shipped, for a work item
// the sweep files with `swarm/validation` (lib/validation.ts). Its done puts the
// checklist on the project and the project before the owner.

import { readFileSync } from 'node:fs';
import { completion, inputs } from '../args.ts';
import { isKey } from '../refs.ts';
import { requestKind } from '../rules.ts';
import { readChecklist, submitChecklist } from '../validation.ts';
import { requestFunction } from './requests.ts';
import { FunctionUsage } from './usage.ts';
import { bodyText } from './verdicts.ts';

const NAME = 'validation';

/** What its done takes: the checklist, and when the tick read the one it replaces. */
export const DONE = inputs({
  body: { kind: 'file', required: true, hint: 'checklist.md', message: `done --as=${NAME} needs the checklist: --body=<checklist.md>.` },
  spec: { kind: 'file', hint: 'spec.md', message: 'the feature\'s spec, where it lists the checks' },
  seen: { kind: 'time', hint: 'the `seen` agent.ts checklist gave, where there is a checklist already' },
});

export default requestFunction({
  name: NAME,
  summary: 'writes the acceptance checklist of a finished project',
  kinds: [NAME],
  holds: ['backlog', 'unstarted'],
  idle: 'no finished project is waiting for its acceptance checklist',
  commands: {
    checklist: {
      usage: 'checklist <key>',
      run: async (args, { client }) => {
        const key = args.find((a) => !a.startsWith('--'));
        const item = key && isKey(key) ? await client.issue(key) : null;
        if (!item || requestKind(item) !== NAME) throw new FunctionUsage('Usage: agent.ts checklist <key>, for the work item that asks for a project\'s acceptance checklist');
        return readChecklist(client, item);
      },
    },
  },
  complete: completion(DONE, async (ref, { body, spec, seen }, { client, me, readFile = readFileSync }) => {
    if (!isKey(ref)) throw new FunctionUsage(`done --as=${NAME} is for a work item (ABC-12), not pull request ${ref}.`);
    return submitChecklist(client, ref, { body: bodyText({ file: body }, readFile), spec: spec ? bodyText({ file: spec }, readFile) : undefined, seen }, me);
  }),
});
