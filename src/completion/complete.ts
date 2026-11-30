/**
 * What the word being typed can become: the subcommands, options and values
 * the parser accepts there. The parser reads the line with `readNext`, so
 * completion always matches what it accepts: subcommands, options with their
 * relationship rules, and the values of the argument the word is for, from its
 * `suggestions`, `suggest`, `template` or parser.
 *
 * Native shells use this argument resolution for application callbacks.
 *
 * @module
 */

import type { Arg, SingleOrArray, Spec } from "../types.js";
import type { Suggestion, SuggestInit, Template } from "./types.js";
import { parserCompletions } from "./parser.js";
import { shownDescription } from "../help.js";
import { readNext } from "./resolve.js";
import type { NextToken } from "./resolve.js";
import { formStart } from "../forms.js";
import { entries, windows } from "../host.js";
import { asArray, singleOrArray } from "../util.js";

/** The first line of a description as help shows it. */
function firstLine(description: string | undefined): string | undefined {
  const shown = shownDescription(description);
  return shown ? shown.split("\n", 1)[0].trim() : undefined;
}

/** The names of `name` that `keep` accepts, or undefined if it accepts none. */
function keepNames(
  name: SingleOrArray<string>,
  keep: (name: string) => boolean,
): SingleOrArray<string> | undefined {
  if (typeof name === "string") {
    return keep(name) ? name : undefined;
  }
  return name.every(keep) ? name : singleOrArray(name.filter(keep));
}

/** A suggestion as completion offers it: an object, with its description's first line. */
function offered(suggestion: Suggestion | string): Suggestion {
  if (typeof suggestion === "string") {
    return { name: suggestion };
  }
  return { ...suggestion, description: firstLine(suggestion.description) };
}

/** The file system entries that `word` could become, for a path template. */
function paths(word: string, template: Template): Suggestion[] {
  // Windows paths can use either separator. Elsewhere `\` is part of a name.
  const isWindows = windows();
  const slash = Math.max(word.lastIndexOf("/"), isWindows ? word.lastIndexOf("\\") : -1);
  const dir = slash >= 0 ? word.slice(0, slash + 1) : "";
  const base = slash >= 0 ? word.slice(slash + 1) : word;
  // A folder ends with the separator the user typed last.
  const separator = slash >= 0 ? word[slash] : "/";
  const foldersOnly = template === "folders";
  const foundEntries = entries((isWindows ? dir.replaceAll("\\", "/") : dir) || ".");
  const found: Suggestion[] = [];
  for (const entry of foundEntries ?? []) {
    if (!entry.name.startsWith(base)) {
      continue;
    }
    const isDir = entry.isDirectory();
    if (foldersOnly && !isDir) {
      continue;
    }
    found.push({ name: `${dir}${entry.name}${isDir ? separator : ""}` });
  }
  return found;
}

/**
 * The values `arg` offers for `init.word`: its `suggestions`, then what each
 * suggester gives, in order, then the paths its template matches. An argument
 * that says nothing about completion offers what its parser accepts.
 */
async function argValues(arg: Arg, init: SuggestInit, includePaths = true): Promise<Suggestion[]> {
  const found: Suggestion[] = [];
  for (const suggestion of arg.suggestions ?? []) {
    found.push(offered(suggestion));
  }
  const suggest = arg.suggest;
  if (suggest) {
    const given = await Promise.all(
      typeof suggest === "function" ? [suggest(init)] : suggest.map((s) => s(init)),
    );
    for (const suggestions of given) {
      for (const suggestion of suggestions) {
        found.push(offered(suggestion));
      }
    }
  }
  if (includePaths && arg.template) {
    found.push(...paths(init.word, arg.template));
  }
  if (arg.suggestions === undefined && suggest === undefined && arg.template === undefined) {
    found.push(...parserCompletions(arg, init.word));
  }
  return found;
}

/** What `complete` reads the line as, besides the spec and the words. */
export interface CompleteOptions {
  /**
   * Offer options only once the word starts one of their names, and offer no
   * values when the parser reads the word as an option. Without it, options
   * are offered with everything else. Default: false.
   */
  optionsNeedDash?: boolean;
}

/** Which kinds of value the word can become. */
function wanted(next: NextToken, word: string, optionsNeedDash: boolean) {
  // Options that aren't POSIX compliant have no dash to wait for.
  if (!optionsNeedDash || next.directives.flagsArePosixNoncompliant) {
    return { values: true, options: true, subcommand: (_name: string) => true };
  }
  const starts = (name: string) => word !== "" && name.startsWith(word);
  const values = !next.partialIsOption;
  return {
    values,
    options: word !== "" && next.options().some(({ forms }) => forms.some(({ name }) => starts(name))),
    // A subcommand named like an option is offered once the word starts its name.
    subcommand: (name: string) => values || starts(name),
  };
}

