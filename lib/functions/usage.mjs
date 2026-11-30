// The error a function's own command or completion throws for a command line it
// can't run; commands.mjs turns it into a UsageError (exit 2, with the message).

export class FunctionUsage extends Error {}
