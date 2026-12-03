/**
 * Build a CLI with `spec`, `run`, `help`, `version` and `completion`.
 * Every CLI should include `help` in its root options and `completion` in its
 * root subcommands. `help` is inherited by every descendant command.
 * Use `console.log` or `process.stdout.write` for application output.
 *
 * Bundled documentation: `../dist/docs/README.md`.
 * Project setup: `../dist/docs/guides/setting-up-a-project.md`.
 * The package includes the TypeScript implementation in `src/`.
 *
 * The default export contains the same runtime values as the named exports.
 *
 * @module cli
 */

export type {
  Action,
  ActionInit,
  Arg,
  CommandPath,
  NonEmptyArray,
  Option,
  OptionArgs,
  SingleOrArray,
  SingleOrArrayOrEmpty,
  Spec,
  StandardResult,
  StandardSchemaV1,
  Subcommand,
} from "./types.js";

export { completion } from "./completion.js";
export { help, helpCommand } from "./help.js";
export { printError, run } from "./run.js";
export { int, many, optional, sepBy, seq, text, uint } from "./combinators.js";
export type { Seq } from "./combinators.js";
export { choice, number } from "./schemas.js";
export type { Parser, Part } from "./schemas.js";
export type { RunOptions } from "./run.js";
export { command, spec } from "./spec.js";
export { version } from "./version.js";

import { int, many, optional, sepBy, seq, text, uint } from "./combinators.js";
import { completion } from "./completion.js";
import { help, helpCommand } from "./help.js";
import { printError, run } from "./run.js";
import { choice, number } from "./schemas.js";
import { command, spec } from "./spec.js";
import { version } from "./version.js";

export default {
  choice,
  command,
  completion,
  help,
  helpCommand,
  int,
  many,
  number,
  optional,
  printError,
  run,
  sepBy,
  seq,
  spec,
  text,
  uint,
  version,
};
