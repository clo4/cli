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

/**
 * Subcommand that prints an installation script for the requested shell.
 * Without an argument, list supported shells. Every CLI should include it in
 * its root `subcommands`, alongside `help` in its root options.
 *
 * Generate and load the script at shell startup. The script and its internal
 * completion protocol can change between releases.
 *
 * All supported shells complete static specs and finite parser grammars natively.
 * They start the CLI for suggesters, complex parsers and unloaded commands.
 * Scripts set `SHELL_COMPLETION_GENERATOR` to the shell name. Completion calls argument
 * suggesters without running the selected command's action.
 */
export const completion: Subcommand = {
  name: "completion",
  description: "Print a shell completion script",
  args: {
    name: "shell",
    isOptional: true,
    description: "Shell to print the script for",
    parse: /* @__PURE__ */ choice(...shellNames),
  },
  subcommands: [
    {
      name: "complete",
      description: "Resolve completion candidates for a partial command line",
      hidden: true,
      loadSpec: () => import("./completion/runtime.js").then((module) => module.callbackCommand()),
    },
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
      description: "Print native PowerShell completions",
      loadSpec: () => import("./completion/powershell.js").then((module) => module.powershellCommand),
    },
    {
      name: "nushell",
      description: "Print native Nushell completions",
      loadSpec: () => import("./completion/nushell.js").then((module) => module.nushellCommand),
    },
  ],
  action() {
    print(`Supported shells: ${shellNames.join(", ")}`);
  },
};
