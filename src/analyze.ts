/**
 * How a spec reads a command line: what each token is, the argument it's
 * for, every problem the parser finds and the token it's in, and what the
 * action gets. It's for tools built around a spec, like an editor, a linter
 * for scripts that call a CLI, or the playground on the site.
 *
 * It's an entry point of its own, so a CLI that never analyzes a line never
 * loads it.
 *
 * @module
 */

import type { Arg, Option, Spec, Subcommand } from "./types.js";
import { argAt } from "./args.js";
import { ParseError } from "./errors.js";
import { finish, read } from "./parse.js";
import type { Entry, Line, ParseResult } from "./parse.js";

export type { ParseResult };

/** What the parser read one token of the command line as. */
export type Token =
  | { kind: "subcommand"; command: Subcommand }
  /**
   * One option, or several chained short options, in the order used, each
   * with the option its name refers to, or null if none does. `attached` is
   * the value after the last, valid or not: where it starts, the separator
   * before it, which is "" if there's none, and the argument it's for, which
   * is undefined if the option takes none.
   */
  | {
      kind: "options";
      uses: readonly { readonly option: Option | null; readonly name: string }[];
      attached: { start: number; separator: string; arg: Arg | undefined } | null;
    }
  /** `--`, the end of options. */
  | { kind: "separator" }
  /** A value of the option before it, for `arg`. */
  | { kind: "value"; option: Option; arg: Arg | undefined }
  /** A positional argument of the command, for `arg`, or for none if the command has no room for it. */
  | { kind: "argument"; arg: Arg | undefined };

/** The token of each word of `line`, from the entries the parser read it as. */
function tokens(line: Line): Token[] {
  const tokens: Token[] = [];
  const command = line.path[line.path.length - 1];
  let values = 0;
  let args = 0;
  let last: Entry | undefined;
  for (const entry of line.tape) {
    if (entry.kind === "option") {
      const token = last?.word === entry.word ? tokens[tokens.length - 1] : undefined;
      const use = { option: entry.option, name: entry.name };
      const attached =
        entry.value === undefined
          ? null
          : { start: entry.start!, separator: entry.separator!, arg: argAt(entry.option?.args, 0) };
      if (token?.kind === "options") {
        token.uses = [...token.uses, use];
        token.attached = attached;
      } else {
        tokens.push({ kind: "options", uses: [use], attached });
      }
      values = entry.value === undefined ? 0 : 1;
    } else if (entry.kind === "value") {
      tokens.push({ kind: "value", option: entry.option, arg: argAt(entry.option.args, values++) });
    } else if (entry.kind === "argument") {
      // Arguments are the selected command's, since no subcommand follows one.
      tokens.push({ kind: "argument", arg: argAt(command.args, args++) });
    } else if (entry.kind === "command") {
      tokens.push({ kind: "subcommand", command: entry.command });
    } else {
      tokens.push({ kind: "separator" });
    }
    last = entry;
  }
  return tokens;
}

/** Something the parser can't accept about a command line, and where it is. */
export interface Problem {
  /** What's wrong, in the words `run` prints. */
  message: string;
  /**
   * The index of the token it's in, or -1 for the program's name. A problem
   * with a command, like an argument it's missing, is in the token that names
   * the command. Undefined for a problem in no token, like an invalid default.
   */
  token: number | undefined;
  /** Where the value starts in the token, for a value attached to its option. */
  start: number | undefined;
}

/** How a spec reads a command line. See {@link analyze}. */
export interface Analysis {
  /** What the parser read each token as, in order. */
  tokens: Token[];
  /** Everything `run` would report about the line. Empty if it parses. */
  problems: Problem[];
  /** What the action gets, or null if there are problems. */
  result: ParseResult | null;
}

/**
 * How `spec` reads `argv`, the command line after the program's name. Every
 * token is read, even after one that's wrong. The problems are the ones `run`
 * would print, and the result is what its action would get.
 *
 * Rejects only if a `loadSpec` does.
 */
export async function analyze(spec: Spec, argv: readonly string[]): Promise<Analysis> {
  const line = await read(spec, argv, true);
  const byWord = tokens(line);
  try {
    return { tokens: byWord, problems: [], result: await finish(line) };
  } catch (error) {
    if (!(error instanceof ParseError)) {
      throw error;
    }
    const problems = error.problems.map(({ message, context }) => ({
      message,
      token: context.token,
      start: context.start,
    }));
    return { tokens: byWord, problems, result: null };
  }
}
