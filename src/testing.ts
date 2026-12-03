/**
 * Spec validation for use in a test suite.
 *
 * Checks can become stricter in minor or patch releases to catch incorrect
 * or undefined behavior.
 *
 * @module testing
 */

import type { Arg, Option, SingleOrArray, Spec, Subcommand } from "./types.js";
import { argName, maxArgs, minArgs } from "./args.js";
import { assert, makeArray } from "./util.js";
import { classify, directivesAt, findOption, inPlaceOf, optionsAt, read, stubKeys } from "./parse.js";
import type { Directives, Entry } from "./parse.js";
import { formsOf, writeForm } from "./forms.js";
import type { OptionForm } from "./forms.js";
import { optionToString, shownDescription, shownVersion } from "./help.js";
import { version } from "./version.js";
import { describeParser } from "./description.js";
import { describeRange } from "./schemas.js";
import { apply, Rejected } from "./values.js";

const repr = JSON.stringify;

/** An option, the path to the command that defines it, and its index there. */
interface Definition {
  option: Option;
  definedIn: Subcommand[];
  index: number;
}

/** One command, at the end of the path from the root to it. */
class CommandVisit {
  private value: string | null = null;
  private scope: { local: Option[]; persistent: Option[] } | null = null;
  private inEffect: Directives | null = null;

  constructor(
    /** The commands from the root to this one. */
    readonly path: [Subcommand, ...Subcommand[]],
    /** The words that enter the path: the first name of each command after the root. */
    readonly words: string[],
  ) {}

  /** The last command on the path. */
  get command(): Subcommand {
    return this.path[this.path.length - 1];
  }

  /** The options that can be used here, as the parser groups them. */
  get options(): { local: Option[]; persistent: Option[] } {
    return (this.scope ??= optionsAt(this.path));
  }

  /** The directives in effect here. */
  get directives(): Directives {
    return (this.inEffect ??= directivesAt(this.path));
  }

  /** A value to write options with here, worked out on first use. See {@link placeholderValue}. */
  get placeholder(): string {
    return (this.value ??= placeholderValue(this));
  }

  /** Where `option`, which can be used here, is defined: the nearest command that lists it. */
  definition(option: Option): Definition {
    for (let depth = this.path.length - 1; depth >= 0; depth--) {
      const index = makeArray(this.path[depth].options).indexOf(option);
      if (index !== -1) {
        const definedIn = depth === this.path.length - 1 ? this.path : this.path.slice(0, depth + 1);
        return { option, definedIn, index };
      }
    }
    throw new Error("The option isn't on the path");
  }

  /** This command's options, in definition order. */
  get own(): Definition[] {
    return makeArray(this.command.options).map((option, index) => ({ option, definedIn: this.path, index }));
  }
}

/** Every command in one spec, each at the path to it, walked once for all the checks of a run. */
class SpecWalk {
  /** A visit for each command, parents before the commands below them. */
  readonly commands: readonly CommandVisit[];
  private uses: readonly OptionUse[] | null = null;
  private lists: readonly ArgsAt[] | null = null;

  constructor(
    /** The root command. Every path starts there. */
    readonly spec: Subcommand,
    /** What was wrong with the commands that loaded before the walk. See {@link loadProblems}. */
    readonly loadProblems: readonly string[] = [],
  ) {
    const visits: CommandVisit[] = [];
    const walk = (visit: CommandVisit) => {
      visits.push(visit);
      for (const command of makeArray(visit.command.subcommands)) {
        // A spec that lists a command inside itself would never end.
        if (!visit.path.includes(command)) {
          walk(
            new CommandVisit([...visit.path, command], [...visit.words, makeArray(command.name)[0] ?? ""]),
          );
        }
      }
    };
    walk(new CommandVisit([spec], []));
    this.commands = visits;
  }

  /**
   * Each `args` property in the spec, as a list: every command's, then every
   * option's, each at the command that defines it. Built on first use, since
   * the walk doesn't change.
   */
  get argLists(): readonly ArgsAt[] {
    if (this.lists) {
      return this.lists;
    }
    const lists: ArgsAt[] = [];
    for (const { command, path } of this.commands) {
      const where = `In ${namedArrayToString(...path)}, argument`;
      lists.push({ args: makeArray(command.args), option: null, path, where });
    }
    for (const { option, isDefinedHere, path, where } of this.optionUses) {
      if (isDefinedHere) {
        lists.push({ args: makeArray(option.args), option, path, where: `${where}, argument` });
      }
    }
    return (this.lists = lists);
  }

