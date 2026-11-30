/**
 * The command-line parser. It reads a command line in one forward pass: each
 * word is classified by what came before it, then recorded in the line's
 * tape, where its entries say what it was. Each rule is checked as soon as a
 * word settles it, so the end of the line only finishes what had to wait for
 * it.
 *
 * Nothing of the spec is kept but the path to the current command. Each name
 * is looked up along that path when a word needs it, and the first match
 * wins. The spec checks make the first match the only one.
 *
 * @module
 */

import type { Action, CommandPath, Option, OptionArgs, Spec, Subcommand } from "./types.js";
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
import type { DidYouMean } from "./errors.js";
import { parseValues, targetOf } from "./values.js";
import type { Job } from "./values.js";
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

/*
 * The spec, along the path.
 */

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

/** The directives at `command`, below a command where `above` are in effect. Each is inherited until a command sets it. */
export function directivesOf(command: Command, above: Directives): Directives {
  const set = command.parserDirectives;
  if (set === undefined) {
    return above;
  }
  return {
    // An empty string is no list of separators, which the spec checks report.
    optionArgSeparators: set.optionArgSeparators
      ? asArray<string>(set.optionArgSeparators)
      : above.optionArgSeparators,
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
    const options = path[i].options ?? [];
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
    for (const option of path[i].options ?? []) {
      if (option.isPersistent) {
        persistent.push(option);
      } else if (i === path.length - 1) {
        local.push(option);
      }
    }
  }
  return { local, persistent };
}

/** The visible subcommands of `command` that `word` starts a name of. */
function prefixMatches(command: Command, word: string): Subcommand[] {
  if (word === "") {
    return [];
  }
  return (command.subcommands ?? []).filter(
    (sub) => !sub.hidden && asArray(sub.name).some((name) => name.startsWith(word)),
  );
}

/**
 * The subcommand of `command` that `word` names: the first with that exact
 * name, or with `prefix`, the only visible one whose name `word` starts.
 */
export function findCommand(command: Command, word: string, prefix: boolean): Subcommand | null {
  for (const subcommand of command.subcommands ?? []) {
    if (named(subcommand, word)) {
      return subcommand;
    }
  }
  const matches = prefix ? prefixMatches(command, word) : [];
  return matches.length === 1 ? matches[0] : null;
}

/** Why `word` names no subcommand of `command`, and the names a user could have meant. */
export function unmatched(
  command: Command,
  word: string,
  prefix: boolean,
): { message: string; didYouMean?: DidYouMean } {
  if (word === "") {
    return { message: emptyCommand };
  }
  const matches = prefix ? prefixMatches(command, word) : [];
  if (matches.length > 0) {
    const names = matches.flatMap((match) => asArray(match.name).filter((name) => name.startsWith(word)));
    return { message: ambiguousCommand(word, names) };
  }
  const choices = (command.subcommands ?? []).filter((sub) => !sub.hidden).map((sub) => asArray(sub.name));
  return { message: unknownCommand(word), didYouMean: { input: word, choices } };
}

/**
 * What a command with a `loadSpec` sets: what its parent reads before the
 * command loads. A parent's help and completion have shown these, so they're
 * the ones used.
 */
export const stubKeys = ["name", "description", "hidden"] as const;

/**
 * The command that stands in place of `stub` once its `loadSpec` has given
 * `loaded`: everything `loaded` has, under each of the {@link stubKeys} that
 * `stub` sets. Neither object is changed.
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

/** `command`, or the command in its place once its `loadSpec` has run, as a promise only if the `loadSpec` gives one. */
export function load(command: Subcommand): Subcommand | Promise<Subcommand> {
  if (command.loadSpec === undefined) {
    return command;
  }
  const loaded = command.loadSpec();
  return loaded instanceof Promise
    ? loaded.then((whole) => inPlaceOf(command, whole))
    : inPlaceOf(command, loaded);
}

