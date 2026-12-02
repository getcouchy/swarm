// Whether a script is the file Node was started with: each script runs its
// command line when it is run, and not when its .mjs shim or a test imports it.
// Node says so in import.meta.main from 22.18, and from 24.2. Node 23.6 to 24.1
// run TypeScript too but have no import.meta.main; there the path Node was
// given decides, as it did before the scripts were TypeScript. Without that a
// script run on such a Node would exit 0 having done nothing.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isEntry(meta: { main?: boolean; url: string }, argv: readonly string[] = process.argv): boolean {
  if (typeof meta.main === 'boolean') return meta.main;
  try {
    // Node names a module by its real path, whatever link it was run through.
    return argv[1] !== undefined && pathToFileURL(realpathSync(argv[1])).href === meta.url;
  } catch {
    return false; // no such file: not this one
  }
}
