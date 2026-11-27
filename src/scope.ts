import type { Option, Spec, Subcommand } from "./types.js";
import {
  ambiguousCommand,
  emptyCommand,
  incorrectSeparator,
  missingSeparator,
  unknownCommand,
} from "./errors.js";
import type { DidYouMean } from "./errors.js";
import { hasParse, maxArgs, minArgs } from "./args.js";
import { asArray } from "./util.js";

/** The parser directives in effect for a command, with defaults filled in. */
export interface Directives {
  optionArgSeparators: readonly string[];
  flagsArePosixNoncompliant: boolean;
  optionsMustPrecedeArguments: boolean;
  subcommandsMatchUniquePrefix: boolean;
}

/** The directives that are switches, which a command turns on or off. */
const switches = [
  "flagsArePosixNoncompliant",
  "optionsMustPrecedeArguments",
  "subcommandsMatchUniquePrefix",
] as const;

/**
 * How the next word can match a subcommand: by any name the command's
 * directives allow, or only by an exact name.
 */
export interface SubcommandMatching {
  readonly exactOnly: boolean;
}

/** Match a subcommand by any name the directives allow. */
export const anyName: SubcommandMatching = { exactOnly: false };
/** Match a subcommand by its exact name only. */
export const exactName: SubcommandMatching = { exactOnly: true };

/** An option that can be used here, and how each name that still refers to it is written. */
export interface LiveOption {
  option: Option;
  forms: OptionForm[];
}

/** A subcommand the next word can name, and the names that still refer to it. */
export interface LiveSubcommand {
  command: Subcommand;
  names: readonly string[];
}

/** How one name of an option is written with its value, at one command. */
export interface OptionForm {
  name: string;
  /**
   * What joins the name to the option's first value in the same word, or null
   * if the value is the next word. It's the required separator for an option
   * that requires one, and "" for an option named "-" or "+", which reads its
   * value straight after the name, like `-5`. It's null for an option without
   * arguments.
   */
  join: string | null;
}

/** What each name means at one command. See {@link CommandScope.names}. */
interface Names {
  options: Map<string, Option>;
  refs: Map<string, Option>;
  commands: Map<string, Subcommand>;
}

/**
 * What a name means at one command on a path: the options, subcommands,
 * directives and argument limits in effect there. It keeps the path, and
 * moves along it one subcommand at a time, loading each that has a
 * `loadSpec`.
 *
 * Moving to a subcommand replaces the local options and adds its persistent
 * options to the inherited ones. A name refers to one option: a local option
 * wins over a persistent one, and a later option wins over an earlier one in
 * the same list. A subcommand wins over an option where the next word can
 * name a subcommand. The parser, help, completion and the spec checker all
 * ask this module what a name refers to, so they can't disagree.
 */
export class CommandScope<Root extends Spec | Subcommand = Spec | Subcommand> {
  /**
   * The commands from the root to the current one. A command that has a
   * `loadSpec` is on it as the command that loaded in its place.
   */
  readonly path: readonly [Root, ...Subcommand[]];
  /** {@link path}, which only this class adds to. */
  private readonly commands: [Root, ...Subcommand[]];
  /** The current command, the last one on {@link path}. */
  command: Root | Subcommand;
  /** Non-persistent options of the current command, in definition order. */
  readonly local: Option[] = [];
  /** Persistent options from every command on the path, in definition order. */
  readonly persistent: Option[] = [];
  /** The index on {@link path} of the command that defines each of {@link persistent}. */
  private readonly persistentAt: number[] = [];
  /**
   * Persistent subcommands of the commands above the current one, nearest
   * command first, so a nearer one wins a name.
   */
  readonly inheritedSubcommands: Subcommand[] = [];
  /** The directives in effect. A subcommand inherits each until it sets its own. */
  readonly directives: Directives = {
    optionArgSeparators: ["="],
    flagsArePosixNoncompliant: false,
    optionsMustPrecedeArguments: false,
    subcommandsMatchUniquePrefix: false,
  };
  /** What each name means at the current command, or null until it's asked for. See {@link names}. */
  private table: Names | null = null;
  /** Whether the current command has subcommands of its own or inherits any. */
  hasSubcommands = false;
  /** Whether an option in effect here is required. */
  hasRequiredOption = false;
  /** Whether an option in effect here has a parser. */
  hasParse = false;
  // The same for the persistent options, which stay in effect below the
  // command that defines them, while each command's local options don't.
  private persistentRequired = false;
  private persistentParse = false;
  /** The fewest positional arguments the current command takes. */
  argsMin = 0;
  /** The most positional arguments the current command takes. */
  argsMax = 0;
  /**
   * How many arguments the current command takes before the parser reports
   * one too many. It's `argsMax`, or 0 if the command requires a subcommand.
   */
  argsLimit = 0;

