// Writes the protocol's documents (PROTOCOL.md, TICK.md, ARCHITECT.md) from
// their templates in templates/ and the settings (lib/config.ts, lib/render.ts).
//
//   node scripts/render.ts                write each document at the root of this repository
//   node scripts/render.ts --check        exit 1 if a document isn't what its template renders to
//   node scripts/render.ts --print TICK.md   print one, rendered with the settings in use
//
// An agent reads the documents as they are in this repository, so render and
// commit them whenever a template, a note or the settings change (`npm run
// docs`); the tests fail while they differ. `--print` is for a deployment
// that points SWARM_CONFIG at settings of its own, whose documents are not
// the ones committed here.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, toolsRoot } from '../lib/config.ts';
import { DOCUMENTS, renderDocument } from '../lib/render.ts';
import { isEntry } from '../lib/entry.ts';

/** The command line: what the .mjs shim and a direct run call. `self` is the file the caller ran. */
export async function main(argv: string[], { self }: { self: URL } = { self: new URL(import.meta.url) }) {
  const [flag, name] = argv;
  if (flag === '--print') {
    if (!name || !DOCUMENTS.includes(name)) {
      console.error(`scripts/render.ts --print <${DOCUMENTS.join(' | ')}>`);
      process.exit(2);
    }
    process.stdout.write(renderDocument(name, config));
  } else if (flag === '--check') {
    const stale = DOCUMENTS.filter((doc) => {
      try {
        return readFileSync(join(toolsRoot, doc), 'utf8') !== renderDocument(doc, config);
      } catch {
        return true; // not written yet
      }
    });
    if (stale.length) {
      console.error(`${stale.join(', ')}: not what templates/ renders to with ${config.file ?? 'the default settings'}. Run: npm run docs`);
      process.exit(1);
    }
  } else if (!flag) {
    for (const doc of DOCUMENTS) {
      writeFileSync(join(toolsRoot, doc), renderDocument(doc, config));
      console.log(`wrote ${doc}`);
    }
  } else {
    console.error('scripts/render.ts [--check | --print <document>]');
    process.exit(2);
  }
}

if (isEntry(import.meta)) await main(process.argv.slice(2), { self: new URL(import.meta.url) });