/** `path` with each command that has a `loadSpec` loaded, for a caller that can't wait, like help. */
export function loadedPath<P extends readonly [Command, ...Subcommand[]]>(path: P): P {
  const loaded = path.map((command, i) => (i === 0 ? command : load(command as Subcommand)));
  const pending = loaded.findIndex((command) => command instanceof Promise);
  if (pending !== -1) {
    // Nobody waits for the load, so it mustn't become an unhandled rejection.
    (loaded[pending] as Promise<Subcommand>).catch(() => {});
    const name = asArray(path[pending].name)[0];
    throw new Error(
      `The command '${name}' isn't loaded, and its loadSpec returned a promise to wait for first`,
    );
  }
  return loaded as unknown as P;
}

/*
 * The line.
 */

/** What a word of the command line was read as. A word of chained options, like `-abc`, is an entry for each. */
export type Entry =
  | { kind: "command"; word: number; command: Subcommand }
  | OptionEntry
  /** A value of the option before it. */
  | { kind: "value"; word: number; option: Option; value: string }
  /** A positional argument of the command. */
  | { kind: "argument"; word: number; value: string }
  /** `--`, the end of options. */
  | { kind: "separator"; word: number };

/**
 * A use of an option, or of a name that refers to none, at the command at
 * `depth` on the path. `value` is the value attached to the name, valid or
 * not: `x` in `--out=x` or `-ox`. It starts at `start` in the word, after
 * `separator`, which is "" if there's none.
 */
export interface OptionEntry {
  kind: "option";
  word: number;
  depth: number;
  name: string;
  option: Option | null;
  value?: string;
  start?: number;
  separator?: string;
}

/** One use of an option: its entry, the values it gave, and the defaults of the arguments it left out. */
interface Use {
  entry: OptionEntry & { option: Option };
  values: unknown[];
  /** How many of the values were typed. */
  typed: number;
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
  /** What each word was read as, in order. */
  tape: Entry[];
  /** How many words were read. */
  words: number;
  /** {@link START}, {@link ARGS} or {@link REST}. */
  stage: number;
  /** The last option used, while its values can still come. */
  open: Use | null;
  /** Each option used, and its uses. A use of an option that isn't repeatable replaces the ones before it. */
  uses: Map<Option, Use[]>;
  args: unknown[];
  argSeparatorIndex: number;
  /** The last option action used. */
  action: Action | undefined;
  /**
   * The index in {@link errors} of the first word that named no option, after
   * which no word can be read with any confidence, or -1.
   */
  stopped: number;
  /** What's wrong with the words that were read. An option action can't fix these. */
  errors: Problem[];
  /** The first argument the command has no room for, or word that names no subcommand where one could be. */
  extra: Problem | null;
}

const current = (s: Line): Command => s.path[s.path.length - 1];

function problem(
  s: Line,
  word: number | undefined,
  message: string,
  start?: number,
  didYouMean?: DidYouMean,
): Problem {
  return new Problem({ path: [...s.path], token: word, start }, message, didYouMean);
}

/** Whether the open option can take the next word as a value: not once a value is attached, nor if it requires one. */
export function room(s: Line): boolean {
  const open = s.open;
  if (open === null || open.entry.value !== undefined || open.entry.option.requiresSeparator) {
    return false;
  }
  return open.typed < minArgs(open.entry.option.args) || maxArgs(open.entry.option.args) === Infinity;
}

/** Whether the next word can name a subcommand: not after an argument, nor while the open option waits for a value. */
export function subcommandsAllowed(s: Line): boolean {
  const open = s.open;
  const waiting =
    open !== null && open.entry.value === undefined && open.typed < minArgs(open.entry.option.args);
  return s.stage === START && !waiting && !room(s);
}

/** Whether the next word can be an option, which it can't after `--`. */
export const optionsAllowed = (s: Line): boolean => s.stage !== REST;

/*
 * Classifying a word. Nothing here changes the line.
 */

/**
 * The first separator in `word`, and where it starts: the longer of two that
 * start at the same place. The separator is "" if there's none.
 */
function firstSeparator(word: string, separators: readonly string[]): { at: number; separator: string } {
  let at = -1;
  let separator = "";
  for (const candidate of separators) {
    const index = word.indexOf(candidate);
    if (index !== -1 && (at === -1 || index < at || (index === at && candidate.length > separator.length))) {
      at = index;
      separator = candidate;
    }
  }
  return { at, separator };
}