  /**
   * Each option at each command it can be used in, local ones first. A check
   * of how the option is written skips the uses that aren't `isDefinedHere`.
   * A check that depends on where it's used sees the option the way the
   * parser does at each command. Built on first use, like {@link argLists}.
   */
  get optionUses(): readonly OptionUse[] {
    if (this.uses) {
      return this.uses;
    }
    const uses: OptionUse[] = [];
    for (const visit of this.commands) {
      const { path, options, directives } = visit;
      // A command can list an option that a command above it lists too. It's
      // one option there, so it's one use.
      for (const option of new Set([...options.local, ...options.persistent])) {
        const { definedIn, index } = visit.definition(option);
        uses.push({
          option,
          visit,
          path,
          forms: formsOf(option, directives, (name) => findOption(path, name) === option),
          isDefinedHere: definedIn === path,
          where: describeOption(definedIn, index, path),
        });
      }
    }
    return (this.uses = uses);
  }
}

/**
 * `command` with every command below it loaded, so the spec checks see the
 * whole CLI. It's a copy wherever a command below has a `loadSpec`, and the
 * spec it was given stays as it was. `each` is given the path to each command
 * with a `loadSpec` and the command that gave.
 */
async function loadAll<C extends Subcommand>(
  command: C,
  each: (path: Subcommand[], loaded: Subcommand) => void,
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
      each([...path, subcommand], loaded);
      whole = inPlaceOf(subcommand, loaded);
    }
    const below = await loadAll(whole, each, [...path, whole]);
    changed ||= below !== subcommand;
    all.push(below);
  }
  return changed ? { ...command, subcommands: all as unknown as C["subcommands"] } : command;
}

/** The names of `option`, in any order, as one key. Options with the same key are copies of each other. */
function namesKey(option: Option): string {
  return makeArray(option.name).sort().join("\0");
}

/** `command` and every command below it in the spec, parents first. */
function commandsFrom(command: Subcommand): Subcommand[] {
  return [command, ...makeArray(command.subcommands).flatMap(commandsFrom)];
}

function joinNames(names: SingleOrArray<string>) {
  return makeArray(names)
    .sort((a, b) => a.length - b.length)
    .join("|");
}

/** Compares spec values by shape. Any two functions count as the same shape. */
function isSameStructure(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === "function" && typeof b === "function") {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => isSameStructure(left[key], right[key]));
}

function namedArrayToString(...parts: { name: SingleOrArray<string> }[]) {
  const names = parts.map((named) => joinNames(named.name));
  return `\`${names.join(" ")}\``;
}

/** Name the last command on `path` in a message, with its index among its siblings. */
function describeCommand(path: readonly Subcommand[]): string {
  const command = path[path.length - 1];
  const parent = path[path.length - 2];
  if (!parent) {
    return `Command ${namedArrayToString(command)}`;
  }
  return `Subcommand ${namedArrayToString(...path)} (index ${makeArray(parent.subcommands).indexOf(command)})`;
}

/**
 * Name the option at `index` on the last command on `definedIn` in a message,
 * and the command it's used in when that isn't the one that defines it.
 */
function describeOption(definedIn: readonly Subcommand[], index: number, usedIn = definedIn): string {
  const option = makeArray(definedIn[definedIn.length - 1].options)[index];
  const name = `${namedArrayToString(...definedIn, option)} (index ${index})`;
  return usedIn === definedIn ? `Option ${name}` : `In ${namedArrayToString(...usedIn)}, option ${name}`;
}

/** One `args` property in the spec, as a list, at the command that defines it. */
interface ArgsAt {
  args: Arg[];
  /** The option it's of, or null for a command's. */
  option: Option | null;
  /** The commands from the root to the one that defines it. */
  path: Subcommand[];
  /** Names the list at the start of a message. The argument's name goes after it. */
  where: string;
}

/** One option, at one command it can be used in. */
interface OptionUse {
  option: Option;
  /** The command it's used in. */
  visit: CommandVisit;
  /** The commands from the root to the one the option is used in. */
  path: Subcommand[];
  /** How each of its names that still refers to it there is written. */
  forms: readonly OptionForm[];
  /** Whether this use is the option's definition: the command it's used in defines it. */
  isDefinedHere: boolean;
  /** Names the option at the start of a message. See {@link describeOption}. */
  where: string;
}

/**
 * What the parser read a word as, from its entries, for a message. `path` is
 * the command the word came after.
 */
