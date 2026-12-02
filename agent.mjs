#!/usr/bin/env node
// agent.mjs runs agent.ts, for the callers that still name this file. Each run says so on stderr,
// and a command run through it carries `via` on its event line, so its last callers can be found
// (docs/specs/2026-11-30-typescript.md, "Taking the shims out"). It goes in step 8.
if (!process.features.typescript) {
  console.error(`The swarm's tools need Node 22.18 or later, which runs TypeScript; this is ${process.version}.`);
  process.exit(2);
}
console.error('agent.mjs: run agent.ts instead; this file goes away.');
const { main } = await import('./agent.ts');
await main(process.argv.slice(2), { self: new URL(import.meta.url) });
