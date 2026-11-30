#!/usr/bin/env node
// bots.mjs runs what was bots.ts, for the callers that still name this file: an agent's sandbox
// commands (env, git-setup, git-credential) are identity.ts's now, and a person's (create, list,
// export, check, token) are scripts/bots.ts's. Each run says which on stderr, but git-credential,
// which mends the git config that names it instead (docs/specs/2026-11-30-typescript.md, "Taking
// the shims out"). It goes in step 8.
if (!process.features.typescript) {
  console.error(`The swarm's tools need Node 22.18 or later, which runs TypeScript; this is ${process.version}.`);
  process.exit(2);
}
const [cmd] = process.argv.slice(2);
const target = ['env', 'git-setup', 'git-credential'].includes(cmd) ? 'identity.ts' : 'scripts/bots.ts';
if (cmd !== 'git-credential') console.error(`bots.mjs: run ${target} instead; this file goes away.`);
const { main } = await import(`./${target}`);
await main(process.argv.slice(2), { self: new URL(import.meta.url) });
