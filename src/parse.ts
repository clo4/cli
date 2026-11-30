/**
 * The command-line parser. It reads a command line one word at a time, and
 * the path from the root to the current command is all it keeps of the spec:
 * each lookup walks the spec there and stops at the first match. The spec
 * checks make the first match the only one.
 *
 * Each rule is decided at the word that has what the rule needs, so the end of
 * the line only finishes what had to wait for it: the arguments and options
 * that are missing, and each argument's parser.
 *
 * @module
 */

import type { Action, Arg, CommandPath, Option, OptionArgs, Spec, Subcommand } from "./types.js";
import { addDefaults, argAt, hasParse, maxArgs, minArgs, unusedDefaults } from "./args.js";
import {
  ambiguousCommand,
  emptyCommand,
  excludesOption,
  incorrectSeparator,
  missingOption,
  missingSeparator,
  optionNames,
  ParseError,
  Problem,
  requiresOption,
  separatorAfterArguments,
  takesNoArguments,
  tooFewArguments,
  tooFewOptionArguments,
  tooManyArguments,
  tooManyRepetitions,
  unknownCommand,
  unknownOption,
} from "./errors.js";
import type { DidYouMean, ErrorContext } from "./errors.js";
import { parseValues } from "./values.js";
import type { ValueList } from "./values.js";
import { asArray } from "./util.js";

type Command = Spec | Subcommand;

export interface ParseResult {
  /** The positional arguments: each one a string, or what its parser gave. */
  args: unknown[];
  argSeparatorIndex: number;
  /** The options used, as the action receives them. */
  options: OptionArgs<unknown>;
  path: CommandPath;
  /**
   * The action to run: the last option action used, or else the selected
   * command's action. Undefined for a command without an action, which
   * prints its help.
   */
  action: Action | undefined;
}

/** The parser directives in effect at a command, with defaults filled in. */
export interface Directives {
  optionArgSeparators: readonly string[];
  flagsArePosixNoncompliant: boolean;
  optionsMustPrecedeArguments: boolean;
  subcommandsMatchUniquePrefix: boolean;
}

const rootDirectives: Directives = {
  optionArgSeparators: ["="],
  flagsArePosixNoncompliant: false,
  optionsMustPrecedeArguments: false,
  subcommandsMatchUniquePrefix: false,
};

/**
 * The directives at `command`, below a command where `above` are in effect. A
 * command inherits each one until it sets it.
 */
export function directivesOf(command: Command, above: Directives): Directives {
  const set = command.parserDirectives;
  if (set === undefined) {
    return above;
  }
  const separators = set.optionArgSeparators;
  return {
    // An empty string is no list of separators, which the spec checks report.
    optionArgSeparators: separators ? asArray<string>(separators) : above.optionArgSeparators,
    flagsArePosixNoncompliant: set.flagsArePosixNoncompliant ?? above.flagsArePosixNoncompliant,
    optionsMustPrecedeArguments: set.optionsMustPrecedeArguments ?? above.optionsMustPrecedeArguments,
    subcommandsMatchUniquePrefix: set.subcommandsMatchUniquePrefix ?? above.subcommandsMatchUniquePrefix,
  };
}

/** The directives in effect at the last command on `path`. */
export function directivesAt(path: readonly Command[]): Directives {
  let directives = rootDirectives;
  for (let i = 0; i < path.length; i++) {
    directives = directivesOf(path[i], directives);
  }
  return directives;
}

/** Whether `name` is one of the names of `item`. */
function named(item: Option | Subcommand, name: string): boolean {
  return typeof item.name === "string" ? item.name === name : item.name.includes(name);
}

/**
 * The option `name` means at the last command on `path`: one of that
 * command's own, or else the nearest persistent option above it. In one list,
 * the later option wins, though the spec checks allow a name only once.
 */
export function findOption(path: readonly Command[], name: string): Option | null {
  const at = path.length - 1;
  for (let i = at; i >= 0; i--) {
    const options = path[i].options;
    if (options === undefined) {
      continue;
    }
    for (let j = options.length - 1; j >= 0; j--) {
      const option = options[j];
      if ((i === at || option.isPersistent) && named(option, name)) {
        return option;
      }
    }
  }
  return null;
}

/**
 * The options that can be used at the last command on `path`: its own options
 * that aren't persistent, then the persistent options of every command on the
 * path, from the root down. Help lists them in two sections in that order.
 */
