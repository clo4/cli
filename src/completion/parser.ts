/** Compile bounded parser completions into a finite lookup table for shells. */
import type { Arg } from "../types.js";
import type { Suggestion } from "./types.js";
import { describeParser } from "../description.js";
import { accepts, bare, completionsOf, isParser } from "../schemas.js";
import type { Part } from "../schemas.js";

interface ParserTable {
  /** Standard JSON Schema enums don't depend on the partly typed word. */
  suggestions?: readonly Suggestion[];
  /** Built-in grammars preserve their incremental, case-sensitive completion. */
  inputs?: readonly { word: string; suggestions: readonly Suggestion[] }[];
}

// A finite grammar can still expand exponentially. Keep generation time and
// script size bounded; larger grammars retain the runtime implementation.
const maxValues = 512;
const maxInputs = 8192;
const maxCharacters = 262_144;

/** Finite literal branches; unbounded numeric/text branches add no candidates. */
interface Language {
  values: string[];
  unbounded: boolean;
}

function language(part: Part, depth: number, active: Set<object>): Language | undefined {
  if (typeof part === "string") {
    return { values: [part], unbounded: false };
  }
  const parser = bare(part);
  if (depth > 32 || active.has(parser)) {
    return undefined;
  }
  const shape = parser.completionShape?.();
  if (!shape) {
    return undefined;
  }
  if (shape.kind === "empty") {
    return { values: [], unbounded: true };
  }
  active.add(parser);
  try {
    if (shape.kind === "optional") {
      const values = language(shape.part, depth + 1, active);
      return values && { values: [...new Set(["", ...values.values])], unbounded: values.unbounded };
    }
    let values = shape.kind === "seq" ? [""] : [];
    let unbounded = false;
    for (const child of shape.parts) {
      const next = language(child, depth + 1, active);
      if (!next || (shape.kind === "seq" && next.unbounded)) {
        return undefined;
      }
      unbounded ||= next.unbounded;
      if (shape.kind === "choice") {
        values.push(...next.values);
      } else {
        if (values.length * next.values.length > maxValues) {
          return undefined;
        }
        values = values.flatMap((prefix) => next.values.map((suffix) => prefix + suffix));
      }
      values = [...new Set(values)];
      if (values.length > maxValues || values.reduce((sum, value) => sum + value.length, 0) > maxCharacters) {
        return undefined;
      }
    }
    return { values, unbounded };
  } finally {
    active.delete(parser);
  }
}

/**
 * Literal choices, nested finite sequences and optional parts (including maps
 * and labels) are compiled by querying the real parser at every possible input
 * prefix. This preserves greedy reads, incomplete candidates and overlapping
 * literals without a second parser implementation in each shell. Choices may
 * also contain bare numeric/text branches. Unbounded sequences, repetition and
 * opaque grammars use runtime callbacks. Bare number/text parsers offer no
 * candidates and need no callback at all.
 */
export function staticParser(arg: Arg): ParserTable | undefined {
  const parse = arg.parse;
  if (!parse) {
    return undefined;
  }
  try {
    if (!isParser(parse)) {
      const choices = describeParser(arg)?.choices;
      return choices && { suggestions: choices.map((name) => ({ name })) };
    }
    if (bare(parse).completionShape?.().kind === "empty") {
      return { suggestions: [] };
    }
    const languageOf = language(parse, 0, new Set());
    const values = languageOf?.values;
    if (!values || values.some((value) => /[\0\t\r\n]/.test(value))) {
      return undefined;
    }
    const prefixes = new Set<string>();
    for (const value of values) {
      for (let index = 0; index <= value.length; index++) {
        prefixes.add(value.slice(0, index));
        if (prefixes.size > maxInputs) {
          return undefined;
        }
      }
    }
    const inputs: { word: string; suggestions: readonly Suggestion[] }[] = [];
    let characters = 0;
    for (const word of prefixes) {
      const suggestions = parserCompletions(arg, word);
      characters +=
        word.length + suggestions.reduce((sum, suggestion) => sum + String(suggestion.name).length, 0);
      if (characters > maxCharacters) {
        return undefined;
      }
      inputs.push({ word, suggestions });
    }
    return { inputs };
  } catch {
    return undefined;
  }
}

/**
 * What the partly typed `word` could become, as the parser of `arg` says, for
 * completion to offer. A built-in parser gives the text that can come next,
 * and a value that isn't whole yet, like `1920x`, is `incomplete`. Another schema
 * gives the values its JSON Schema lists. It's a function of its own so that
 * a CLI that never completes leaves it out of a bundle.
 */
export function parserCompletions(arg: Arg, word: string): Suggestion[] {
  const parse = arg.parse;
  if (parse === undefined) {
    return [];
  }
  if (isParser(parse)) {
    return completionsOf(parse, word).map((value) =>
      accepts(parse, value) ? { name: value } : { name: value, incomplete: true },
    );
  }
  return (describeParser(arg)?.choices ?? []).map((name) => ({ name }));
}
