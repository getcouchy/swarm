#!/usr/bin/env node
// Checks a technical design the way a pm tick reads it before it files the
// design's proposed issue sequence (lib/design.mjs). Needs no token, so CI and
// a person can run it as well as an architect tick.
//
//   node design.mjs check <tech-design.md>   exit 0 when it can be handed on,
//                                            1 with each problem when it can't

import { readFileSync } from 'node:fs';
import { reportDesign } from './lib/design.mjs';

const [cmd, path] = process.argv.slice(2);
if (cmd !== 'check' || !path) {
  console.error('Usage: node design.mjs check <tech-design.md>');
  process.exit(2);
}
let md;
try {
  md = readFileSync(path, 'utf8');
} catch (e) {
  console.error(`${path}: ${e.message}`);
  process.exit(2);
}
const report = reportDesign(path, md);
console.log(report.text);
process.exit(report.ok ? 0 : 1);
