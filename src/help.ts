import type {
  Action,
  ActionInit,
  Arg,
  CommandPath,
  Option,
  NonEmptyArray,
  Spec,
  Subcommand,
} from "./types.js";
import type { Suggestion } from "./completion/types.js";
import { closestChoice } from "./closest.js";
import { formsOf } from "./forms.js";
import type { OptionForm } from "./forms.js";
import type { DidYouMean } from "./errors.js";
import {
  directivesAt,
  directivesOf,
  findCommand,
  findOption,
  load,
  loadedPath,
  optionsAt,
  unmatched,
} from "./parse.js";
import { Problem } from "./errors.js";
import { describeParser } from "./description.js";
import { argName, leadingDefaults, maxArgs } from "./args.js";
import { asArray, print, printError } from "./util.js";

// Help uses plain loops instead of array callbacks. V8 compiles each function
// the first time it's called, and a CLI prints help at most once a run, so
// each callback would be compiled for one use.

/**
 * A description as help and completion show it. One written as an indented
 * block after a leading newline, like a template literal in a spec, is shown
 * without the block's indentation: the leading newline, a last line of only
 * whitespace, and the indentation of the least indented line are removed,
 * and a line of only whitespace is left empty. Any other is shown as written.
 */
export function shownDescription(description: string | undefined): string | undefined {
  // Checked here so that help for a description without a leading newline
  // doesn't compile `dedent`.
  return description?.[0] === "\n" ? dedent(description) : description;
}

/** See {@link shownDescription}. */
function dedent(text: string): string {
  const lines = text.split("\n").slice(1);
  // A last line of only whitespace is the indentation of the closing backtick.
  if (lines[lines.length - 1].trimStart() === "") {
    lines.pop();
  }
  let margin = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.length - line.trimStart().length;
    if (indent === line.length) {
      lines[i] = "";
    } else if (indent < margin) {
      margin = indent;
    }
  }
  for (let i = 0; i < lines.length; i++) {
    lines[i] = lines[i].slice(margin);
  }
  return lines.join("\n");
}

export interface HelpConfig {
  /** Include the command description? Default: true. */
  description?: boolean;

  /** Include the usage summary? Default: true. */
  usage?: boolean;

  /** Ask if the user intended the input to be one of these choices. */
  didYouMean?: DidYouMean;
}

/** Get the help message used by the built-in help option and command. */
export function getHelp(path: NonEmptyArray<Subcommand>, config: HelpConfig = {}): string {
  const { description = true, usage = true, didYouMean } = config;
  return helpText(path, description, usage, didYouMean);
}

/**
 * Print each of `problems` as an error, then the usage and flags of the last
 * command on `path`, suggesting the closest choice of the first problem that
 * has some, if one is close.
 */
export function printUsageError(path: NonEmptyArray<Subcommand>, problems: readonly Problem[]): void {
  let didYouMean: DidYouMean | undefined;
  for (let i = 0; i < problems.length - 1; i++) {
    printError(problems[i].message);
    didYouMean ??= problems[i].didYouMean;
  }
  const last = problems[problems.length - 1];
  printError(`${last.message}\n\n${helpText(path, false, true, didYouMean ?? last.didYouMean)}`);
}

/** The action of a command that has none of its own: print the command's help. */
export const usage: Action = ({ help }) => {
  print(help().trimEnd());
  return 0;
};

/**
 * A subcommand that prints help for its parent, or for the command the names
 * after it lead to. This is optional alongside the root's `help` option.
 * `cli help a b` prints the help of `cli a b`.
 * It reads the names the way the parser reads them in place of `help`. The
 * first name that isn't a subcommand ends the names. `cli help completion
 * zsh` prints the help of the `zsh` subcommand. Help reports an unknown
 * command where the parser would.
 */
export const helpCommand: Subcommand = {
  name: "help",
  description: "Print a help message",
  args: {
    name: "command",
    isOptional: true,
    isVariadic: true,
    // The names the parser would read next in place of `help`.
    async suggest({ path, args }) {
      const suggestions: Suggestion[] = [];
      for (const command of (await helpNames(path, args)).subcommands) {
        if (!command.hidden) {
          suggestions.push({ name: command.name, description: command.description });
        }
      }
      return suggestions;
    },
  },
  async action({ path, args, help }) {
    return printHelpNames(await helpNames(path, args), help);
  },
};