/**
 * The options `word` uses at the current command, or null if it isn't one.
 * A name that refers to no option is still an entry, with a null option.
 */
function optionsIn(s: Line, word: string, directives: Directives): OptionEntry[] | null {
  const literal = directives.flagsArePosixNoncompliant;
  if (!literal && word.charCodeAt(1) !== 45 /* - */) {
    return shortOptions(s, word, directives.optionArgSeparators);
  }
  // `--name` or `--name=value`, or `-name` in literal mode. The separator
  // that appears first splits it, so the value can contain the others.
  const { at, separator } = firstSeparator(word, directives.optionArgSeparators);
  const name = separator ? word.slice(0, at) : word;
  const option = findOption(s.path, name);
  // In literal mode, a word that names no option is an argument.
  if (option === null && literal) {
    return null;
  }
  const entry: OptionEntry = { kind: "option", word: s.words, depth: s.path.length - 1, name, option };
  if (option !== null && separator) {
    entry.start = at + separator.length;
    entry.value = word.slice(entry.start);
    entry.separator = separator;
  }
  return [entry];
}

/**
 * The entries of a word like `-abc`, `-ovalue` or `-o=value`. An option that
 * takes values takes the rest of the word, after a separator if one follows.
 * So does an option without values that a separator follows, unless the next
 * character is an option, so `-v=1` fails like `--verbose=1`.
 */
function shortOptions(s: Line, word: string, separators: readonly string[]): OptionEntry[] {
  const entries: OptionEntry[] = [];
  for (let i = 1; i < word.length; i++) {
    const name = `-${word[i]}`;
    const option = findOption(s.path, name);
    const entry: OptionEntry = { kind: "option", word: s.words, depth: s.path.length - 1, name, option };
    entries.push(entry);
    if (option === null || i === word.length - 1) {
      continue;
    }
    const separator = separators.find((each) => word.startsWith(each, i + 1)) ?? "";
    if (option.args !== undefined || (separator && findOption(s.path, `-${word[i + 1]}`) === null)) {
      entry.start = i + 1 + separator.length;
      entry.value = word.slice(entry.start);
      entry.separator = separator;
      break;
    }
  }
  return entries;
}

/**
 * What `word` is read as, next: `--`, options, a value of the open option, a
 * subcommand, or an argument. A word written like an option is one, unless
 * its first name refers to no option and the open option has room. Then it's
 * a value, like `-5`.
 */
export function classify(s: Line, word: string): Entry[] {
  const index = s.words;
  if (s.stage === REST) {
    return [{ kind: "argument", word: index, value: word }];
  }
  if (word === "--") {
    return [{ kind: "separator", word: index }];
  }
  const directives = directivesAt(s.path);
  if (word.length > 1 && word.charCodeAt(0) === 45 /* - */) {
    const options = optionsIn(s, word, directives);
    if (options !== null && (options[0].option !== null || !room(s))) {
      return options;
    }
  }
  if (room(s)) {
    return [{ kind: "value", word: index, option: s.open!.entry.option, value: word }];
  }
  // The spec checks keep subcommands from being named like options, so a
  // word is only looked up as a subcommand once it isn't one.
  if (subcommandsAllowed(s)) {
    const command = findCommand(current(s), word, directives.subcommandsMatchUniquePrefix);
    if (command !== null) {
      return [{ kind: "command", word: index, command }];
    }
  }
  return [{ kind: "argument", word: index, value: word }];
}

/*
 * Recording a word. Each rule is checked here, at the word that settles it.
 */

/** End the open option's values: it needs enough of them, and the defaults fill in the rest. */
function close(s: Line): void {
  const use = s.open;
  if (use === null) {
    return;
  }
  s.open = null;
  const { option, name, word } = use.entry;
  if (use.typed < minArgs(option.args)) {
    s.errors.push(problem(s, word, tooFewOptionArguments(name, minArgs(option.args), maxArgs(option.args))));
  } else {
    addDefaults(use.values as string[], option.args, use.typed);
  }
}