function describeEntries(entries: readonly Entry[], path: readonly Subcommand[]): string {
  const [first] = entries;
  switch (first.kind) {
    case "separator":
      return "the end of options, '--'";
    case "command":
      return `the subcommand ${namedArrayToString(...path, first.command)}`;
    case "option": {
      const uses = entries.filter((entry) => entry.kind === "option");
      if (!uses.some(({ option }) => option)) {
        return "an option that doesn't exist";
      }
      const names = uses.map(({ option, name }) =>
        option ? namedArrayToString(option) : `'${name}', which doesn't exist`,
      );
      return names.length === 1 ? `the option ${names[0]}` : `the options ${names.join(", ")}`;
    }
    case "value":
      return `a value of the option ${namedArrayToString(first.option)}`;
    case "argument":
      return "an argument";
  }
}

/** Whether the parser read a word as `option` alone. */
function readsAs(entries: readonly Entry[], option: Option): boolean {
  return entries.length === 1 && entries[0].kind === "option" && entries[0].option === option;
}

/**
 * A value for writing options with at the command `visit` is for. No name
 * there starts with it, or with it after '-', so the parser can only read it
 * as a value.
 */
function placeholderValue(visit: CommandVisit): string {
  const { local, persistent } = visit.options;
  const names = [
    ...[...local, ...persistent].flatMap((option) => makeArray(option.name)),
    ...makeArray(visit.command.subcommands).flatMap((subcommand) => makeArray(subcommand.name)),
  ];
  for (const value of "0123456789abcdefghijklmnopqrstuvwxyz") {
    const starts = [value, `-${value}`];
    if (!names.some((name) => starts.some((start) => name.startsWith(start)))) {
      return value;
    }
  }
  return "0";
}

/**
 * `value` once for every value `option` takes, or for one more than its
 * minimum if it takes any number.
 */
function everyValue(option: Option, value: string): string[] {
  const max = maxArgs(option.args);
  const count = Number.isFinite(max) ? max : minArgs(option.args) + 1;
  return Array.from({ length: count }, () => value);
}

/**
 * Asserts that the parser reads each name of every option the way the name is
 * written. The names-read-back check runs this after it checks subcommands.
 */
async function assertOptionFormsReadBack(walk: SpecWalk): Promise<void> {
  const root = walk.spec as Spec;
  for (const { option, where, forms, path, visit } of walk.optionUses) {
    const before = visit.words;
    const values = everyValue(option, visit.placeholder);
    for (const form of forms) {
      const words = writeForm(form, values);
      // A name joined to its value by a separator is a word by itself too.
      const name = form.join ? classify(await read(root, before, true), form.name) : null;
      const line = await read(root, [...before, ...words], true);
      const word = (index: number) => line.tape.filter((entry) => entry.word === before.length + index);
      const first = word(0);
      // Without a join, the first word is the name.
      const entries = name ?? first;
      assert(
        readsAs(entries, option),
        `${where} has the name '${form.name}', but the parser reads it as ${describeEntries(entries, path)}`,
      );
      const written = `${where} is written '${optionToString(option, [form])}'`;
      if (form.join) {
        const separators = visit.directives.optionArgSeparators;
        assert(
          separators.includes(form.join),
          `${written}, but '${form.join}' isn't one of the option arg separators there (${separators.map((separator) => `'${separator}'`).join(", ") || "none"}). Add it to \`parserDirectives.optionArgSeparators\`.`,
        );
      }
      if (form.join !== null) {
        const joined = first[0].kind === "option" && first[0].value !== undefined;
        assert(
          readsAs(first, option) && joined,
          `${written}, but the parser reads '${words[0]}' as ${describeEntries(first, path)}${joined ? "" : " without a value"}`,
        );
      }
      for (let index = 1; index < words.length; index++) {
        const entries = word(index);
        assert(
          entries[0].kind === "value" && entries[0].option === option,
          `${written}, but in '${words.join(" ")}' the parser reads '${words[index]}' as ${describeEntries(entries, path)}`,
        );
      }
    }
  }
}

/**
 * What's wrong with the command at the end of `path`, which has a `loadSpec`,
 * and with `loaded`, the command that gave. The parser carries on with
 * `loaded` under what the parent read before then.
 */
