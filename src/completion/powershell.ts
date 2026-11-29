/** PowerShell completion backed by in-process completion. Loaded on demand. */
import type { Spec, Subcommand } from "../types.js";
import { print } from "../util.js";
import { psQuote } from "./shell.js";

export function powershellScript(spec: Spec): string {
  const name = spec.name;
  // The arguments go through an array so that PowerShell passes `--` on to
  // the CLI. Windows PowerShell drops an empty argument, so an empty word is
  // passed as --empty-word. The word is passed without the quote it was
  // opened with.
  const stringAst = "[System.Management.Automation.Language.StringConstantExpressionAst]";
  return `Register-ArgumentCompleter -Native -CommandName ${psQuote(name)} -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $elements = $commandAst.CommandElements
  $first = $elements[0]
  $bin = if ($first -is ${stringAst}) { $first.Value } else { $first.Extent.Text }
  if (-not (Get-Command $bin -ErrorAction SilentlyContinue)) { return }
  $partial = $wordToComplete
  if ($partial.StartsWith("'")) { $partial = $partial.Substring(1).TrimEnd("'").Replace("''", "'") }
  elseif ($partial.StartsWith('"')) { $partial = $partial.Substring(1).TrimEnd('"') }
  $arguments = @('completion', 'complete', '--shell', 'powershell', '--gate-options')
  if ($partial -eq '') { $arguments += '--empty-word' }
  $arguments += '--'
  for ($i = 1; $i -lt $elements.Count; $i++) {
    $element = $elements[$i]
    if ($element.Extent.EndOffset -ge $cursorPosition) { break }
    if ($element -is ${stringAst}) {
      $arguments += $element.Value
    } else {
      $arguments += $element.Extent.Text
    }
  }
  if ($partial -ne '') { $arguments += $partial }
  $previous = $env:SHELL_COMPLETION_GENERATOR
  $env:SHELL_COMPLETION_GENERATOR = 'powershell'
  try {
    $lines = & $bin @arguments 2>$null
  } finally {
    $env:SHELL_COMPLETION_GENERATOR = $previous
  }
  foreach ($line in $lines) {
    $text, $value, $tooltip = $line -split "\`t", 3
    [System.Management.Automation.CompletionResult]::new($text, $value, 'ParameterValue', $tooltip)
  }
}`;
}

export const powershellCommand: Subcommand = {
  name: "powershell",
  description: "Print PowerShell completions",
  action({ path }) {
    print(powershellScript(path[0]));
  },
};