  /** The scope at `root`. */
  constructor(root: Root) {
    this.path = this.commands = [root];
    this.command = root;
    this.select(root);
  }

  /**
   * The scope at the last command on `path`. A command on the path that isn't
   * loaded is loaded first. Throws if its `loadSpec` gives a promise, since
   * the scope can't say what's in effect until it settles.
   */
  static at<Root extends Spec | Subcommand>(path: readonly [Root, ...Subcommand[]]): CommandScope<Root> {
    const scope = new CommandScope(path[0]);
    for (let i = 1; i < path.length; i++) {
      scope.enterNow(path[i]);
    }
    return scope;
  }

  /**
   * {@link enter} for a caller that can't wait: throws if the `loadSpec` of
   * `command` gives a promise.
   */
  enterNow(command: Subcommand): void {
    const loading = this.enter(command);
    if (loading) {
      throw notLoaded(loading, command);
    }
  }

  /**
   * Move to `command`, a subcommand of the current one. A command with a
   * `loadSpec` is loaded first, and the scope moves to the command that
   * stands in its place. If the `loadSpec` gives a
   * promise, so does this, and the scope stays at the current command until
   * it settles.
   */
  enter(command: Subcommand): Promise<void> | null {
    if (command.loadSpec !== undefined) {
      const loaded = loadCommand(command);
      if (loaded instanceof Promise) {
        return loaded.then((whole) => this.move(whole));
      }
      command = loaded;
    }
    this.move(command);
    return null;
  }

  /** Make `command`, a subcommand of the current one, the current command. */
  private move(command: Subcommand): void {
    const parentSubcommands = this.command.subcommands;
    if (parentSubcommands) {
      // Nearest first, so these go in front of the ones inherited from above.
      let at = 0;
      for (let i = 0; i < parentSubcommands.length; i++) {
        if (parentSubcommands[i].isPersistent) {
          this.inheritedSubcommands.splice(at++, 0, parentSubcommands[i]);
        }
      }
    }
    this.commands.push(command);
    this.command = command;
    this.select(command);
  }

  /** Take the argument limits, options and directives of `command`, the new current command. */
  private select(command: Spec | Subcommand): void {
    this.table = null;
    this.hasSubcommands = command.subcommands !== undefined || this.inheritedSubcommands.length > 0;
    this.argsMin = minArgs(command.args);
    this.argsMax = maxArgs(command.args);
    this.argsLimit = command.requiresSubcommand === true ? 0 : this.argsMax;
    this.local.length = 0;
    let localRequired = false;
    let localParse = false;
    const options = command.options;
    if (options) {
      for (let i = 0; i < options.length; i++) {
        const option = options[i];
        const required = Boolean(option.isRequired);
        const parses = hasParse(option.args);
        if (option.isPersistent) {
          this.persistent.push(option);
          this.persistentAt.push(this.commands.length - 1);
          this.persistentRequired ||= required;
          this.persistentParse ||= parses;
        } else {
          this.local.push(option);
          localRequired ||= required;
          localParse ||= parses;
        }
      }
    }
    this.hasRequiredOption = this.persistentRequired || localRequired;
    this.hasParse = this.persistentParse || localParse;
    const configured = command.parserDirectives;
    if (configured) {
      const directives = this.directives;
      if (configured.optionArgSeparators) {
        directives.optionArgSeparators = asArray(configured.optionArgSeparators);
      }
      for (const key of switches) {
        const value = configured[key];
        if (typeof value === "boolean") {
          directives[key] = value;
        }
      }
    }
  }

  /**
   * What each name means here, worked out the first time it's asked for at
   * this command. A name refers to one option: a local option wins over a
   * persistent one, and a later option wins over an earlier one in the same
   * list. A name enters one subcommand: the command's own first, then the
   * inherited ones, nearest first. A nearer one takes a name one name at a
   * time, so with an own `x` and an inherited `x`/`y`, the inherited one is
   * still `y`.
   */
  private get names(): Names {
    return (this.table ??= this.tabulate());
  }