/** Record a use of an option. */
function use(s: Line, entry: OptionEntry): void {
  const option = entry.option;
  if (option === null) {
    unknown(s, entry);
    return;
  }
  let uses = s.uses.get(option);
  if (uses === undefined) {
    uses = [];
    s.uses.set(option, uses);
  } else if (!option.isRepeatable) {
    // The last use wins, so a user can override a flag a shell alias sets.
    uses.length = 0;
  } else if (typeof option.isRepeatable === "number" && uses.length >= option.isRepeatable) {
    s.errors.push(problem(s, entry.word, tooManyRepetitions));
  }
  if (option.action !== undefined) {
    s.action = option.action;
  }
  const open: Use = { entry: entry as Use["entry"], values: [], typed: 0 };
  uses.push(open);
  s.open = open;
  if (entry.value !== undefined) {
    attach(s, open);
  }
}

/** Record the value attached to the name of `use`'s option. */
function attach(s: Line, use: Use): void {
  const { option, name, word, value, start, separator } = use.entry;
  if (option.args === undefined) {
    s.errors.push(problem(s, word, takesNoArguments(name), start));
    return;
  }
  const required = option.requiresSeparator;
  if (required === true && separator === "") {
    s.errors.push(
      problem(s, word, missingSeparator(directivesAt(s.path).optionArgSeparators[0] ?? "=", name)),
    );
  } else if (typeof required === "string" && separator !== required) {
    s.errors.push(problem(s, word, incorrectSeparator(required, separator!)));
  }
  use.values.push(value);
  use.typed = 1;
}

/** Record a name that refers to no option, with the names a user could have meant. */
function unknown(s: Line, entry: OptionEntry): void {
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
  if (s.stopped === -1) {
    s.stopped = s.errors.length;
  }
  s.errors.push(unknownOption(entry.name, choices, { path: [...s.path], token: entry.word }));
}

/** Record a positional argument, or `--`. The first word past the command's limit is a problem, which an option action allows. */
function argument(s: Line, entry: Entry & { kind: "argument" | "separator" }): void {
  const command = current(s);
  if (s.extra === null && s.args.length >= maxArgs(command.args)) {
    if (entry.kind === "separator") {
      s.extra = problem(s, entry.word, separatorAfterArguments);
    } else if (s.stage === START && command.subcommands?.length) {
      // Where a subcommand could be, it's one that didn't match.
      const { message, didYouMean } = unmatched(
        command,
        entry.value,
        directivesAt(s.path).subcommandsMatchUniquePrefix,
      );
      s.extra = problem(s, entry.word, message, undefined, didYouMean);
    } else {
      s.extra = problem(s, entry.word, tooManyArguments(entry.value));
    }
  }
  if (entry.kind === "separator") {
    s.stage = REST;
    s.argSeparatorIndex = s.args.length;
    return;
  }
  s.args.push(entry.value);
  if (s.stage === START) {
    s.stage = directivesAt(s.path).optionsMustPrecedeArguments ? REST : ARGS;
  }
}

/** Record `entry`, the next of the line. The reader enters a command once it has loaded. */
function record(s: Line, entry: Entry): void {
  // A name that refers to no option leaves the open option as it was, for a
  // lenient read to carry on from.
  if (entry.kind !== "value" && !(entry.kind === "option" && entry.option === null)) {
    close(s);
  }
  s.tape.push(entry);
  if (entry.kind === "option") {
    use(s, entry);
  } else if (entry.kind === "value") {
    s.open!.values.push(entry.value);
    s.open!.typed++;
  } else if (entry.kind !== "command") {
    argument(s, entry);
  }
}

/** A line with nothing read yet. */
export function start(spec: Spec): Line {
  return {
    path: [spec],
    tape: [],
    words: 0,
    stage: START,
    open: null,
    uses: new Map(),
    args: [],
    argSeparatorIndex: -1,
    action: undefined,
    stopped: -1,
    errors: [],
    extra: null,
  };
}

/** Read the next word. Returns a promise if it names a command that's loading, which the next word has to wait for. */
export function step(s: Line, word: string): Promise<void> | null {
  const entries = classify(s, word);
  for (const entry of entries) {
    record(s, entry);
  }
  s.words++;
  const last = entries[entries.length - 1];
  if (last.kind !== "command") {
    return null;
  }
  const loaded = load(last.command);
  if (loaded instanceof Promise) {
    return loaded.then((command) => void s.path.push(command));
  }
  s.path.push(loaded);
  return null;
}

