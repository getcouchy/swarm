// Step 1's stand-in for a type not written yet (docs/specs/2026-11-30-typescript.md,
// "Rollout"). The move to TypeScript lands with `strict` off; steps 2 to 4 replace
// each use of this with the type the spec sketches, and step 4 deletes this file.
// Nothing at run time: it is a type only, and Node strips it.

export type Untyped = any;