/** Where the names after the help command lead. See {@link helpNames}. */
export interface NamesRead {
  /** The commands from the root to the last one the names entered. */
  path: CommandPath;
  /** The problem the parser reports if a name is an unknown or ambiguous command. */
  error: Problem | null;
  /** The subcommands the next name can lead to, hidden ones included. Empty once the names have ended. */
  subcommands: readonly Subcommand[];
}

/**
 * Where `names`, the arguments of the help command that ends `path`, lead.
 * The parser reads them in place of `help`, where no option can be: each
 * name of a subcommand enters it, and the names end at the first one that
 * doesn't. That name is an error where the parser reports it as an unknown or
 * ambiguous command: where the command has subcommands and takes no
 * arguments. Otherwise it's an argument, and the names after it are ignored.
 */
export async function helpNames(path: CommandPath, names: readonly string[]): Promise<NamesRead> {
  const commands = path.slice(0, -1) as [Spec, ...Subcommand[]];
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

/** Print the help of the command the help command's names led to, or the error they ended in. */
function printHelpNames(target: NamesRead, help: ActionInit["help"]): number {
  if (target.error) {
    printUsageError(target.path, [target.error]);
    return 1;
  }
  print(help({ path: target.path }).trimEnd());
  return 0;
}

/**
 * A persistent help option that prints help for the selected command. Its
 * type says what its names are, so `spec` knows them in every command.
 * Every CLI should include it once in its root options, alongside `completion`
 * in its root subcommands. Descendants inherit it automatically.
 */
export const help: Option & { readonly name: readonly ["-h", "--help"]; readonly isPersistent: true } = {
  name: ["-h", "--help"],
  description: "Print a help message",
  isPersistent: true,
  action({ path }) {
    print(helpText(path, true, true, undefined).trimEnd());
    return 0;
  },
};

const indent = "  ";
const minSpacingBetweenNameAndDesc = 2;
const defaultDesc = "No description";

/**
 * The help for the last command on `commands`. The description and usage line
 * are left out when `showDescription` or `showUsage` is false. A "did you
 * mean" line comes first if one of `didYouMean.choices` is close.
 */
function helpText(
  commands: NonEmptyArray<Subcommand>,
  showDescription: boolean,
  showUsage: boolean,
  didYouMean: DidYouMean | undefined,
): string {
  // A command on the path that isn't loaded yet is loaded first.
  const path = loadedPath(commands);
  const command = path[path.length - 1];

  const commandsSection = command.subcommands ? subcommandRows(command.subcommands) : "";

  let flagsSection = "";
  let globalFlagsSection = "";
  let required = "";
  let { local, persistent } = visibleOptions(path);
  if (local.length > 0 || persistent.length > 0) {
    // A command without parents or subcommands has no global flags to set
    // apart, so all its flags are listed in the order it defines them. Without
    // persistent flags, the local ones are in that order already.
    if (commands.length === 1 && commandsSection === "" && persistent.length > 0) {
      local = inDefinitionOrder(command.options ?? [], local, persistent);
      persistent = [];
    }
    const localNames = optionNames(local);
    const persistentNames = optionNames(persistent);
    let width = 0;
    for (let i = 0; i < localNames.length; i++) {
      width = Math.max(width, localNames[i].length);
    }
    for (let i = 0; i < persistentNames.length; i++) {
      width = Math.max(width, persistentNames[i].length);
    }
    if (local.length > 0) {
      flagsSection = rows("Flags:", localNames, optionDescriptions(local), false, width);
    }
    if (persistent.length > 0) {
      globalFlagsSection = rows(
        "Global flags:",
        persistentNames,
        optionDescriptions(persistent),
        false,
        width,
      );
    }
    if (showUsage) {
      required = requiredOptions(local, localNames) + requiredOptions(persistent, persistentNames);
    }
  }

  let usage = "";
  if (showUsage) {
    for (let i = 0; i < commands.length; i++) {
      const name = commands[i].name;
      usage += (i === 0 ? "" : " ") + (typeof name === "string" ? name : longest(name));
    }
    usage += required;
    if (flagsSection !== "" || globalFlagsSection !== "") {
      usage += " [flags]";
    }
    if (command.args !== undefined) {
      const args = asArray(command.args);
      if (args.length > 0) {
        usage += ` ${summarizeArguments(args)}`;
      }
    }
  }

  const argumentsSection =
    command.args === undefined || !hasArgumentDetails(command.args)
      ? ""
      : argumentRows(asArray(command.args));

  const parts: string[] = [];
  if (didYouMean) {
    const suggestion = closestChoice(didYouMean.input, didYouMean.choices);
    if (suggestion) {
      parts.push(`    Did you mean '${suggestion}'?`);
    }
  }
  const description = shownDescription(command.description);
  if (showDescription && description) {
    parts.push(description);
  }
  if (usage) {
    parts.push(`Usage:\n${indent}${usage}`);
  }
  if (argumentsSection !== "") {
    parts.push(argumentsSection);
  }
  if (commandsSection !== "") {
    parts.push(commandsSection);
  }
  if (flagsSection !== "") {
    parts.push(flagsSection);
  }
  if (globalFlagsSection !== "") {
    parts.push(globalFlagsSection);
  }
  if (showDescription && command.version !== undefined) {
    parts.push(versionSection(command.version));
  }
  return `${parts.join("\n\n")}\n`;
}

/** The Version section: each line of the shown version, indented. An empty line stays empty. */
function versionSection(version: string): string {
  const lines = shownVersion(version).split("\n");
  let text = "Version:";
  for (let i = 0; i < lines.length; i++) {
    text += lines[i] === "" ? "\n" : `\n${indent}${lines[i]}`;
  }
  return text;
}

/**
 * A version as help, `CLI.version` and completion show it: dedented the way a
 * description is. See {@link shownDescription}.
 */
export function shownVersion(version: string): string {
  return shownDescription(version)!;
}

/**
 * The Commands section, or "" if every subcommand is hidden. Only the
 * command's own subcommands are listed, not inherited ones. It's a function of
 * its own so that help for a command without subcommands doesn't compile it.
 */
function subcommandRows(subcommands: readonly Subcommand[]): string {
  const names: string[] = [];
  const descriptions: string[] = [];
  for (let i = 0; i < subcommands.length; i++) {
    const subcommand = subcommands[i];
    if (!subcommand.hidden) {
      const name = subcommand.name;
      names.push(typeof name === "string" ? name : byLength(name).join(", "));
      descriptions.push(shownDescription(subcommand.description) ?? defaultDesc);
    }
  }
  return names.length > 0 ? rows("Commands:", names, descriptions, true) : "";
}

/** An option help lists, with how each name that still refers to it is written. */
interface LiveOption {
  option: Option;
  forms: OptionForm[];
}

/**
 * The options a user can see at the last command on `path`, as
 * {@link optionsAt} groups them, each with the forms of its names. A name
 * that a command below took from an option above isn't one of its names.
 */
function visibleOptions(path: NonEmptyArray<Subcommand>): { local: LiveOption[]; persistent: LiveOption[] } {
  const directives = directivesAt(path);
  const live = (options: readonly Option[]) => {
    const listed: LiveOption[] = [];
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (option.hidden) {
        continue;
      }
      const forms = formsOf(option, directives, (name) => findOption(path, name) === option);
      if (forms.length > 0) {
        listed.push({ option, forms });
      }
    }
    return listed;
  };
  const { local, persistent } = optionsAt(path);
  return { local: live(local), persistent: live(persistent) };
}