/**
 * Read `words` for `spec`. A parse stops at a word that names no option, since
 * what comes after it can't be read with any confidence. A `lenient` read
 * carries on, the way completion and analysis read a line.
 */
export async function read(spec: Spec, words: readonly string[], lenient = false): Promise<Line> {
  const s = start(spec);
  for (const word of words) {
    const loading = step(s, word);
    if (s.stopped !== -1 && !lenient) {
      break;
    }
    if (loading !== null) {
      await loading;
    }
  }
  return s;
}

/*
 * The end of the line.
 */

/**
 * Throw everything that's wrong with the line once it has ended, then run
 * each argument's parser. Returns what the line was parsed as, or a promise
 * of it if a parser runs.
 *
 * Every problem is reported together, with each value its parser rejected.
 * An option with an action, like --help, skips the checks of what the line is
 * missing, and no argument's parser runs, but it can't fix a word that's
 * wrong. A line that stopped reports only what was read up to where it did.
 */
export function finish(s: Line): ParseResult | Promise<ParseResult> {
  if (s.stopped !== -1) {
    throw new ParseError(s.errors.slice(0, s.stopped + 1));
  }
  close(s);
  const problems = [...s.errors];
  const command = current(s);
  const given = s.args.length;
  let defaults: Option[] = [];
  if (s.action === undefined) {
    if (s.extra !== null) {
      problems.push(s.extra);
    }
    if (given < minArgs(command.args)) {
      const message = tooFewArguments(minArgs(command.args), maxArgs(command.args));
      problems.push(problem(s, entered(s, s.path.length - 1), message));
    }
    if ([...s.uses.keys()].some((option) => option.dependsOn || option.exclusiveOn)) {
      rules(s, problems);
    }
    defaults = missing(s, problems);
  }
  addDefaults(s.args as string[], command.args, given);
  if (s.action === undefined && (hasParse(command.args) || defaults.length > 0 || parses(s))) {
    return parsed(s, problems, given, defaults);
  }
  if (problems.length > 0) {
    throw new ParseError(problems);
  }
  return result(s, null);
}

/** The index of the word that entered the command at `depth` on the path, or -1 for the root. */
function entered(s: Line, depth: number): number {
  let commands = 0;
  for (const entry of s.tape) {
    if (entry.kind === "command" && ++commands === depth) {
      return entry.word;
    }
  }
  return -1;
}

/** The entry of the first use of each option used, in the order they were first used. */
export function firstUses(tape: readonly Entry[]): (OptionEntry & { option: Option })[] {
  const firsts: (OptionEntry & { option: Option })[] = [];
  for (const entry of tape) {
    if (
      entry.kind === "option" &&
      entry.option !== null &&
      !firsts.some((each) => each.option === entry.option)
    ) {
      firsts.push(entry as OptionEntry & { option: Option });
    }
  }
  return firsts;
}

/**
 * Add what the options used break of each other's rules, from the first use
 * of each, where its names mean what they mean there: an option each needs and
 * that's missing, then each pair used together that shouldn't be. Two options
 * that rule each other out are one problem, which the first of them reports.
 */
function rules(s: Line, problems: Problem[]): void {
  const firsts = firstUses(s.tape);
  for (const { option, word, depth } of firsts) {
    for (const name of option.dependsOn ?? []) {
      const needed = findOption(s.path.slice(0, depth + 1), name);
      if (needed === null || !s.uses.has(needed)) {
        problems.push(problem(s, word, requiresOption(option, name)));
      }
    }
  }
  const pairs: Option[][] = [];
  for (const { option, word, depth } of firsts) {
    for (const name of option.exclusiveOn ?? []) {
      const other = findOption(s.path.slice(0, depth + 1), name);
      const reported = pairs.some(([a, b]) => (a === option && b === other) || (a === other && b === option));
      if (other !== null && s.uses.has(other) && !reported) {
        pairs.push([option, other]);
        problems.push(problem(s, word, excludesOption(option, name)));
      }
    }
  }
}

/**
 * The one look at every option in scope, which isn't known until the line
 * ends. Adds a problem for each required option that wasn't used, and returns
 * the unused options whose defaults have a parser to go through. A missing
 * option is a problem with the command that defines it.
 */
