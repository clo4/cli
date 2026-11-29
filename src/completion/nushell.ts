/** Nushell completion backed by in-process completion. Loaded on demand. */
import type { Spec, Subcommand } from "../types.js";
import { print } from "../util.js";
import { nuQuote, completionName } from "./shell.js";

export function nushellScript(spec: Spec): string {
  const name = spec.name;
  const id = completionName(name, "nushell");
  // Nushell has one completer for every external command, so the script
  // keeps the completer that was set before and hands it other commands.
  // The spans keep the quotes they were typed with, the command's included,
  // so the script removes them. A command on Windows can be typed with its
  // extension.
  const previous = `$${id}_previous_completer`;
  const names = ["", ".exe", ".cmd", ".bat"].map((extension) => nuQuote(name + extension)).join(" ");
  return `let ${id}_previous_completer = $env.config.completions.external.completer?
$env.config.completions.external.completer = {|spans|
  let words = $spans | each {|span|
    let quote = $span | str substring 0..0
    if $quote in ["'", '"', '\`'] { $span | str substring 1.. | str trim --right --char $quote } else { $span }
  }
  let command = $words.0
  if ($command | path basename) not-in [${names}] {
    return (if ${previous} != null { do ${previous} $spans })
  }
  if (which $command | is-empty) { return }
  $env.SHELL_COMPLETION_GENERATOR = 'nushell'
  ^$command completion complete --shell nushell --gate-options -- ...($words | skip 1)
    | complete
    | get stdout
    | lines
    | each {|line|
      let parts = $line | split row "\\t"
      { value: $parts.0, description: ($parts | get 1? | default "") }
    }
}`;
}

export const nushellCommand: Subcommand = {
  name: "nushell",
  description: "Print Nushell completions",
  action({ path }) {
    print(nushellScript(path[0]));
  },
};
