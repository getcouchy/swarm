#!/usr/bin/env node
// render.mjs runs scripts/render.ts, for the callers that still name this file. Each run says so on stderr,
// and so its last callers can be found
// (docs/specs/2026-11-30-typescript.md, "Taking the shims out"). It goes in step 8.
if (!process.features.typescript) {
  console.error(`The swarm's tools need Node 22.18 or later, which runs TypeScript; this is ${process.version}.`);
  process.exit(2);
}
console.error('render.mjs: run scripts/render.ts instead; this file goes away.');
const { main } = await import('./scripts/render.ts');
await main(process.argv.slice(2), { self: new URL(import.meta.url) });
