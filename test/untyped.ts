// The tests' loose type. The tests are checked, but not strict
// (docs/specs/2026-11-30-typescript.md, decision 3): their fakes stand in for
// clients with a few of their methods, and they read whatever a command prints.
// The code under lib/ and the scripts has none of this; strict holds them.

export type Untyped = any;
