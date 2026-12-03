/** Runtime callback for shell scripts; never imported by ordinary execution. */
import type { ActionInit, Subcommand } from "../types.js";
import type { Shell } from "./types.js";
import { choice } from "../schemas.js";
import { complete, completeArgument } from "./complete.js";
import { print } from "../util.js";
import { formatCandidates } from "./format.js";
import { host } from "../host.js";
import { shownVersion } from "../help.js";
import { completionProtocol, outdatedExitCode, versionMismatchExitCode } from "./shell.js";

/**
 * What a script that's out of date shows. It doesn't say whether it was saved
 * or loaded by a shell started before the CLI changed, so it says what fixes
 * both.
 */
function outdatedMessage(name: string): string {
  const shell = host.env("SHELL_COMPLETION_GENERATOR") || "<shell>";
  return `The completion script for ${name} is out of date. Load the output of \`${name} completion ${shell}\` again.`;
}

/** The root's version the way a script has it: shown, or "" for none. */
function versionOf(path: ActionInit["path"]): string {
  const version = path[0].version;
  return version === undefined ? "" : shownVersion(version);
}

async function completeAction({ path, args, options }: ActionInit): Promise<number> {
  // Windows PowerShell drops an empty argument, so its script says the word
  // is empty with --empty-word instead of passing "".
  const emptyWord = options.has("--empty-word");
  const word = emptyWord || args.length === 0 ? "" : args[args.length - 1];
  const before = emptyWord ? args : args.slice(0, -1);
  const completions = options.has("--values-only")
    ? await completeArgument(path[0], before, word, options.has("--gate-options"))
    : await complete(path[0], before, word, {
        optionsNeedDash: options.has("--gate-options"),
      });
  const lines = formatCandidates(
    completions,
    options.get("--shell") as Shell,
    word,
    options.has("--values-only") || options.has("--raw"),
  );
  // A variable set to "" is no variable at all in PowerShell, so "" means no version.
  const stale = (host.env("SHELL_COMPLETION_CLI_VERSION") ?? "") !== versionOf(path);
  if (stale) {
    lines.unshift(outdatedMessage(path[0].name));
  }
  if (lines.length > 0) {
    print(lines.join("\n"));
  }
  return stale ? versionMismatchExitCode : 0;
}

/**
 * Hidden machine-facing subcommand for completion that needs the runtime.
 * The words after `--` are the command line; the last is the word being
 * completed. Prints the wire format selected by `--shell`.
 */
export const completeCommand: Subcommand = {
  name: "complete",
  description: "Resolve completion candidates for a partial command line",
  hidden: true,
  options: [
    {
      name: "--shell",
      description: "Print the lines this shell's completion script reads",
      // The built-ins use the public interface the way any spec does, so this
      // parser costs each Tab what a parser costs any CLI that has one. Make
      // that cheaper in the shared code rather than leave the parser out here.
      args: { name: "shell", parse: choice("bash", "zsh", "fish", "powershell", "nushell") },
      isRequired: true,
    },
    {
      name: "--gate-options",
      description: "Only suggest options after a leading dash",
    },
    {
      name: "--values-only",
      description: "Resolve argument suggestions without filesystem templates",
      hidden: true,
    },
    {
      name: "--raw",
      description: "Print unquoted values with descriptions and incomplete flags",
      hidden: true,
    },
    {
      name: "--empty-word",
      description: "The word being completed is empty, so every word is before it",
    },
  ],
  args: { name: "words", isVariadic: true, isOptional: true },
  action: completeAction,
};

/**
 * `completion complete` for a script of another protocol, or from before there
 * was one. A flag such a script passes is a word to it, and so is everything
 * after the first word, so nothing it passes is an error that stops it from
 * saying so. See {@link completionProtocol}.
 */
const outdatedCommand: Subcommand = {
  name: "complete",
  hidden: true,
  parserDirectives: { flagsArePosixNoncompliant: true, optionsMustPrecedeArguments: true },
  args: { name: "words", isVariadic: true, isOptional: true },
  action({ path }) {
    if (host.env("SHELL_COMPLETION_PROTOCOL") !== undefined) {
      print(outdatedMessage(path[0].name));
    }
    return outdatedExitCode;
  },
};

/**
 * The `completion complete` the calling script can use: the callback if the
 * script speaks this protocol, or one that tells it it's out of date. Read
 * when the command line enters `complete`, before its flags, which another
 * protocol's script may write differently.
 */
export function callbackCommand(): Subcommand {
  return host.env("SHELL_COMPLETION_PROTOCOL") === String(completionProtocol)
    ? completeCommand
    : outdatedCommand;
}