/**
 * The visible options in the order `options` defines them. An option defined
 * twice is listed twice.
 */
function inDefinitionOrder(
  options: readonly Option[],
  local: readonly LiveOption[],
  persistent: readonly LiveOption[],
): LiveOption[] {
  const byOption = new Map<Option, LiveOption>();
  for (let i = 0; i < local.length; i++) {
    byOption.set(local[i].option, local[i]);
  }
  for (let i = 0; i < persistent.length; i++) {
    byOption.set(persistent[i].option, persistent[i]);
  }
  const ordered: LiveOption[] = [];
  for (let i = 0; i < options.length; i++) {
    const visible = byOption.get(options[i]);
    if (visible) {
      ordered.push(visible);
    }
  }
  return ordered;
}

/** How help writes each option: its live names, each with its arguments. */
function optionNames(options: readonly LiveOption[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < options.length; i++) {
    names.push(optionToString(options[i].option, options[i].forms));
  }
  return names;
}

/**
 * Each option's description, ending with what its value can be and the
 * defaults the parser uses. What the value can be is only shown for an
 * option with one argument, where it's clear which value is meant.
 */
function optionDescriptions(options: readonly LiveOption[]): string[] {
  const descriptions: string[] = [];
  for (let i = 0; i < options.length; i++) {
    const option = options[i].option;
    const defaults = leadingDefaults(option.args);
    const args = asArray(option.args);
    // Checked here so that help for options without a parser doesn't compile `describeParser`.
    const constraint =
      args.length === 1 && args[0].parse !== undefined ? describeParser(args[0])?.constraint : undefined;
    const description = shownDescription(option.description);
    descriptions.push(
      defaults.length === 0 && constraint === undefined
        ? (description ?? defaultDesc)
        : withDetails(description, constraint, defaults, defaultDesc),
    );
  }
  return descriptions;
}