  private tabulate(): Names {
    const options = new Map<string, Option>();
    const refs = new Map<string, Option>();
    for (const option of this.persistent.concat(this.local)) {
      const names = asArray(option.name);
      for (let i = 0; i < names.length; i++) {
        options.set(names[i], option);
      }
      if (option.ref !== undefined) {
        refs.set(option.ref, option);
      }
    }
    const commands = new Map<string, Subcommand>();
    for (const command of this.reachable()) {
      const names = asArray(command.name);
      for (let i = 0; i < names.length; i++) {
        if (!commands.has(names[i])) {
          commands.set(names[i], command);
        }
      }
    }
    return { options, refs, commands };
  }

  /** The current command's own subcommands, then the inherited ones, nearest first. */
  private reachable(): Subcommand[] {
    const own: readonly Subcommand[] = this.command.subcommands ?? [];
    return own.concat(this.inheritedSubcommands);
  }

  /** The option `name` refers to, if any. */
  resolve(name: string): Option | null {
    return this.names.options.get(name) ?? null;
  }

  /**
   * The option in scope whose ref is `ref`, if any. An option with a ref
   * shares a name with another option, so {@link resolve} may not find it by
   * name.
   */
  withRef(ref: string): Option | null {
    return this.names.refs.get(ref) ?? null;
  }

  /**
   * The subcommand `word` names here, matched the way `matching` allows, or
   * null. An exact name always wins. With `subcommandsMatchUniquePrefix`, a
   * word that's a prefix of exactly one of the command's own names matches
   * that command, unless `matching` is exact. A hidden or inherited command
   * only matches its exact name, so it can't make a visible command's prefix
   * ambiguous or take a prefix meant as an argument, and an empty word is no
   * command's prefix.
   */
  subcommand(word: string, matching: SubcommandMatching): Subcommand | null {
    const exact = this.names.commands.get(word);
    if (exact !== undefined || !this.directives.subcommandsMatchUniquePrefix || matching.exactOnly) {
      return exact ?? null;
    }
    const matches = prefixMatches(this.command.subcommands ?? [], word);
    return matches.length === 1 ? matches[0] : null;
  }

  /**
   * The subcommands the next word can name, each with the names that still
   * refer to it: the current command's own, with every name, then the
   * inherited ones, nearest first, with the names nothing nearer takes.
   * Hidden ones are included. An own name another own command takes first is
   * a mistake in the spec, which the spec checks report.
   */
  subcommands(): LiveSubcommand[] {
    const own: readonly Subcommand[] = this.command.subcommands ?? [];
    const live = own.map((command) => ({ command, names: asArray(command.name) }));
    const commands = this.names.commands;
    for (const command of this.inheritedSubcommands) {
      const names = asArray(command.name).filter((name) => commands.get(name) === command);
      if (names.length > 0 && !own.includes(command)) {
        live.push({ command, names });
      }
    }
    return live;
  }

  /**
   * Why `word` names no subcommand here, as an error message and suggestions.
   * It's for a word {@link token} read as no subcommand, matched the same
   * way.
   */
  unmatched(word: string, exactOnly: boolean): { message: string; didYouMean?: DidYouMean } {
    const allowPrefix = this.directives.subcommandsMatchUniquePrefix && !exactOnly;
    const prefixOf = allowPrefix ? prefixMatches(this.command.subcommands ?? [], word) : [];
    return unmatchedReason(word, prefixOf, this.subcommands());
  }

  /**
   * The index on {@link path} of the command that defines `option`, an option
   * in effect here: the nearest one that lists it.
   */
  definedAt(option: Option): number {
    const i = this.persistent.lastIndexOf(option);
    return i === -1 ? this.path.length - 1 : this.persistentAt[i];
  }

  /**
   * The options that can be used here, in definition order, each with the
   * forms of its live names: the names that still refer to it. Options with
   * every name shadowed are left out. Where the next word can name a
   * subcommand, as `matching` says, a name that one matches is that
   * subcommand's.
   */
  live(matching: SubcommandMatching | null = null): { local: LiveOption[]; persistent: LiveOption[] } {
    return {
      local: this.pick(this.local, matching, true),
      persistent: this.pick(this.persistent, matching, true),
    };
  }

