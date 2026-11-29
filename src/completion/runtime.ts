/** Runtime callback for shell scripts; never imported by ordinary execution. */
import type { ActionInit, Subcommand } from "../types.js";
import type { Shell } from "./types.js";
import { choice } from "../schemas.js";
import { complete, completeArgument } from "./complete.js";
import { print } from "../util.js";
import { formatCandidates } from "./format.js";

async function completeAction({ path, args, options }: ActionInit): Promise<void> {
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
  if (lines.length > 0) {
    print(lines.join("\n"));
  }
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