function loadProblems(path: Subcommand[], loaded: Subcommand): string[] {
  const command = path[path.length - 1];
  const where = describeCommand(path);
  const problems: string[] = [];
  for (const [key, value] of Object.entries(command)) {
    if (value !== undefined && key !== "loadSpec" && !(stubKeys as readonly string[]).includes(key)) {
      problems.push(
        `${where} has a \`loadSpec\` and sets \`${key}\`. Beside a \`loadSpec\`, a command only sets ${stubKeys.map((name) => `\`${name}\``).join(", ")}. Move \`${key}\` to the command it loads.`,
      );
    }
  }
  if (!isSameStructure(makeArray(loaded.name), makeArray(command.name))) {
    problems.push(
      `${where} loads a command named ${repr(loaded.name)}. Give the loaded command the same \`name\`, ${repr(command.name)}.`,
    );
  }
  for (const key of stubKeys) {
    // The name is compared above, by structure.
    if (key !== "name" && loaded[key] !== undefined && loaded[key] !== command[key]) {
      problems.push(
        `${where} loads a command whose \`${key}\` is ${repr(loaded[key])}, but its own is ${repr(command[key]) ?? "not set"}, and its own is the one used. Make them the same, or leave \`${key}\` out of the loaded command.`,
      );
    }
  }
  if (loaded.loadSpec !== undefined) {
    problems.push(`${where} loads a command that has a \`loadSpec\` of its own, which is never called.`);
  }
  return problems;
}

export type TestNamingStyle = "sentence" | "function";

/** Configuration for `testSpec`. All validation relaxations default to `false`. */
export interface TestOptions {
  /**
   * Permit commands and options without descriptions. Default: `false`.
   */
  allowNoDescription?: boolean;

  /**
   * Permit description lines longer than 68 characters. Default: `false`.
   * This includes positional argument descriptions.
   */
  allowLongDescriptionLines?: boolean;

  /**
   * Permit positional arguments on commands with prefix matching enabled.
   * A word can then be an argument or a subcommand prefix. Default: `false`.
   */
  allowMatchingSubcommandPrefixAndArgs?: boolean;

  /**
   * Permit a root without a `--help` option, such as `help`. Default: `false`.
   */
  allowNoHelpOption?: boolean;

  /**
   * Permit a root without a `completion` subcommand, such as `completion`.
   * Default: `false`.
   */
  allowNoCompletionCommand?: boolean;

  /**
   * Change the naming style of the tests.
   *
   * - `sentence`: Describe each check in a sentence. This is the default.
   * - `function`: Use the assertion function name.
   */
  namingStyle?: TestNamingStyle;
}

/** Optional test-runner context for reporting checks as named steps. */
export interface TestContextLike {
  step(name: string, fn: () => unknown | Promise<unknown>): unknown | Promise<unknown>;
}

async function runStep(
  context: TestContextLike | undefined,
  name: string,
  fn: () => unknown | Promise<unknown>,
): Promise<void> {
  if (context) {
    await context.step(name, fn);
    return;
  }
  await fn();
}

/** One spec check. `test` runs the checks in table order. */
interface SpecCheck {
  /** The step name with `namingStyle: "sentence"`. */
  sentence: string;
  /**
   * The step name with `namingStyle: "function"`. Users see it in their test
   * output, so it stays the same between releases.
   */
  name: string;
  /** The option that turns the check off when it's true. */
  skippedBy?: Exclude<keyof TestOptions, "namingStyle">;
  /**
   * Throws an error that says what's wrong when the spec fails the check, or
   * gives a promise that rejects with it.
   */
  check(walk: SpecWalk): void | Promise<void>;
}

