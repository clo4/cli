/** Small shared helpers for shell generation and callback formatting. */
import type { Spec } from "../types.js";
import { shownVersion } from "../help.js";

export function completionName(name: string, shell: string): string {
  const encoded = Array.from(name, (char) =>
    /^[A-Za-z0-9]$/.test(char) ? char : `_${char.codePointAt(0)!.toString(16)}_`,
  ).join("");
  return `__${encoded}_completion_${shell}`;
}

/**
 * Single-quote a string for PowerShell. A quote is written twice, and
 * PowerShell reads the curly single quotes as quotes too.
 */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}

/**
 * Quote a string for Nushell. A single-quoted string has no escapes, so a name
 * with a quote in it is written as a double-quoted string instead.
 */
export function nuQuote(value: string): string {
  if (!value.includes("'")) {
    return `'${value}'`;
  }
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Whether `value` starts with `word`, ignoring case. */
export function startsWithAnyCase(value: string, word: string): boolean {
  return value.slice(0, word.length).toLowerCase() === word.toLowerCase();
}

/**
 * The version of the protocol between the completion scripts and the
 * `completion complete` callback: the flags and environment a script gives
 * it, and the lines and exit codes it gives back. Bump it with any change to
 * either, since a saved script keeps the protocol it was generated with.
 *
 * However the protocol changes, these stay the same, so a script of any
 * protocol can tell that it's out of date:
 *
 * - The script runs `<cli> completion complete`.
 * - It sets `SHELL_COMPLETION_PROTOCOL` to its protocol, and
 *   `SHELL_COMPLETION_GENERATOR` to its shell.
 * - For a script of another protocol, the callback exits with
 *   {@link outdatedExitCode} and prints a message as its only line. It prints
 *   nothing to a script that doesn't set the variable, from before there was
 *   a protocol, which would offer every line it read as a completion.
 */
export const completionProtocol = 1;

/** The callback's exit code for a script of another protocol. See {@link completionProtocol}. */
export const outdatedExitCode = 3;

/**
 * The callback's exit code for a script generated for another version of the
 * CLI, the root's `version`, which the script sets in
 * `SHELL_COMPLETION_CLI_VERSION`. The first line is a message, and the
 * completions follow as usual. Part of protocol 1.
 */
export const versionMismatchExitCode = 4;

/** The root's version as a script gives it in `SHELL_COMPLETION_CLI_VERSION`: shown, or "" for none. */
export function scriptVersion(spec: Spec): string {
  return spec.version === undefined ? "" : shownVersion(spec.version);
}