export function optionsAt(path: readonly Command[]): { local: Option[]; persistent: Option[] } {
  const local: Option[] = [];
  const persistent: Option[] = [];
  for (let i = 0; i < path.length; i++) {
    const options = path[i].options;
    if (options === undefined) {
      continue;
    }
    for (let j = 0; j < options.length; j++) {
      if (options[j].isPersistent) {
        persistent.push(options[j]);
      } else if (i === path.length - 1) {
        local.push(options[j]);
      }
    }
  }
  return { local, persistent };
}

/** The visible subcommands of `command` that `word` starts a name of. */
function prefixMatches(command: Command, word: string): Subcommand[] {
  const matches: Subcommand[] = [];
  const subcommands = command.subcommands;
  if (word === "" || subcommands === undefined) {
    return matches;
  }
  for (let i = 0; i < subcommands.length; i++) {
    const subcommand = subcommands[i];
    if (!subcommand.hidden && asArray(subcommand.name).some((name) => name.startsWith(word))) {
      matches.push(subcommand);
    }
  }
  return matches;
}

/**
 * The subcommand of `command` that `word` names: the first with that exact
 * name, or with `prefix`, the only visible one whose name `word` starts.
 */
export function findCommand(command: Command, word: string, prefix: boolean): Subcommand | null {
  const subcommands = command.subcommands;
  if (subcommands === undefined) {
    return null;
  }
  for (let i = 0; i < subcommands.length; i++) {
    if (named(subcommands[i], word)) {
      return subcommands[i];
    }
  }
  if (!prefix) {
    return null;
  }
  const matches = prefixMatches(command, word);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Why `word` names no subcommand of `command`, as an error message and the
 * names a user could have meant. It's only made for a line with a problem.
 */
function unmatched(
  command: Command,
  word: string,
  prefix: boolean,
): { message: string; didYouMean?: DidYouMean } {
  if (word === "") {
    return { message: emptyCommand };
  }
  const matches = prefix ? prefixMatches(command, word) : [];
  if (matches.length > 0) {
    const possible: string[] = [];
    for (const match of matches) {
      for (const name of asArray(match.name)) {
        if (name.startsWith(word)) {
          possible.push(name);
        }
      }
    }
    return { message: ambiguousCommand(word, possible) };
  }
  const choices: (readonly string[])[] = [];
  for (const subcommand of command.subcommands ?? []) {
    if (!subcommand.hidden) {
      choices.push(asArray(subcommand.name));
    }
  }
  return { message: unknownCommand(word), didYouMean: { input: word, choices } };
}

/**
 * What a command with a `loadSpec` sets: what its parent reads before the
 * command loads. A parent's help and completion have shown these, so they're
 * the ones used.
 */
export const stubKeys = ["name", "description", "hidden"] as const;

/**
 * The command the parser carries on with in place of `stub`, once its
 * `loadSpec` has given `loaded`: everything `loaded` has, under each of the
 * {@link stubKeys} that `stub` sets. Neither object is changed.
 */
export function inPlaceOf(stub: Subcommand, loaded: Subcommand): Subcommand {
  const whole: Subcommand = { ...loaded, loadSpec: undefined };
  for (const key of stubKeys) {
    if (stub[key] !== undefined) {
      Object.assign(whole, { [key]: stub[key] });
    }
  }
  return whole;
}

/**
 * `command`, or the command that stands in its place once its `loadSpec` has
 * run, as a promise only if the `loadSpec` gives one.
 */
export function load(command: Subcommand): Subcommand | Promise<Subcommand> {
  if (command.loadSpec === undefined) {
    return command;
  }
  const loaded = command.loadSpec();
  return typeof (loaded as Promise<Subcommand>).then === "function"
    ? Promise.resolve(loaded).then((whole) => inPlaceOf(command, whole))
    : inPlaceOf(command, loaded as Subcommand);
}

/**
 * `path` with each command that has a `loadSpec` loaded, for a caller that
 * can't wait, like help. Throws if a `loadSpec` gives a promise.
 */
export function loadedPath<P extends readonly [Command, ...Subcommand[]]>(path: P): P {
  let copy: [Command, ...Subcommand[]] | null = null;
  for (let i = 1; i < path.length; i++) {
    const loaded = load(path[i]);
    if (loaded instanceof Promise) {
      // Nobody waits for the load, so it mustn't become an unhandled rejection.
      loaded.catch(() => {});
      throw new Error(
        `The command '${asArray(path[i].name)[0]}' isn't loaded, and its loadSpec returned a promise to wait for first`,
      );
    }
    if (loaded !== path[i]) {
      copy ??= [...path];
      copy[i] = loaded;
    }
  }
  return (copy ?? path) as unknown as P;
}

/**
 * The first separator in `word`, and where it starts: the longer of two that
 * start at the same place. The separator is "" if there's none.
 */
function firstSeparator(word: string, separators: readonly string[]): { at: number; separator: string } {
  let at = -1;
  let separator = "";
  for (let i = 0; i < separators.length; i++) {
    const candidate = separators[i];
    const index = word.indexOf(candidate);
    if (index !== -1 && (at === -1 || index < at || (index === at && candidate.length > separator.length))) {
      at = index;
      separator = candidate;
    }
  }
  return { at, separator };
}

/**
 * The token of a word written like options: one option, or several chained
 * short options, in the order used, each with the option its name refers to,
 * or null if none does.
 */
export interface OptionsToken {
  kind: "options";
  uses: readonly { readonly option: Option | null; readonly name: string }[];
  /**
   * The value the word has after its last option, valid or not: where it
   * starts, the separator before it, which is "" if there's none, and the
   * argument it's for, which is undefined if the option takes none.
   */
  attached: { start: number; separator: string; arg: Arg | undefined } | null;
}

/** What the parser reads one word of the command line as. See {@link tokenOf}. */
export type Token =
  | { kind: "subcommand"; command: Subcommand }
  | OptionsToken
  /** `--`, the end of options. */
  | { kind: "separator" }
  /** A value of the option before it, for `arg`. */
  | { kind: "value"; option: Option; arg: Arg | undefined }
  /** A positional argument of the command, for `arg`, or for none if the command has no room for it. */
  | { kind: "argument"; arg: Arg | undefined };

const separatorToken: Token = Object.freeze({ kind: "separator" });

/** Every use of one option on a line, and the values they gave. */
interface Uses {
  values: unknown[];
  /** Each use the values are from. A use of an option that isn't repeatable replaces the ones before it. */
  each: Use[];
}

/** One use of an option: the name it was used by, its word, and where its values are. */
interface Use {
  name: string;
  word: number;
  /** Where its values start in its option's values. */
  from: number;
  /** How many of them were typed. */
  typed: number;
  /** Where a value attached to the option's name starts in its word, or -1. */
  start: number;
}

/** The last option used, which the next words can be values of. */
interface Open {
  option: Option;
  uses: Uses;
  use: Use;
  /** How many values it needs. */
  needs: number;
  /** Whether it takes any number of values. */
  variadic: boolean;
  /**
   * Whether it takes values as words of their own: not if it requires a
   * separator, or once a value has been attached.
   */
  separate: boolean;
}

/** An option used that rules another out: its `exclusiveOn` names it as `name`, and it was first used at `word`. */
interface Ban {
  option: Option;
  name: string;
  word: number;
}

/** Until the first argument, which ends subcommands. */
const START = 0;
/** After the first argument. */
const ARGS = 1;
/** After `--`, or after the first argument where options must precede arguments. Every word is an argument. */
const REST = 2;

/** A command line, read so far. */
export interface Line {
  /** The commands from the root to the current one, each loaded. */
  path: [Spec, ...Subcommand[]];
  /** The index of the word that named each command on the path, -1 for the root. */
  entered: number[];
  directives: Directives;
  args: unknown[];
  /** The index of the word each argument is. */
  argWords: number[];
  argSeparatorIndex: number;
  used: Map<Option, Uses>;
  open: Open | null;
  /** {@link START}, {@link ARGS} or {@link REST}. */
  mode: number;
  /** The index of the word being read. */
  word: number;
  /** The last option action used. */
  action: Action | undefined;
  /** Whether an option used has an argument with a parser. */
  parses: boolean;
  /** The first word that can't be read the way it's written, like an unknown option. */
  fatal: Problem | null;
  /**
   * The first argument the command has no room for, or the first word that
   * names no subcommand where one could be. An option action allows them.
   */
  extra: Problem | null;
  /** Each `dependsOn` of the options used, resolved where the option was used. */
  waiting: { option: Option; name: string; needed: Option | null; word: number }[] | null;
  /**
   * The options that the `exclusiveOn` of an option used rules out, resolved
   * where it was used, and each rule that does.
   */
  banned: Map<Option, Ban[]> | null;
  /** Each rule an option used breaks, because the other option was used too. */
  excludes: Ban[] | null;
}

/** The context of a problem at the current command, in the word at index `word`. */
function context(s: Line, word: number | undefined, start?: number): ErrorContext {
  return { path: [...s.path], token: word, start };
}

/** Keep the first word that can't be read, at `word` unless that's the word being read. */
function fail(s: Line, message: string, word = s.word, start?: number): void {
  s.fatal ??= new Problem(context(s, word, start), message);
}

/** A line with nothing read yet. */
function start(spec: Spec): Line {
  return {
    path: [spec],
    entered: [-1],
    directives: directivesOf(spec, rootDirectives),
    args: [],
    argWords: [],
    argSeparatorIndex: -1,
    used: new Map(),
    open: null,
    mode: START,
    word: -1,
    action: undefined,
    parses: false,
    fatal: null,
    extra: null,
    waiting: null,
    banned: null,
    excludes: null,
  };
}

const current = (s: Line): Command => s.path[s.path.length - 1];

/** Whether the open option can take the next word as a value. */
export function room(s: Line): boolean {
  const open = s.open;
  return open !== null && open.separate && (open.use.typed < open.needs || open.variadic);
}

/** Whether the next word can be an option, which it can't after `--`. */
export const optionsAllowed = (s: Line): boolean => s.mode !== REST;

/**
 * Whether the next word can name a subcommand: not after an argument, and not
 * while the open option is waiting for a value, even one it can only take
 * attached. An attached value is its last.
 */
export function subcommandsAllowed(s: Line): boolean {
  const open = s.open;
  if (s.mode !== START || open === null) {
    return s.mode === START;
  }
  return !room(s) && (open.use.typed >= open.needs || open.use.start !== -1);
}

/**
 * How `word` reads as options at the current command, or null if it isn't
 * written like one. A word written like an option whose first name refers to
 * no option is still options, with a null option for that name. It changes
 * nothing.
 */
export function optionsIn(s: Line, word: string): OptionsToken | null {
  if (word.length < 2 || word.charCodeAt(0) !== 45 /* - */ || s.mode === REST) {
    return null;
  }
  const literal = s.directives.flagsArePosixNoncompliant;
  if (!literal && word.charCodeAt(1) !== 45) {
    return shortOptions(s, word);
  }
  // `--name` or `--name=value`, or `-name` in literal mode. The separator
  // that appears first splits it, so the value can contain the others.
  const { at, separator } = firstSeparator(word, s.directives.optionArgSeparators);
  const name = separator ? word.slice(0, at) : word;
  const option = findOption(s.path, name);
  // In literal mode, a word that names no option is an argument.
  if (option === null && literal) {
    return null;
  }
  const attached =
    option !== null && separator
      ? { start: at + separator.length, separator, arg: argAt(option.args, 0) }
      : null;
  return { kind: "options", uses: [{ option, name }], attached };
}

/**
 * The token of a word like `-abc`, `-ovalue` or `-o=value`. An option that
 * takes values takes the rest of the word, after a separator if one follows.
 * So does an option without values that a separator follows, unless the next
 * character is an option, so `-v=1` fails like `--verbose=1`.
 */
function shortOptions(s: Line, word: string): OptionsToken {
  const separators = s.directives.optionArgSeparators;
  const uses: { option: Option | null; name: string }[] = [];
  for (let i = 1; i < word.length; i++) {
    const name = `-${word[i]}`;
    const option = findOption(s.path, name);
    uses.push({ option, name });
    if (option === null || i === word.length - 1) {
      continue;
    }
    let separator = "";
    for (let j = 0; j < separators.length; j++) {
      if (word.startsWith(separators[j], i + 1)) {
        separator = separators[j];
        break;
      }
    }
    if (option.args !== undefined || (separator && findOption(s.path, `-${word[i + 1]}`) === null)) {
      return {
        kind: "options",
        uses,
        attached: { start: i + 1 + separator.length, separator, arg: argAt(option.args, 0) },
      };
    }
  }
  return { kind: "options", uses, attached: null };
}

/**
 * The token `word` is, read next: `--`, options, a value of the open option, a
 * subcommand, or an argument. It changes nothing, and every word is read as
 * this says.
 */
export function tokenOf(s: Line, word: string): Token {
  if (s.mode === REST) {
    return { kind: "argument", arg: argAt(current(s).args, s.args.length) };
  }
  if (word === "--") {
    return separatorToken;
  }
  // A word written like an option is one, unless its first name refers to no
  // option and the open option has room. Then it's a value, like `-5`.
  const options = optionsIn(s, word);
  if (options !== null && (options.uses[0].option !== null || !room(s))) {
    return options;
  }
  if (room(s)) {
    const { option, use } = s.open!;
    return { kind: "value", option, arg: argAt(option.args, use.typed) };
  }
  // The spec checks keep subcommands from being named like options, so a
  // word is only looked up as a subcommand once it isn't an option.
  if (subcommandsAllowed(s)) {
    const command = findCommand(current(s), word, s.directives.subcommandsMatchUniquePrefix);
    if (command !== null) {
      return { kind: "subcommand", command };
    }
  }
  return { kind: "argument", arg: argAt(current(s).args, s.args.length) };
}

/** End the open option's values, and add the defaults of the arguments it left out. */
function close(s: Line): void {
  const open = s.open;
  if (open === null) {
    return;
  }
  s.open = null;
  const { option, uses, use } = open;
  if (use.typed < open.needs) {
    fail(s, tooFewOptionArguments(use.name, minArgs(option.args), maxArgs(option.args)), use.word);
  } else {
    addDefaults(uses.values as string[], option.args, use.typed);
  }
}

/** Read a use of `option`, named `name`, in the word being read. */
function useOption(s: Line, option: Option, name: string): void {
  close(s);
  const word = s.word;
  let uses = s.used.get(option);
  if (uses === undefined) {
    const by = s.banned?.get(option);
    if (by !== undefined) {
      (s.excludes ??= []).push(...by);
    }
    if (option.exclusiveOn !== undefined) {
      exclude(s, option, by);
    }
    if (option.dependsOn !== undefined) {
      for (const needed of option.dependsOn) {
        // Resolved here, where the names mean what the option means by them.
        (s.waiting ??= []).push({ option, name: needed, needed: findOption(s.path, needed), word });
      }
    }
    uses = { values: [], each: [] };
    s.used.set(option, uses);
  } else if (!option.isRepeatable) {
    // The last use wins, so a user can override a flag a shell alias sets.
    uses.values = [];
    uses.each = [];
  } else if (typeof option.isRepeatable === "number" && uses.each.length >= option.isRepeatable) {
    fail(s, tooManyRepetitions);
  }
  if (option.action !== undefined) {
    s.action = option.action;
  }
  if (option.args !== undefined) {
    s.parses ||= hasParse(option.args);
  }
  const use: Use = { name, word, from: uses.values.length, typed: 0, start: -1 };
  uses.each.push(use);
  s.open = {
    option,
    uses,
    use,
    needs: minArgs(option.args),
    variadic: maxArgs(option.args) === Infinity,
    separate: !option.requiresSeparator,
  };
}

/**
 * Check what `option`'s `exclusiveOn` names, as they resolve here, where it's
 * first used: one used before it is a problem, and one used after it will be,
 * so it's ruled out. Each name only needs looking up once, and an option that
 * isn't exclusive on anything never looks at the rules of the others.
 *
 * `by` are the options used before that ruled `option` out. Two options that
 * name each other are one problem, which the first of them reports.
 */
function exclude(s: Line, option: Option, by: readonly Ban[] | undefined): void {
  let seen: Option[] | null = null;
  for (const name of option.exclusiveOn!) {
    const other = findOption(s.path, name);
    // A second name of the same option is the same rule.
    if (other === null || seen?.includes(other) || by?.some((ban) => ban.option === other)) {
      continue;
    }
    (seen ??= []).push(other);
    // An option that excludes itself can't be used at all.
    if (s.used.has(other) || other === option) {
      (s.excludes ??= []).push({ option, name, word: s.word });
    } else {
      const banned = (s.banned ??= new Map());
      const bans = banned.get(other);
      if (bans === undefined) {
        banned.set(other, [{ option, name, word: s.word }]);
      } else {
        bans.push({ option, name, word: s.word });
      }
    }
  }
}

/** Read the value attached to the open option in `word`, from `start`, after `separator`. */
function attach(s: Line, word: string, start: number, separator: string): void {
  const open = s.open!;
  const { option, use } = open;
  // It's the only value of this use, so no later word can be one.
  open.separate = false;
  if (option.args === undefined) {
    fail(s, takesNoArguments(use.name), s.word, start);
    return;
  }
  const required = option.requiresSeparator;
  if (required === true && separator === "") {
    fail(s, missingSeparator(s.directives.optionArgSeparators[0] ?? "=", use.name));
  } else if (typeof required === "string" && separator !== required) {
    fail(s, incorrectSeparator(required, separator));
  }
  open.uses.values.push(word.slice(start));
  use.typed++;
  use.start = start;
}

/** Keep the problem of a name that refers to no option, with the names a user could have meant. */
function unknown(s: Line, name: string): void {
  if (s.fatal !== null) {
    return;
  }
  const choices: string[][] = [];
  const { local, persistent } = optionsAt(s.path);
  for (const option of local.concat(persistent)) {
    const names = option.hidden
      ? []
      : asArray(option.name).filter((each) => findOption(s.path, each) === option);
    if (names.length > 0) {
      choices.push(names);
    }
  }
  s.fatal = unknownOption(name, choices, context(s, s.word));
}

/** Read `word` as an argument. */
function addArg(s: Line, word: string): void {
  close(s);
  const command = current(s);
  // The first word past the limit. Where a subcommand could be, it's one that didn't match.
  if (s.extra === null && s.args.length >= maxArgs(command.args)) {
    if (s.mode === START && command.subcommands?.length) {
      const { message, didYouMean } = unmatched(command, word, s.directives.subcommandsMatchUniquePrefix);
      s.extra = new Problem(context(s, s.word), message, didYouMean);
    } else {
      s.extra = new Problem(context(s, s.word), tooManyArguments(word));
    }
  }
  s.args.push(word);
  s.argWords.push(s.word);
  if (s.mode === START) {
    s.mode = s.directives.optionsMustPrecedeArguments ? REST : ARGS;
  }
}

/**
 * Read `word` as `token`, which {@link tokenOf} says it is. Returns a promise
 * if the subcommand it names is loading, which the next word has to wait for.
 */
function apply(s: Line, word: string, token: Token): Promise<void> | null {
  switch (token.kind) {
    case "value": {
      const open = s.open!;
      open.uses.values.push(word);
      open.use.typed++;
      return null;
    }
    case "argument":
      addArg(s, word);
      return null;
    case "options": {
      const uses = token.uses;
      for (let i = 0; i < uses.length; i++) {
        const { option, name } = uses[i];
        if (option === null) {
          unknown(s, name);
        } else {
          useOption(s, option, name);
        }
      }
      // Only a known option, the last one used, has a value attached.
      if (token.attached !== null) {
        attach(s, word, token.attached.start, token.attached.separator);
      }
      return null;
    }
    case "separator":
      close(s);
      s.mode = REST;
      if (s.extra === null && s.args.length >= maxArgs(current(s).args)) {
        s.extra = new Problem(context(s, s.word), separatorAfterArguments);
      }
      s.argSeparatorIndex = s.args.length;
      return null;
    case "subcommand": {
      close(s);
      s.entered.push(s.word);
      const loaded = load(token.command);
      if (loaded instanceof Promise) {
        return loaded.then((command) => enter(s, command));
      }
      enter(s, loaded);
      return null;
    }
  }
}

function enter(s: Line, command: Subcommand): void {
  s.path.push(command);
  s.directives = directivesOf(command, s.directives);
}

/** Read the next word: the token it was read as, and the load to wait for before the word after it, if any. */
function step(s: Line, word: string): { token: Token; loading: Promise<void> | null } {
  s.word++;
  const token = tokenOf(s, word);
  return { token, loading: apply(s, word, token) };
}

/**
 * Read `words` for `spec`. A parse stops at the first word that can't be
 * read, since what comes after it can't be read with any confidence. A
 * `lenient` read carries on, the way completion and analysis read a line.
 * `onToken` is given the token each word was read as.
 */
export async function read(
  spec: Spec,
  words: readonly string[],
  lenient = false,
  onToken?: (token: Token) => void,
): Promise<Line> {
  const s = start(spec);
  for (let i = 0; i < words.length; i++) {
    const { token, loading } = step(s, words[i]);
    onToken?.(token);
    if (s.fatal !== null && !lenient) {
      break;
    }
    if (loading !== null) {
      await loading;
    }
  }
  return s;
}

/**
 * Throw everything that's wrong with the line once it has ended, then run
 * each argument's parser. Returns what the line was parsed as, or a promise
 * of it if a parser runs.
 *
 * A word that can't be read is reported alone. Otherwise every problem is
 * reported together, with each value its parser rejected, since they don't
 * depend on each other. An option with an action, like --help, skips the
 * checks of what's missing and runs no argument's parser, as long as every
 * word could be read.
 */
export function finish(s: Line): ParseResult | Promise<ParseResult> {
  if (s.fatal !== null) {
    throw new ParseError([s.fatal]);
  }
  // The open option ends with the line. Too few values for it is reported
  // with everything else.
  close(s);
  const command = current(s);
  const skips = s.action !== undefined;
  let problems: Problem[] | null = null;
  if (!skips) {
    if (s.extra !== null) {
      problems = [s.extra];
    }
    if (s.args.length < minArgs(command.args)) {
      (problems ??= []).push(
        new Problem(
          context(s, s.entered[s.entered.length - 1]),
          tooFewArguments(minArgs(command.args), maxArgs(command.args)),
        ),
      );
    }
  }
  if (s.fatal !== null) {
    (problems ??= []).push(s.fatal);
  }
  let parses = s.parses || hasParse(command.args);
  if (!skips) {
    for (const { option, name, needed, word } of s.waiting ?? []) {
      if (needed === null || !s.used.has(needed)) {
        (problems ??= []).push(new Problem(context(s, word), requiresOption(option, name)));
      }
    }
    // In the order of the options that rule each other out.
    for (const { option, name, word } of s.excludes?.sort((a, b) => a.word - b.word) ?? []) {
      (problems ??= []).push(new Problem(context(s, word), excludesOption(option, name)));
    }
    // The one look at every option in scope, which isn't known until now: a
    // required option has to have been used, and the defaults of one that
    // wasn't go through its parser. A missing option is a problem with the
    // command that defines it.
    const last = s.path.length - 1;
    const check = (option: Option, depth: number) => {
      if (s.used.has(option)) {
        return;
      }
      if (option.isRequired) {
        (problems ??= []).push(
          new Problem(context(s, s.entered[depth]), missingOption(asArray(option.name)[0])),
        );
      }
      parses ||= option.args !== undefined && hasParse(option.args);
    };
    for (const option of command.options ?? []) {
      if (!option.isPersistent) {
        check(option, last);
      }
    }
    for (let depth = 0; depth <= last; depth++) {
      for (const option of s.path[depth].options ?? []) {
        if (option.isPersistent) {
          check(option, depth);
        }
      }
    }
  }
  // Defaults are added after the checks, so they never count as typed.
  const given = s.args.length;
  addDefaults(s.args as string[], command.args, given);
  if (!skips && parses) {
    return parsed(s, problems, given);
  }
  if (problems !== null) {
    throw new ParseError(problems);
  }
  return result(s, null);
}

/**
 * {@link finish}, for a line with an argument's parser to run. It's a function
 * of its own so that a parse without one never compiles it.
 */
async function parsed(s: Line, problems: Problem[] | null, given: number): Promise<ParseResult> {
  const command = current(s);
  const positional: ValueList = {
    args: command.args,
    name: null,
    values: s.args,
    from: 0,
    end: s.args.length,
    typed: given,
    words: s.argWords,
    word: -1,
    start: -1,
  };
  // The values of each use, in the order the line used them.
  const uses: ValueList[] = [];
  for (const [option, { values, each }] of s.used) {
    if (option.args === undefined || !hasParse(option.args)) {
      continue;
    }
    for (let i = 0; i < each.length; i++) {
      const { name, word, from, typed, start } = each[i];
      const end = i + 1 < each.length ? each[i + 1].from : values.length;
      uses.push({ args: option.args, name, values, from, end, typed, word, start });
    }
  }
  uses.sort((a, b) => a.word - b.word);
  // An action reads the defaults of the options that weren't used too.
  const defaults = new Map<Option, unknown[]>();
  const unused: ValueList[] = [];
  const { local, persistent } = optionsAt(s.path);
  for (const option of local.concat(persistent)) {
    if (option.args === undefined || !hasParse(option.args) || s.used.has(option) || defaults.has(option)) {
      continue;
    }
    const values = unusedDefaults(option);
    if (values !== undefined) {
      defaults.set(option, values);
      unused.push({
        args: option.args,
        name: optionNames(option),
        values,
        from: 0,
        end: values.length,
        typed: 0,
        word: -1,
        start: -1,
      });
    }
  }
  await parseValues(context(s, undefined), problems, [positional, ...uses, ...unused]);
  return result(s, defaults);
}

function result(s: Line, defaults: ReadonlyMap<Option, unknown[]> | null): ParseResult {
  return {
    path: s.path,
    action: s.action ?? current(s).action,
    args: s.args,
    argSeparatorIndex: s.argSeparatorIndex,
    options: reader(s, defaults),
  };
}

/**
 * The options used, as an action reads them. A name means what it means at
 * the selected command, which is what the types of `spec` let an action ask
 * for: one of the command's own options, or a persistent one above it.
 * `defaults` has what the defaults of each unused option parsed to, if an
 * argument's parser ran. Each function is a property of its own, so an action
 * can take one off and call it alone.
 */
export function reader(s: Line, defaults: ReadonlyMap<Option, unknown[]> | null): OptionArgs<unknown> {
  const { path, used } = s;
  const all = (name: string): unknown[] => {
    const option = findOption(path, name);
    if (option === null) {
      return [];
    }
    return used.get(option)?.values ?? defaults?.get(option) ?? unusedDefaults(option) ?? [];
  };
  return {
    has: (name) => {
      const option = findOption(path, name);
      return option !== null && used.has(option);
    },
    // The spec's types, or the caller, say what each value is. See `OptionArgs`.
    get: ((name: string) => all(name)[0]) as OptionArgs<unknown>["get"],
    all: all as OptionArgs<unknown>["all"],
    count: (name) => {
      const option = findOption(path, name);
      return option === null ? 0 : (used.get(option)?.each.length ?? 0);
    },
  };
}

/**
 * Parse `input` for `spec`. Resolves to what the action gets, or rejects with
 * a `ParseError` of everything wrong with the line.
 */
export async function parse(input: readonly string[], spec: Spec): Promise<ParseResult> {
  return finish(await read(spec, input));
}

/** Reads a command line one word at a time. See {@link tokenReader}. */
export interface TokenReader {
  /** Read the next word, and resolve to the token it is, once the command before it has loaded. */
  read(word: string): Promise<Token>;
  /** The token {@link read} would read `word` as, without reading it. */
  peek(word: string): Promise<Token>;
  /** End the line, and resolve to what it was parsed as, like {@link parse}. */
  finish(): Promise<ParseResult>;
}

/**
 * Start reading a command line for `spec`, to say what each word is read as
 * in turn. A word that's wrong doesn't stop it, and
 * {@link TokenReader.finish} reports the problem.
 */
export function tokenReader(spec: Spec): TokenReader {
  const s = start(spec);
  let loading: Promise<void> | null = null;
  const settle = async () => {
    const pending = loading;
    loading = null;
    await pending;
  };
  return {
    async read(word) {
      await settle();
      const next = step(s, word);
      loading = next.loading;
      return next.token;
    },
    async peek(word) {
      await settle();
      return tokenOf(s, word);
    },
    async finish() {
      await settle();
      return finish(s);
    },
  };
}

/** Where names read as subcommands lead. See {@link readNames}. */
export interface NamesRead {
  /** The commands from the root to the last one the names entered. */
  path: CommandPath;
  /** The problem the parser reports if a name is an unknown or ambiguous command. */
  error: Problem | null;
  /** The subcommands the next name can lead to, hidden ones included. Empty once the names have ended. */
  subcommands: readonly Subcommand[];
}

/**
 * Read `names` after the last command on `path` as names of subcommands, the
 * way the parser reads a word where no option can be. Each name that names a
 * subcommand enters it, and the names end at the first one that doesn't. That
 * name is an error where the parser reports it as an unknown or ambiguous
 * command: where the command has subcommands and takes no arguments.
 * Otherwise it's an argument, and the names after it are ignored. Every
 * command on `path` must be loaded.
 */
export async function readNames(path: CommandPath, names: readonly string[]): Promise<NamesRead> {
  const commands = [...path] as [Spec, ...Subcommand[]];
  let directives = directivesAt(commands);
  for (const name of names) {
    const command = commands[commands.length - 1];
    const prefix = directives.subcommandsMatchUniquePrefix;
    const next = findCommand(command, name, prefix);
    if (next === null) {
      let error: Problem | null = null;
      if (command.subcommands?.length && maxArgs(command.args) === 0) {
        const { message, didYouMean } = unmatched(command, name, prefix);
        error = new Problem({ path: [...commands] }, message, didYouMean);
      }
      return { path: commands, error, subcommands: [] };
    }
    const loaded = await load(next);
    commands.push(loaded);
    directives = directivesOf(loaded, directives);
  }
  return { path: commands, error: null, subcommands: commands[commands.length - 1].subcommands ?? [] };
}
