// Checks a technical design the way a pm tick reads it before it files the
// design's proposed issue sequence (lib/design.ts). Needs no token, so CI and
// a person can run it as well as an architect tick.
//
//   node design.mjs check <tech-design.md>   exit 0 when it can be handed on,
//                                            1 with each problem when it can't

import { readFileSync } from 'node:fs';
import { reportDesign } from './lib/design.ts';
import { isEntry } from './lib/entry.ts';

/** The command line: what the .mjs shim and a direct run call. `self` is the file the caller ran. */
export async function main(argv: string[], { self }: { self: URL } = { self: new URL(import.meta.url) }) {
  const [cmd, path] = argv;
  if (cmd !== 'check' || !path) {
    console.error('Usage: node design.mjs check <tech-design.md>');
    process.exit(2);
  }
  let md;
  try {
    md = readFileSync(path, 'utf8');
  } catch (e) {
    console.error(`${path}: ${(e as Error).message}`);
    process.exit(2);
  }
  const report = reportDesign(path, md);
  console.log(report.text);
  process.exit(report.ok ? 0 : 1);
}

if (isEntry(import.meta)) await main(process.argv.slice(2), { self: new URL(import.meta.url) });