function missing(s: Line, problems: Problem[]): Option[] {
  const defaults: Option[] = [];
  const check = (option: Option, depth: number) => {
    if (s.uses.has(option)) {
      return;
    }
    if (option.isRequired) {
      problems.push(problem(s, entered(s, depth), missingOption(asArray(option.name)[0])));
    }
    if (
      option.args !== undefined &&
      hasParse(option.args) &&
      unusedDefaults(option) &&
      !defaults.includes(option)
    ) {
      defaults.push(option);
    }
  };
  const last = s.path.length - 1;
  for (const option of s.path[last].options ?? []) {
    if (!option.isPersistent) {
      check(option, last);
    }
  }
  s.path.forEach((command, depth) => {
    for (const option of command.options ?? []) {
      if (option.isPersistent) {
        check(option, depth);
      }
    }
  });
  return defaults;
}

/** Whether an option used has an argument with a parser. */
function parses(s: Line): boolean {
  for (const option of s.uses.keys()) {
    if (option.args !== undefined && hasParse(option.args)) {
      return true;
    }
  }
  return false;
}

/** {@link finish}, for a line with an argument's parser to run. */
async function parsed(s: Line, problems: Problem[], given: number, unused: Option[]): Promise<ParseResult> {
  const jobs: Job[] = [];
  const add = (
    values: unknown[],
    args: Subcommand["args"],
    name: string | null,
    typed: number,
    word: (k: number) => number | undefined,
    start?: number,
  ) => {
    for (let k = 0; k < values.length; k++) {
      const arg = argAt(args, k);
      if (arg?.parse !== undefined) {
        jobs.push({
          arg: arg as Job["arg"],
          values,
          index: k,
          target: targetOf(name, args, arg, k),
          word: k < typed ? word(k) : undefined,
          start: k < typed ? start : undefined,
        });
      }
    }
  };
  const argWords = s.tape.filter((entry) => entry.kind === "argument").map((entry) => entry.word);
  add(s.args, current(s).args, null, given, (k) => argWords[k]);
  for (const [option, uses] of s.uses) {
    for (const { entry, values, typed } of option.args !== undefined && hasParse(option.args) ? uses : []) {
      // The values of a use are the words after its own, or the one value attached to it.
      const attached = entry.value !== undefined;
      add(
        values,
        option.args,
        entry.name,
        typed,
        (k) => (attached ? entry.word : entry.word + 1 + k),
        entry.start,
      );
    }
  }
  const defaults = new Map<Option, unknown[]>();
  for (const option of unused) {
    const values = unusedDefaults(option)!;
    defaults.set(option, values);
    add(values, option.args, optionNames(option), 0, () => undefined);
  }
  await parseValues({ path: [...s.path] }, problems, jobs);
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
  const usesOf = (name: string) => {
    const option = findOption(s.path, name);
    return option === null ? undefined : s.uses.get(option);
  };
  // Each option's values, put together the first time they're read, so every
  // name of the option reads the same array.
  const read = new Map<Option, unknown[]>();
  const all = (name: string): unknown[] => {
    const option = findOption(s.path, name);
    if (option === null) {
      return [];
    }
    let values = read.get(option);
    if (values === undefined) {
      const uses = s.uses.get(option);
      if (uses === undefined) {
        values = defaults?.get(option) ?? unusedDefaults(option) ?? [];
      } else {
        values = uses.length === 1 ? uses[0].values : uses.flatMap((use) => use.values);
      }
      read.set(option, values);
    }
    return values;
  };
  return {
    has: (name) => usesOf(name) !== undefined,
    // The spec's types, or the caller, say what each value is. See `OptionArgs`.
    get: ((name: string) => all(name)[0]) as OptionArgs<unknown>["get"],
    all: all as OptionArgs<unknown>["all"],
    count: (name) => usesOf(name)?.length ?? 0,
  };
}

/** Parse `input` for `spec`. Resolves to what the action gets, or rejects with a `ParseError` of everything wrong with the line. */
export async function parse(input: readonly string[], spec: Spec): Promise<ParseResult> {
  return finish(await read(spec, input));
}
