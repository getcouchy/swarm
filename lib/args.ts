// Each command's inputs, declared once (docs/specs/2026-11-30-typescript.md, "Command
// inputs"). What the agent is told to type (a job's `done`, `then` and `pass`) and what
// the tools parse come from the same declaration, so a command the tools print is one the
// tools can read: test/args.test.ts formats and parses every declaration both ways.
//
// A flag is `--name=value`. `text` is the words after the ref that aren't flags (a review's
// text, a submit's summary). Each input may say what to tell the agent when it is missing or
// wrong (`message`); the commands' own words are kept that way.

import type { FunctionName } from './functions/types.ts';
import type { Client } from './client.ts';
import type { Ref } from './refs.ts';
import { FunctionUsage } from './functions/usage.ts';

/** One input a command takes. `hint` is what the usage shows after `=` (or inside the quotes, for text). */
export type Flag =
  | { kind: 'choice'; values: readonly string[]; required?: boolean; message?: string; hint?: string }
  | { kind: 'file'; orText?: true; required?: boolean; message?: string; hint?: string }
  | { kind: 'value'; pattern?: RegExp; required?: boolean; message?: string; hint?: string }
  | { kind: 'time'; required?: boolean; message?: string; hint?: string }       // ISO 8601, unchecked: the clock says what a bad one means
  | { kind: 'refs'; required?: boolean; message?: string; hint?: string }       // comma-separated: ABC-12,57,acme/api#15
  | { kind: 'text'; required?: boolean; message?: string; hint?: string };      // positional: one per command

export type Flags = Record<string, Flag>;

type Value<F extends Flag> =
  F extends { kind: 'choice'; values: readonly (infer V)[] } ? V
  : F extends { kind: 'refs' } ? string[]
  : F extends { kind: 'file'; orText: true } ? { file: string } | { text: string }
  : string;

/** What `parse` returns: a required input is always there, any other may not be. */
export type Parsed<F extends Flags> =
  { [K in keyof F as F[K] extends { required: true } ? K : never]: Value<F[K]> }
  & { [K in keyof F as F[K] extends { required: true } ? never : K]?: Value<F[K]> };

export interface Inputs<F extends Flags> {
  readonly flags: F;
  /** The usage: every input in order, or those named. */
  usage(only?: readonly (keyof F & string)[]): string;
  /** The inputs as a command line carries them, in order; an absent or empty one is left out. */
  format(values: Parsed<F>): string;
  /** The inputs in `args`. `leading`: how many positionals come before the text (a command's ref). */
  parse(args: readonly string[], opts?: { leading?: number }): Parsed<F>;
}

const flagValue = (args: readonly string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export function inputs<const F extends Flags>(flags: F): Inputs<F> {
  const entries = Object.entries(flags) as [keyof F & string, Flag][];
  const shown = (name: string, f: Flag) => {
    if (f.kind === 'text') return `"<${f.hint ?? name}>"`;
    const hint = f.hint ?? (f.kind === 'choice' ? f.values.join('|') : f.kind === 'file' ? `${name}.md` : name);
    return `--${name}=<${hint}>`;
  };
  return {
    flags,
    usage: (only) => entries.filter(([name]) => !only || only.includes(name)).map(([name, f]) => shown(name, f)).join(' '),
    format(values) {
      const parts: string[] = [];
      for (const [name, f] of entries) {
        const v = (values as Record<string, unknown>)[name];
        if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
        if (f.kind === 'text') parts.push(JSON.stringify(v));
        else if (f.kind === 'refs') parts.push(`--${name}=${(v as string[]).join(',')}`);
        else if (f.kind === 'file' && typeof v === 'object') {
          if ('file' in v) parts.push(`--${name}=${(v as { file: string }).file}`);
          else parts.push(JSON.stringify((v as { text: string }).text));
        } else parts.push(`--${name}=${String(v)}`);
      }
      return parts.join(' ');
    },
    parse(args, { leading = 0 } = {}) {
      const text = args.filter((a) => !a.startsWith('--')).slice(leading).join(' ').trim();
      const out: Record<string, unknown> = {};
      for (const [name, f] of entries) {
        const missing = () => { throw new FunctionUsage(f.message ?? `--${name} is required`); };
        if (f.kind === 'text') {
          if (text) out[name] = text;
          else if (f.required) missing();
          continue;
        }
        const raw = flagValue(args, name);
        if (f.kind === 'file' && f.orText) {
          if (raw) out[name] = { file: raw };
          else if (text) out[name] = { text };
          else if (f.required) missing();
          continue;
        }
        if (raw === undefined || raw === '') {
          if (f.required) missing();
          continue;
        }
        if (f.kind === 'choice' && !f.values.includes(raw)) missing();
        if (f.kind === 'value' && f.pattern && !f.pattern.test(raw)) missing();
        out[name] = f.kind === 'refs' ? raw.split(',').filter(Boolean) : raw;
      }
      return out as Parsed<F>;
    },
  };
}

export type CommandOutput = { released?: Ref[] } & Record<string, unknown>;
/** How the commands read a file: as text, or as bytes for an attachment. readFileSync is one. */
export interface ReadFile { (path: string, encoding: 'utf8'): string; (path: string): Uint8Array }
export interface CommandCtx { client: Client; me: string; readFile?: ReadFile }

/** `done` for a function's job: what it takes, as a job's `done` prints it, and what it writes once the inputs are parsed. */
export interface Completion {
  usage: string;
  run(ref: Ref, args: string[], ctx: CommandCtx): Promise<CommandOutput>;
}

/**
 * A Completion whose run() gets its inputs parsed. The input types stay inside it, so the
 * registry of functions needs none. `usage` names the inputs a job's `done` shows, when not all.
 */
export function completion<const F extends Flags>(
  given: Inputs<F> | F,
  run: (ref: Ref, values: Parsed<F>, ctx: CommandCtx, args: string[]) => Promise<CommandOutput>,
  { usage }: { usage?: readonly (keyof F & string)[] } = {},
): Completion {
  const declared = ('parse' in given && typeof given.parse === 'function' ? given : inputs(given as F)) as Inputs<F>;
  return {
    usage: declared.usage(usage),
    run: (ref, args, ctx) => run(ref, declared.parse(args.filter((a) => !a.startsWith('--as=')), { leading: 1 }), ctx, args),
  };
}

/** A function's own command (`return-design <key> "<why>"`…). Its inputs are positional, so it keeps #59's shape. */
export interface FunctionCommand {
  usage: string;                              // starts with its name
  run(args: string[], ctx: CommandCtx): Promise<CommandOutput>;
  handsTo?: FunctionName;                     // the function it hands the work on to
}