  /**
   * The options a user can see at the start of the current command: the
   * {@link live} ones that aren't hidden, without the names a subcommand takes.
   */
  visible(): { local: LiveOption[]; persistent: LiveOption[] } {
    const matching = this.hasSubcommands ? anyName : null;
    return {
      local: this.pick(this.local, matching, false),
      persistent: this.pick(this.persistent, matching, false),
    };
  }

  /** The live names of each option a user could have meant, for "did you mean" suggestions. */
  suggestionNames(): string[][] {
    const names: string[][] = [];
    for (const { forms } of this.pick(this.local.concat(this.persistent), null, false)) {
      names.push(forms.map((form) => form.name));
    }
    return names;
  }

  /**
   * Each of `options` with the forms of its live names, leaving out hidden
   * ones unless `hidden`. A hidden option still shadows the names it takes.
   * It uses loops instead of callbacks because each callback is one more
   * function for V8 to compile.
   */
  private pick(
    options: readonly Option[],
    matching: SubcommandMatching | null,
    hidden: boolean,
  ): LiveOption[] {
    const owner = this.names.options;
    const picked: LiveOption[] = [];
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (option.hidden && !hidden) {
        continue;
      }
      const names = asArray(option.name);
      const forms: OptionForm[] = [];
      for (let j = 0; j < names.length; j++) {
        const name = names[j];
        if (owner.get(name) === option && !(matching && this.subcommand(name, matching))) {
          forms.push({ name, join: this.join(option, name) });
        }
      }
      if (forms.length > 0) {
        picked.push({ option, forms });
      }
    }
    return picked;
  }

  /*
   * How an option is written with its value, and how the parser splits a
   * word into an option name and a value. Both use the option arg separators
   * in effect, so what help shows and completion offers is what the parser
   * reads, as long as every separator an option requires is one of them. The
   * spec checker reports one that isn't.
   */

  /**
   * What joins `option`, written as `name`, to its first value here. See
   * {@link OptionForm.join}. Help shows the forms, completion offers them,
   * and the spec checker reads each one back through the parser.
   * {@link formStart} and {@link writeForm} turn a form into words.
   */
  private join(option: Option, name: string): string | null {
    if (maxArgs(option.args) === 0) {
      return null;
    }
    if (option.requiresSeparator) {
      return this.requiredSeparator(option);
    }
    return !this.directives.flagsArePosixNoncompliant && (name === "-" || name === "+") ? "" : null;
  }

  /**
   * The separator that must come between `option` and its value, or null if
   * it can take a value as a separate word.
   */
  requiredSeparator(option: Option): string | null {
    const required = option.requiresSeparator;
    return required === true ? this.firstSeparator : (required ?? null);
  }

  /** The separator an option that requires any of them is written with: the first one in effect. */
  private get firstSeparator(): string {
    return this.directives.optionArgSeparators[0] ?? "=";
  }

  /**
   * Why `option`, used as `name`, can't take a value given after `separator`,
   * or null if it can. A separate word has the separator "".
   */
  separatorProblem(option: Option, name: string, separator: string): string | null {
    const required = option.requiresSeparator;
    if (required === true) {
      return separator === "" ? missingSeparator(this.firstSeparator, name) : null;
    }
    if (required !== undefined && separator !== required) {
      return incorrectSeparator(required, separator);
    }
    return null;
  }
}

/**
 * Call the `loadSpec` of `stub` and give the command the parser carries on
 * with in its place, as a native promise only if `loadSpec` gave one. It's a function
 * of its own so that a cold parse of a spec without `loadSpec` doesn't compile
 * it.
 */
function loadCommand(stub: Subcommand): Subcommand | Promise<Subcommand> {
  const loaded = stub.loadSpec!();
  return typeof (loaded as Promise<Subcommand>).then === "function"
    ? Promise.resolve(loaded).then((whole) => inPlaceOf(stub, whole))
    : inPlaceOf(stub, loaded as Subcommand);
}

/**
 * What a command with a `loadSpec` sets: what its parent reads before the
 * command loads. A parent's help and completion have shown these, so they're
 * the ones used.
 */
export const stubKeys = ["name", "description", "hidden", "isPersistent"] as const;

/**
 * The command that stands in place of `stub` once its `loadSpec` has given
 * `loaded`: everything `loaded` has, under each of the {@link stubKeys} that
 * `stub` sets. Neither object is changed.
 */