/**
 * What `word` can become after `before`, as the parser reads the line:
 * subcommands, options, and the values of the argument the word is for.
 * `before` is the words after the program's name. Each value is offered once.
 *
 * The `completion` command uses this for runtime callbacks. Import it from
 * `@clo4/cli/completion` to complete a command line elsewhere, like in a prompt.
 *
 * The caller matches the suggestions against `word`, because each shell
 * matches its own way: fish fuzzily, zsh by the user's matcher-list,
 * PowerShell usually ignoring case, and Nushell by its configured matcher.
 * Only what's worked out from `word` depends on it, like the files a template
 * lists, or how a parser's pattern goes on.
 */
export async function complete(
  spec: Spec,
  before: readonly string[],
  word: string,
  options?: CompleteOptions,
): Promise<Suggestion[]> {
  const next = await readNext(spec, before, word);
  const found: Suggestion[] = [];

  const needsValue = next.attached !== null || next.value?.required === true;
  const want = needsValue ? null : wanted(next, word, options?.optionsNeedDash ?? false);
  found.push(...(await argumentCompletions(next, word, want?.values ?? true)));
  if (want) {
    for (const { command, names } of next.subcommands()) {
      if (!command.hidden) {
        const name = singleOrArray(names.filter(want.subcommand));
        if (name !== undefined) {
          found.push(offered({ name, description: command.description }));
        }
      }
    }
    if (want.options) {
      found.push(...optionCompletions(next));
    }
  }
  return once(found);
}

/**
 * Argument values for native shell scripts, which supply their own paths;
 * suggestions and parser completions still run in the application with the
 * same context as in-process completion. This is an internal shell protocol.
 */
export async function completeArgument(
  spec: Spec,
  before: readonly string[],
  word: string,
  optionsNeedDash = true,
): Promise<Suggestion[]> {
  const next = await readNext(spec, before, word);
  return once(await argumentCompletions(next, word, wanted(next, word, optionsNeedDash).values, false));
}

/** Values of the selected argument, with names taken by subcommands removed. */
async function argumentCompletions(
  next: NextToken,
  word: string,
  values: boolean,
  includePaths = true,
): Promise<Suggestion[]> {
  if (next.attached) {
    const { prefix, arg, value } = next.attached;
    return (await argValues(arg, { ...next.line, word: value }, includePaths)).map((suggestion) => ({
      ...suggestion,
      name:
        typeof suggestion.name === "string"
          ? prefix + suggestion.name
          : singleOrArray(suggestion.name.map((name) => prefix + name))!,
    }));
  }
  if (next.value?.required) {
    return next.value.arg ? argValues(next.value.arg, { ...next.line, word }, includePaths) : [];
  }
  const arg = next.value ? next.value.arg : next.arg;
  if (!values || !arg) {
    return [];
  }
  const taken = new Set(next.subcommands().flatMap(({ names }) => names));
  const found: Suggestion[] = [];
  for (const suggestion of await argValues(arg, { ...next.line, word }, includePaths)) {
    const name = keepNames(suggestion.name, (name) => !taken.has(name));
    if (name !== undefined) {
      found.push({ ...suggestion, name });
    }
  }
  return found;
}

/** The options the word can be, required ones first. */
function optionCompletions(next: NextToken): Suggestion[] {
  const required: Suggestion[] = [];
  const optional: Suggestion[] = [];
  for (const { option, forms, used } of next.options()) {
    // The parser lets a later use of an option override an earlier one, but
    // that's rarely what someone wants, so an option that isn't repeatable is
    // offered once.
    if (option.hidden || (used && !option.isRepeatable)) {
      continue;
    }
    let description = firstLine(option.description);
    if (option.dependsOn) {
      const needs = option.dependsOn.join(", ");
      description = description ? `${description} (requires ${needs})` : `requires ${needs}`;
    }
    if (option.isRequired) {
      description = description ? `${description} [required]` : "[required]";
    }
    // A name that requires its value joined by a separator is offered with
    // the separator, so the next Tab completes the value, with no space
    // between. An option's names all take the same separator. One whose value
    // is optional is offered bare, since it's complete without one.
    const bare = asArray(option.args)[0]?.isOptional === true;
    const name = singleOrArray(forms.map((form) => (bare ? form.name : formStart(form))));
    if (name !== undefined) {
      const suggestion: Suggestion = { name, description };
      if (!bare && forms[0].join !== null) {
        suggestion.incomplete = true;
      }
      (option.isRequired ? required : optional).push(suggestion);
    }
  }
  return [...required, ...optional];
}

/** `found` with each name once, where it first appears. */
function once(found: Suggestion[]): Suggestion[] {
  const seen = new Set<string>();
  const kept: Suggestion[] = [];
  for (const suggestion of found) {
    const name = keepNames(suggestion.name, (n) => !seen.has(n));
    if (name === undefined) {
      continue;
    }
    for (const n of asArray(name)) {
      seen.add(n);
    }
    kept.push(name === suggestion.name ? suggestion : { ...suggestion, name });
  }
  return kept;
}
