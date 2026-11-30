/** Types for completion suggestions and shell integration. */
import type { CommandPath, OptionArgs, SingleOrArray } from "../types.js";

/** Shells supported by the built-in `completion` subcommand. */
export type Shell = "bash" | "zsh" | "fish" | "powershell" | "nushell";

/**
 * A built-in completion template.
 *
 * Resolves to the shell's native path completion. Completions only — no effect
 * on parsing.
 */
export type Template = "filepaths" | "folders" | ["folders", "filepaths"] | ["filepaths", "folders"];

/**
 * A single completion suggestion.
 *
 * This is a deliberately small subset of the Fig `Suggestion` shape — just the
 * fields the completion engine uses. Presentational fields (icon, priority,
 * displayName, insertValue, type) are intentionally omitted.
 */
export interface Suggestion {
  /**
   * Value inserted when the suggestion is accepted. An array is names that
   * mean the same thing, like an option's `-t` and `--times`, offered
   * together.
   */
  name: SingleOrArray<string>;

  /** Additional information shown next to the suggestion. */
  description?: string;

  /**
   * The value needs more text after it, like `1920x` or `--mode=`, so no space
   * follows it when it's accepted.
   */
  incomplete?: boolean;
}

/**
 * What a {@link Suggester} gets: what the action would get from the line typed
 * so far, as strings, and the word being typed.
 */
export interface SuggestInit {
  /** The partly typed value. For `--target=pro`, it's `pro`. */
  word: string;

  /** The commands from the root to the one the value is for. */
  path: CommandPath;

  /** That command's positional arguments so far. */
  args: readonly string[];

  /** Index of the `--` argument separator among `args`, or -1 if it wasn't typed. */
  argSeparatorIndex: number;

  /** The options used so far, read the way an action reads them. */
  options: OptionArgs;
}

/**
 * Works out the values completion offers for an argument when the user
 * presses Tab. It runs inside the CLI, and doesn't affect parsing.
 */
export type Suggester = (
  init: SuggestInit,
) => readonly (Suggestion | string)[] | Promise<readonly (Suggestion | string)[]>;