function inPlaceOf(stub: Subcommand, loaded: Subcommand): Subcommand {
  const whole: Subcommand = { ...loaded, loadSpec: undefined };
  for (const key of stubKeys) {
    if (stub[key] !== undefined) {
      Object.assign(whole, { [key]: stub[key] });
    }
  }
  return whole;
}

/**
 * The error for reading `command` while it's still `loading`. It's a
 * function of its own so that a run that never does doesn't compile it.
 */
function notLoaded(loading: Promise<void>, command: Subcommand): Error {
  // Nobody waits for the load, so it mustn't become an unhandled rejection.
  loading.catch(() => {});
  const name = asArray(command.name)[0];
  return new Error(
    `The command '${name}' isn't loaded, and its loadSpec returned a promise to wait for first`,
  );
}

/**
 * `command` with every command below it loaded, so the spec checks see the
 * whole CLI. It's a copy wherever a command below has a `loadSpec`, and the
 * spec it was given stays as it was. `each` is given the path to each command
 * with a `loadSpec` and the command that gave.
 */
export async function loadAll<C extends Spec | Subcommand>(
  command: C,
  each?: (path: Subcommand[], loaded: Subcommand) => void,
  path: Subcommand[] = [command],
): Promise<C> {
  const subcommands = command.subcommands;
  if (!subcommands) {
    return command;
  }
  let changed = false;
  const all: Subcommand[] = [];
  for (const subcommand of subcommands) {
    let whole = subcommand;
    if (subcommand.loadSpec !== undefined) {
      const loaded = await subcommand.loadSpec();
      each?.([...path, subcommand], loaded);
      whole = inPlaceOf(subcommand, loaded);
    }
    const below = await loadAll(whole, each, [...path, whole]);
    changed ||= below !== subcommand;
    all.push(below);
  }
  return changed ? { ...command, subcommands: all as unknown as C["subcommands"] } : command;
}

/**
 * What a user types of `form` up to its first value: the name, and the join
 * too if the value goes in the same word.
 */
export function formStart(form: OptionForm): string {
  return form.join === null ? form.name : form.name + form.join;
}

/**
 * The words that write `form` with `values`. The first value goes in the
 * name's word if the form joins it, and the rest are words of their own.
 */
export function writeForm(form: OptionForm, values: readonly string[]): string[] {
  if (form.join === null || values.length === 0) {
    return [form.name, ...values];
  }
  return [formStart(form) + values[0], ...values.slice(1)];
}

const optionKeys = new WeakMap<Option, string>();

/**
 * A key for the set of `option`'s names. Options with the same names, in any
 * order, get the same key and are one option: the parser continues a
 * repeatable option's uses across them, counts one as used when the other was,
 * and stores their values under the same names, which is how they're read.
 * Options that share only some names are different options, and each shared
 * name refers to whichever one `resolve` picks.
 */
export function optionKey(option: Option): string {
  let key = optionKeys.get(option);
  if (key === undefined) {
    key = typeof option.name === "string" ? option.name : [...option.name].sort().join("\0");
    optionKeys.set(option, key);
  }
  return key;
}

/**
 * Why `word` names none of `subcommands`. `prefixOf` are the commands it's a
 * prefix of a name of, where prefixes match. There is never exactly one of
 * them, since the word would name that one.
 */
function unmatchedReason(
  word: string,
  prefixOf: readonly Subcommand[],
  subcommands: readonly LiveSubcommand[],
): { message: string; didYouMean?: DidYouMean } {
  if (word === "") {
    return { message: emptyCommand };
  }
  if (prefixOf.length > 0) {
    const possible: string[] = [];
    for (const command of prefixOf) {
      for (const name of asArray(command.name)) {
        if (name.startsWith(word)) {
          possible.push(name);
        }
      }
    }
    return { message: ambiguousCommand(word, possible) };
  }
  const choices: (readonly string[])[] = [];
  for (const { command, names } of subcommands) {
    if (!command.hidden) {
      choices.push(names);
    }
  }
  return { message: unknownCommand(word), didYouMean: { input: word, choices } };
}

/** The visible commands that `word` is a prefix of a name of, each listed once. */
function prefixMatches(subcommands: readonly Subcommand[], word: string): Subcommand[] {
  if (word === "") {
    return [];
  }
  return subcommands.filter(
    (candidate) => !candidate.hidden && asArray(candidate.name).some((name) => name.startsWith(word)),
  );
}
