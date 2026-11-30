#!/usr/bin/env node
// reviewed.mjs runs reviewed.ts, for the callers that still name this file: other
// repositories, the chart and old clones. It goes in step 8 of
// docs/specs/2026-11-30-typescript.md.
if (!process.features.typescript) {
  console.error(`The swarm's tools need Node 22.18 or later, which runs TypeScript; this is ${process.version}.`);
  process.exit(2);
}
const { main } = await import('./reviewed.ts');
await main(process.argv.slice(2), { self: new URL(import.meta.url) });
