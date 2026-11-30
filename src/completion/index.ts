/**
 * Programmatic completion, separate from the default CLI entrypoint.
 * Add `CLI.completion` from `@clo4/cli` to a spec for shell integration.
 *
 * @module
 */
export { complete } from "./complete.js";
export type { CompleteOptions } from "./complete.js";
export type { Shell, Suggester, Suggestion, SuggestInit, Template } from "./types.js";