/** The required options for the usage line, each after a space. */
function requiredOptions(options: readonly LiveOption[], names: readonly string[]): string {
  let text = "";
  for (let i = 0; i < options.length; i++) {
    if (options[i].option.isRequired) {
      text += ` ${names[i]}`;
    }
  }
  return text;
}

/**
 * Whether help lists the arguments in a section of their own. An argument's
 * name is often description enough, so they're only listed when one of them
 * has a description, a default or a parser. Otherwise the section would only repeat the
 * usage line. It's checked before {@link argumentRows} is called, so that help
 * for a command without one doesn't compile that.
 */
function hasArgumentDetails(args: Arg | readonly Arg[]): boolean {
  if (!Array.isArray(args)) {
    const arg = args as Arg;
    return arg.description !== undefined || arg.default !== undefined || arg.parse !== undefined;
  }
  for (let i = 0; i < args.length; i++) {
    if (args[i].description !== undefined || args[i].default !== undefined || args[i].parse !== undefined) {
      return true;
    }
  }
  return false;
}

/**
 * The Arguments section. An argument without a description is listed by name
 * alone.
 */
function argumentRows(args: readonly Arg[]): string {
  const names: string[] = [];
  const descriptions: string[] = [];
  let width = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = argName(arg) + (arg.isVariadic ? "..." : "");
    names.push(name);
    width = Math.max(width, name.length);
    const constraint = arg.parse === undefined ? undefined : describeParser(arg)?.constraint;
    const description = shownDescription(arg.description);
    descriptions.push(
      arg.default === undefined && constraint === undefined
        ? (description ?? "")
        : withDetails(description, constraint, arg.default === undefined ? [] : [arg.default], ""),
    );
  }
  return rows("Arguments:", names, descriptions, false, width);
}

/**
 * A section of help: its title, then each name with its description in a
 * column `width` wide names leave, or as wide as the widest command name. Each
 * line after a description's first starts at that column. A command shows the
 * first paragraph of its description. An argument or option with an empty
 * description shows its name alone.
 */
function rows(
  title: string,
  names: readonly string[],
  descriptions: readonly string[],
  commands: boolean,
  width = 0,
): string {
  if (commands) {
    for (let i = 0; i < names.length; i++) {
      width = Math.max(width, names[i].length);
    }
  }
  const newline = `\n${indent}${" ".repeat(width + minSpacingBetweenNameAndDesc)}`;
  let text = title;
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    let description = descriptions[i];
    if (commands) {
      description = description.split("\n\n")[0];
    } else if (description === "") {
      text += `\n${indent}${name}`;
      continue;
    }
    const spaces = " ".repeat(width - name.length + minSpacingBetweenNameAndDesc);
    text += `\n${indent}${name}${spaces}${description.split("\n").join(newline)}`;
  }
  return text;
}

/**
 * A description ending with what the value can be and the defaults the
 * parser uses, like `(int from 1 to 65535, default: 8080)`. They go on a
 * line of their own when the last line would be too long for the 68
 * characters the spec checks allow. A list of values too long for one line
 * carries on to the next after a `|`. A single value too long for one line,
 * like the pattern of a long format, carries on to the next where
 * {@link chunks} divides it.
 */
