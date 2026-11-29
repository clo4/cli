/**
 * Eager completion command definitions. Each shell loads its implementation
 * only when selected; the callback loads its body only when invoked.
 *
 * @module
 */
import type { Subcommand } from "./types.js";
import { choice } from "./schemas.js";
import { print } from "./util.js";

const shellNames = ["bash", "zsh", "fish", "powershell", "nushell"] as const;

/** Shells supported by the built-in `completion` subcommand. */
export type Shell = (typeof shellNames)[number];

/** The parser shared by the shell argument and callback option. */
const shellSchema = /* @__PURE__ */ choice(...shellNames);

/**
 * Hidden machine-facing subcommand the completion scripts call on every Tab.
 * The words after `--` are the command line; the last is the word being
 * completed. Prints the wire format selected by `--shell`.
 */
const completeCommand: Subcommand = {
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
      args: { name: "shell", parse: shellSchema },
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
  async action(init) {
    const { completeAction } = await import("./completion/runtime.js");
    return completeAction(init);
  },
};

/**
 * Subcommand that prints an installation script for the requested shell.
 * Without an argument, list supported shells. Add it to the root's `subcommands`.
 *
 * Generate and load the script at shell startup. The script and its internal
 * completion protocol can change between releases.
 *
 * Bash, Fish and Zsh complete static specs and finite parser grammars in the shell.
 * They start the CLI for suggesters, complex parsers and unloaded commands.
 * Other shells start the CLI on each completion request. Scripts set
 * `SHELL_COMPLETION_GENERATOR` to the shell name. Completion calls argument
 * suggesters without running the selected command's action.
 */
export const completion: Subcommand = {
  name: "completion",
  description: "Print a shell completion script",
  args: {
    name: "shell",
    isOptional: true,
    description: "Shell to print the script for",
    parse: shellSchema,
  },
  subcommands: [
    completeCommand,
    {
      name: "bash",
      description: "Print native Bash completions",
      loadSpec: () => import("./completion/bash.js").then((module) => module.bashCommand),
    },
    {
      name: "fish",
      description: "Print native Fish completions",
      loadSpec: () => import("./completion/fish.js").then((module) => module.fishCommand),
    },
    {
      name: "zsh",
      description: "Print native Zsh completions",
      loadSpec: () => import("./completion/zsh.js").then((module) => module.zshCommand),
    },
    {
      name: "powershell",
      description: "Print PowerShell completions",
      loadSpec: () => import("./completion/powershell.js").then((module) => module.powershellCommand),
    },
    {
      name: "nushell",
      description: "Print Nushell completions",
      loadSpec: () => import("./completion/nushell.js").then((module) => module.nushellCommand),
    },
  ],
  action() {
    print(`Supported shells: ${shellNames.join(", ")}`);
  },
};