const specChecks: readonly SpecCheck[] = [
  {
    /*
     * A parent's help and completion show a command's name and description
     * before it loads, and the parser matches its name. So those stay as the
     * command with the `loadSpec` has them, and the loaded command can only
     * say the same. Anything else beside a `loadSpec` would be replaced or
     * left behind when the command loads.
     */
    sentence: "A command with a loadSpec sets only what its parent reads, and loads a command that agrees",
    name: "assertLoadedCommandsMatch",
    check(walk) {
      assert(walk.loadProblems.length === 0, walk.loadProblems[0]);
    },
  },
  {
    sentence: "Required arguments don't follow optional arguments",
    name: "assertRequiredArgumentsDoNotFollowOptionalArguments",
    check(walk) {
      for (const { args, where } of walk.argLists) {
        let remainingMustBeOptional = false;
        let firstOptionalArgIndex: number | null = null;
        for (const [index, arg] of args.entries()) {
          if (remainingMustBeOptional) {
            assert(
              arg.isOptional,
              `${where} ${argName(arg, String(index))} is required, but it must be optional since the argument at index ${firstOptionalArgIndex} is optional`,
            );
          } else if (arg.isOptional) {
            remainingMustBeOptional = true;
            firstOptionalArgIndex ??= index;
          }
        }
      }
    },
  },
  {
    /*
     * A positional argument with a default must be optional. A required option
     * argument's default is only used when the option is left out, so every
     * argument before it needs a default too, and the option can't be required.
     */
    sentence: "The parser can use every default",
    name: "assertDefaultsCanBeUsed",
    check(walk) {
      for (const { args, option, where } of walk.argLists) {
        let firstWithout: number | null = null;
        for (const [index, arg] of args.entries()) {
          if (arg.default === undefined) {
            firstWithout ??= index;
            continue;
          }
          if (arg.isOptional) {
            continue;
          }
          const name = `${where} ${argName(arg, String(index))} has a default, but`;
          assert(option, `${name} it's required, so the default is never used`);
          assert(!option.isRequired, `${name} the option is required, so the default is never used`);
          assert(
            firstWithout === null,
            `${name} the argument at index ${firstWithout} has none, so the default is never used`,
          );
        }
      }
    },
  },
  {
    /*
     * A default goes through its argument's parser when the command-line parser uses it,
     * so one that its parser rejects would fail every command line that
     * leaves the argument out.
     */
    sentence: "Every default passes its argument's parser",
    name: "assertDefaultsPassTheirParse",
    async check(walk) {
      const defaults: { arg: Arg; where: string }[] = [];
      for (const { args, where } of walk.argLists) {
        for (const [index, arg] of args.entries()) {
          defaults.push({ arg, where: `${where} ${argName(arg, String(index))}` });
        }
      }
      for (const { arg, where } of defaults) {
        if (arg.default === undefined || arg.parse === undefined) {
          continue;
        }
        const result = await apply(arg.parse, arg.default);
        assert(
          !(result instanceof Rejected),
          `${where} has the default ${JSON.stringify(arg.default)}, which its parser rejects${
            result instanceof Rejected && result.reason !== "" ? `: ${result.reason}` : ""
          }`,
        );
      }
    },
  },
  {
    /*
     * A schema like `number({ min: 10, max: 1 })` rejects every value, which
     * is a mistake in the spec. It's checked here and not when the schema is
     * made, so a CLI doesn't pay for the check each time it starts.
     */
    sentence: "Every number range has a number in it",
    name: "assertRangesAreNotEmpty",
    check(walk) {
      const check = (arg: Arg, where: string) => {
        const range = describeParser(arg)?.range;
        if (!range) {
          return;
        }
        const { type, bounds } = range;
        const { min, max } = bounds;
        if (min === undefined || max === undefined) {
          return;
        }
        // The least and greatest numbers the range has, for a range of integers.
        let least = min;
        let greatest = max;
        if (type === "integer") {
          least = bounds.minExclusive ? Math.floor(min) + 1 : Math.ceil(min);
          greatest = bounds.maxExclusive ? Math.ceil(max) - 1 : Math.floor(max);
        }
        const hasNone =
          least > greatest ||
          (type === "number" && least === greatest && (bounds.minExclusive || bounds.maxExclusive));
        assert(
          !hasNone,
          `${where} has a parser that rejects every value, since it asks for ${type === "integer" ? "an" : "a"} ${describeRange(type, bounds)}`,
        );
      };
      for (const { args, where } of walk.argLists) {
        for (const [index, arg] of args.entries()) {
          check(arg, `${where} ${argName(arg, String(index))}`);
        }
      }
    },
  },
  {
    sentence: "Repeatable options that are numbers are integers greater than 1",
    name: "assertRepeatableOptionsArePositiveIntegers",
    check(walk) {
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        if (!isDefinedHere || typeof option.isRepeatable !== "number") {
          continue;
        }
        assert(
          Number.isSafeInteger(option.isRepeatable),
          `${where} has its \`isRepeatable\` value set to a number that is not an integer`,
        );
        assert(
          !(option.isRepeatable < 1),
          `${where} has its \`isRepeatable\` value set to a number below 1, which means it can't be used at all`,
        );
        assert(
          option.isRepeatable !== 1,
          `${where} has its \`isRepeatable\` value set to 1, which is no different that omitting the property entirely`,
        );
      }
    },
  },
  {
    sentence: "Options have locally unique names",
    name: "assertOptionsHaveLocallyUniqueNames",
    check(walk) {
      for (const { path, own } of walk.commands) {
        const optionNames = new Set<string>();
        for (const { option, index } of own) {
          for (const name of makeArray(option.name)) {
            assert(
              !optionNames.has(name),
              `${describeOption(path, index)} has a non-unique name, '${name}'. Option names must be unique.`,
            );
            optionNames.add(name);
          }
        }
      }
    },
  },
  {
    /*
     * A persistent option keeps its names in every command below the one that
     * defines it, so a name means one option wherever it can be used, and an
     * action reads it by that name. A subcommand that lists the same option
     * again would make it two options there.
     */
    sentence: "No option below a persistent option has one of its names",
    name: "assertPersistentOptionNamesAreNotReused",
    check(walk) {
      for (const { path, own } of walk.commands) {
        const above = path.length > 1 ? optionsAt(path.slice(0, -1)).persistent : [];
        for (const { option, index } of own) {
          for (const name of makeArray(option.name)) {
            const taken = above.find((persistent) => makeArray(persistent.name).includes(name));
            if (taken === undefined) {
              continue;
            }
            const where = describeOption(path, index);
            const other = namedArrayToString(...path.slice(0, -1), taken);
            assert(
              taken !== option,
              `${where} is a persistent option that ${namedArrayToString(...path)} already has from above, ${other}. Remove it from ${namedArrayToString(...path)}.`,
            );
            assert(
              false,
              `${where} has the name ${repr(name)} of a persistent option above it, ${other}. Give one of them another name.`,
            );
          }
        }
      }
    },
  },
  {
    /*
     * The value of an optional argument is attached to the option's name, so
     * an argument after it could never be given.
     */
    sentence: "An option's optional argument is its last, and only a variadic one follows another",
    name: "assertOptionalOptionArgumentsStandAlone",
    check(walk) {
      for (const { args, option, where } of walk.argLists) {
        if (option === null) {
          continue;
        }
        for (const [index, arg] of args.entries()) {
          assert(
            !arg.isOptional || arg.isVariadic || args.length === 1,
            `${where} ${argName(arg, String(index))} is optional, so its value is attached to the option's name, and the option can't take another. Make it the option's only argument.`,
          );
        }
      }
    },
  },
  {
    sentence: "Subcommands have locally unique names",
    name: "assertSubcommandsHaveLocallyUniqueNames",
    check(walk) {
      for (const { command, path } of walk.commands) {
        const names = new Set<string>();
        for (const [index, subcommand] of makeArray(command.subcommands).entries()) {
          for (const name of makeArray(subcommand.name)) {
            assert(
              !names.has(name),
              `The subcommand ${namedArrayToString(...path, subcommand)} (index ${index}) has a non-unique name, ${repr(name)}. Subcommand names must be unique among the subcommands in the same array.`,
            );
            names.add(name);
          }
        }
      }
    },
  },
  {
    /*
     * The parser only looks a word up as an option when it starts with a
     * dash, and only looks it up as a subcommand when it doesn't.
     */
    sentence: "Option names start with a dash, and subcommand names don't",
    name: "assertNamesHaveTheirDashes",
    check(walk) {
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        for (const name of isDefinedHere ? makeArray(option.name) : []) {
          assert(
            name.length > 1 && name.startsWith("-"),
            `${where} has the name ${repr(name)}. Option names start with a dash, like '-v' or '--verbose'.`,
          );
        }
      }
      for (const { command, path } of walk.commands) {
        for (const name of path.length > 1 ? makeArray(command.name) : []) {
          assert(
            !name.startsWith("-"),
            `${describeCommand(path)} has the name ${repr(name)}, but a word that starts with a dash is an option.`,
          );
        }
      }
    },
  },
  {
    /*
     * Each name of a subcommand enters that subcommand, and each name of an
     * option uses that option, at every command the option can be used in.
     * Each option is also written the way help shows it, with every value it
     * takes, and the parser has to read all of those values as the option's.
     */
    sentence: "The parser reads every option and subcommand the way it's written",
    name: "assertNamesReadBack",
    async check(walk) {
      const root = walk.spec as Spec;
      for (const { path, command, words: before } of walk.commands) {
        const line = await read(root, before, true);
        for (const subcommand of makeArray(command.subcommands)) {
          for (const name of makeArray(subcommand.name)) {
            const entries = classify(line, name);
            if (entries[0].kind === "command" && entries[0].command === subcommand) {
              continue;
            }
            assert(
              false,
              `${describeCommand([...path, subcommand])} has the name '${name}', but the parser reads it as ${describeEntries(entries, path)}`,
            );
          }
        }
      }
      await assertOptionFormsReadBack(walk);
    },
  },
  {
    sentence: "Option arg separators are not an empty string",
    name: "assertOptionArgSeparatorsHaveCharacters",
    check(walk) {
      for (const { command, path } of walk.commands) {
        const separators = makeArray(command.parserDirectives?.optionArgSeparators);
        for (const [sepIndex, separator] of separators.entries()) {
          assert(
            separator !== "",
            `${describeCommand(path)} has an empty string for an option arg separator at index ${sepIndex}. If you wanted to disable option arg separators, use an empty array.`,
          );
        }
      }
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        assert(
          !isDefinedHere || option.requiresSeparator !== "",
          `${where} requires an empty string as its separator. Use \`requiresSeparator: true\` to require any of the option arg separators.`,
        );
      }
    },
  },
  {
    sentence: "Names have no extra leading or trailing whitespace",
    name: "assertNamesHaveNoExtraWhitespace",
    check(walk) {
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        if (!isDefinedHere) {
          continue;
        }
        for (const name of makeArray(option.name)) {
          assert(name === name.trim(), `${where} has a name with extra whitespace`);
        }
      }
      for (const { command, path } of walk.commands) {
        for (const name of makeArray(command.name)) {
          assert(name === name.trim(), `${describeCommand(path)} has a name with extra whitespace`);
        }
      }
      for (const { args, where } of walk.argLists) {
        for (const [index, arg] of args.entries()) {
          assert(
            arg.name === undefined || arg.name === arg.name.trim(),
            `${where} at index ${index} has a name with extra whitespace`,
          );
        }
      }
    },
  },
  {
    sentence: "Everything has a description",
    name: "assertEverythingHasDescription",
    skippedBy: "allowNoDescription",
    check(walk) {
      const spec = walk.spec;
      assert(spec.description, `Spec has no description`);
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        if (isDefinedHere) {
          assert(option.description, `${where} has no description`);
        }
      }
      for (const { command, path } of walk.commands) {
        assert(command.description, `${describeCommand(path)} has no description`);
      }
    },
  },
  {
    sentence: "Each line in descriptions is less than or equal to 68 characters",
    name: "assertDescriptionLineLengthUnder69",
    skippedBy: "allowLongDescriptionLines",
    check(walk) {
      // Each line as help shows it, which for an indented block is without the indentation.
      const fits = (description: string | undefined) =>
        (shownDescription(description) ?? "").split("\n").every((line) => line.length <= 68);
      assert(fits(walk.spec.description), `Spec has a description line over 68 characters`);
      for (const { option, isDefinedHere, where } of walk.optionUses) {
        if (isDefinedHere) {
          assert(fits(option.description), `${where} has a description line over 68 characters`);
        }
      }
      for (const { command, path } of walk.commands) {
        assert(
          fits(command.description),
          `${describeCommand(path)} has a description line over 68 characters`,
        );
        // Help lists positional arguments with their descriptions.
        for (const [index, arg] of makeArray(command.args).entries()) {
          assert(
            fits(arg.description),
            `In ${namedArrayToString(...path)}, argument ${argName(arg, String(index))} has a description line over 68 characters`,
          );
        }
      }
    },
  },
  {
    sentence: "Common options are not defined on every subcommand",
    name: "assertCommonOptionsArePersistent",
    check(walk) {
      const failures: [string, string][] = [];
      for (const { command, path } of walk.commands) {
        if (!command.subcommands) {
          continue;
        }
        // This command's options that every command below it defines too.
        let common = makeArray(command.options);
        for (const below of commandsFrom(command)) {
          const keys = makeArray(below.options).map(namesKey);
          common = common.filter((option) => keys.includes(namesKey(option)));
        }
        for (const option of common) {
          const key = namesKey(option);
          if (!failures.some(([failed]) => failed === key)) {
            failures.push([key, namedArrayToString(...path, option)]);
          }
        }
      }
      assert(
        failures.length === 0,
        `The following options were also defined by all subcommands. Instead, define the option once, and use \`isPersistent: true\` to persist it across all subcommands.
${failures.map(([, line]) => " * " + line).join("\n")}
`,
      );
    },
  },
  {
    // This checks each option at every command it can be used in.
    sentence: "References to other options by name are valid",
    name: "assertOptionNameReferencesExist",
    check(walk) {
      for (const { option, where, path } of walk.optionUses) {
        for (const name of makeArray(option.dependsOn)) {
          assert(
            findOption(path, name) !== null,
            `${where} depends on an option named ${repr(name)}, which doesn't exist in its scope`,
          );
        }
        for (const name of makeArray(option.exclusiveOn)) {
          assert(
            findOption(path, name) !== null,
            `${where} is exclusive on an option named ${repr(name)}, which doesn't exist in its scope`,
          );
        }
      }
    },
  },
  {
    sentence: "Commands with `subcommandsMatchUniquePrefix` don't have arguments and subcommands",
    name: "assertPrefixMatchCommandsHaveNoArguments",
    skippedBy: "allowMatchingSubcommandPrefixAndArgs",
    check(walk) {
      for (const { command, path, directives } of walk.commands) {
        // These are the directives at this command, so this is the setting
        // that decides how its own subcommands are matched.
        if (!directives.subcommandsMatchUniquePrefix) {
          continue;
        }

        assert(
          !(command.subcommands && command.args),
          `The command ${namedArrayToString(
            ...path,
          )} has at least one argument and subcommand, but matches subcommands based on unique prefixes. To fix this, use \`parserDirectives: { subcommandsMatchUniquePrefix: false }\``,
        );
      }
    },
  },
  {
    /*
     * A version goes into an environment variable for completion, which
     * can't hold a NUL, and one with no text prints an empty line.
     */
    sentence: "Versions have text and no NUL characters",
    name: "assertVersionsArePrintable",
    check(walk) {
      for (const { command, path } of walk.commands) {
        if (command.version === undefined) {
          continue;
        }
        assert(
          shownVersion(command.version).trim() !== "",
          `${describeCommand(path)} has a \`version\` with no text. Give it one, or leave \`version\` out.`,
        );
        assert(
          !command.version.includes("\0"),
          `${describeCommand(path)} has a NUL character in its \`version\`. Remove it.`,
        );
      }
    },
  },
  {
    /*
     * The version option prints the version of the command that lists it, so
     * that command needs one. A copy with other names has the same action.
     */
    sentence: "Every command that lists the version option has a version",
    name: "assertVersionOptionsHaveVersions",
    check(walk) {
      for (const { command, path } of walk.commands) {
        const options = makeArray(command.options);
        for (let index = 0; index < options.length; index++) {
          assert(
            options[index].action !== version.action || command.version !== undefined,
            `${describeOption(path, index)} prints the version, but ${namedArrayToString(...path)} has no \`version\`. Set one, or remove the option.`,
          );
        }
      }
    },
  },
  {
    sentence: "The root has a --help option",
    name: "assertRootHasHelpOption",
    skippedBy: "allowNoHelpOption",
    check(walk) {
      assert(
        makeArray(walk.spec.options).some((option) => makeArray(option.name).includes("--help")),
        "Spec has no --help option. Add `CLI.help` to its options, or set `allowNoHelpOption` to leave it out.",
      );
    },
  },
  {
    sentence: "The root has a completion subcommand",
    name: "assertRootHasCompletionCommand",
    skippedBy: "allowNoCompletionCommand",
    check(walk) {
      assert(
        makeArray(walk.spec.subcommands).some((command) => makeArray(command.name).includes("completion")),
        "Spec has no completion subcommand. Add `CLI.completion` to its subcommands, or set `allowNoCompletionCommand` to leave it out.",
      );
    },
  },
];

/**
 * Return an async function that validates a spec and throws on failure.
 *
 * Call the returned function from a test and await or return its promise.
 * It loads every command, including commands behind `loadSpec`, and checks
 * names, argument order, defaults, option relationships and references.
 *
 * @param spec - The root command to validate. Import it without running the CLI.
 * @param options - Validation relaxations and step naming.
 * @returns A function that runs the checks, optionally in named test-runner steps.
 */
export function test(spec: Subcommand, options: TestOptions = {}): (t?: TestContextLike) => Promise<void> {
  const { namingStyle = "sentence" } = options;
  const checks = specChecks.filter(({ skippedBy }) => !(skippedBy && options[skippedBy]));
  return async (t) => {
    const problems: string[] = [];
    const whole = await loadAll(spec, (path, loaded) => problems.push(...loadProblems(path, loaded)));
    const walk = new SpecWalk(whole, problems);
    for (const { sentence, name, check } of checks) {
      await runStep(t, namingStyle === "function" ? name : sentence, () => check(walk));
    }
  };
}

/** Alias of {@link test}. */
export const testSpec = test;