function withDetails(
  description: string | undefined,
  constraint: readonly string[] | undefined,
  defaults: readonly string[],
  defaultDesc: string,
): string {
  if (defaults.length === 0 && constraint === undefined) {
    return description ?? defaultDesc;
  }
  const byDefault = defaults.length === 0 ? "" : `default: ${defaults.join(" ")}`;
  // Each value with what follows it, so a line only ends between two values.
  const pieces: string[] = [];
  // The pieces that carry on a value from the line before, with no space between.
  const carriesOn = new Set<number>();
  // A parser that accepts nothing has an empty value, which says nothing.
  const values: string[] = [];
  for (const value of constraint ?? []) {
    if (value !== "") {
      values.push(value);
    }
  }
  for (let i = 0; i < values.length; i++) {
    const parts = chunks(values[i]);
    for (let j = 0; j < parts.length - 1; j++) {
      pieces.push(parts[j]);
      carriesOn.add(pieces.length);
    }
    let last = parts[parts.length - 1];
    if (i < values.length - 1) {
      last += " |";
    } else if (byDefault !== "") {
      last += ",";
    }
    pieces.push(last);
  }
  if (byDefault !== "") {
    pieces.push(byDefault);
  }
  if (pieces.length === 0) {
    return description ?? defaultDesc;
  }
  let shown = "(";
  let line = 1;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] + (i === pieces.length - 1 ? ")" : "");
    if (carriesOn.has(i) || (i > 0 && line + 1 + piece.length > 68)) {
      shown += `\n${piece}`;
      line = piece.length;
    } else {
      shown += (i > 0 ? " " : "") + piece;
      line += (i > 0 ? 1 : 0) + piece.length;
    }
  }
  if (description === undefined) {
    return shown;
  }
  const lastLine = description.slice(description.lastIndexOf("\n") + 1);
  return `${description}${lastLine.length + 1 + shown.length <= 68 ? " " : "\n"}${shown}`;
}

/**
 * A value in pieces of at most 64 characters, which leaves room on a line
 * for a bracket and a `|`. A piece ends after a `|` if it has one, or else
 * after a `>`, `)`, `]` or `,`, so that a pattern is divided between two of
 * its parts.
 */
function chunks(value: string): string[] {
  const parts: string[] = [];
  while (value.length > 64) {
    let cut = value.lastIndexOf("|", 63) + 1;
    if (cut === 0) {
      cut = Math.max(
        value.lastIndexOf(">", 63),
        value.lastIndexOf(")", 63),
        value.lastIndexOf("]", 63),
        value.lastIndexOf(",", 63),
      );
      cut = cut < 0 ? 64 : cut + 1;
    }
    parts.push(value.slice(0, cut));
    value = value.slice(cut);
  }
  parts.push(value);
  return parts;
}

/** The first of the longest strings. */
function longest(strings: readonly string[]): string {
  let result = strings[0];
  for (let i = 1; i < strings.length; i++) {
    if (strings[i].length > result.length) {
      result = strings[i];
    }
  }
  return result;
}

/** A copy of `items`, shortest first by each string or form name, keeping ties in order. */
function byLength<T extends string | OptionForm>(items: readonly T[]): T[] {
  const sorted: T[] = [];
  const lengths: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const length = typeof item === "string" ? item.length : (item as OptionForm).name.length;
    let at = sorted.length;
    while (at > 0 && lengths[at - 1] > length) {
      at--;
    }
    sorted.splice(at, 0, item);
    lengths.splice(at, 0, length);
  }
  return sorted;
}

/**
 * Show an option's names, each written with its arguments the way `forms`
 * says. Names written the same way share one copy of the arguments.
 */
export function optionToString(option: Option, forms: readonly OptionForm[]): string {
  const args = option.args === undefined ? [] : asArray(option.args);
  if (forms.length === 1) {
    return forms[0].name + argumentsAfterName(args, forms[0].join);
  }
  const sorted = byLength(forms);
  const joins: (string | null)[] = [];
  let text = "";
  for (let i = 0; i < sorted.length; i++) {
    const join = sorted[i].join;
    if (joins.includes(join)) {
      continue;
    }
    let names = sorted[i].name;
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].join === join) {
        names += `, ${sorted[j].name}`;
      }
    }
    text += (joins.length === 0 ? "" : ", ") + names + argumentsAfterName(args, join);
    joins.push(join);
  }
  return text;
}

/** The text after an option's name that shows its arguments, joined to the name by `join`. */
function argumentsAfterName(args: readonly Arg[], join: string | null): string {
  if (args.length === 0) {
    return "";
  }
  if (join === null) {
    return ` ${summarizeArguments(args)}`;
  }
  const first = args[0];
  const name = argName(first);
  const joined =
    (first.isOptional ? `[${join}${name}]` : `${join}<${name}>`) + (first.isVariadic ? "..." : "");
  return args.length > 1 ? `${joined} ${summarizeArguments(args.slice(1))}` : joined;
}

function summarizeArguments(args: readonly Arg[]): string {
  let text = "";
  for (let i = 0; i < args.length; i++) {
    text += (i === 0 ? "" : " ") + argToString(args[i]);
  }
  return text;
}

function argToString(arg: Arg): string {
  const name = argName(arg);
  return (arg.isOptional ? `[${name}]` : `<${name}>`) + (arg.isVariadic ? "..." : "");
}
