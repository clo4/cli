/** What the word being completed can be, as the parser reads the line before it. */
import type { Arg, Option, OptionArgs, Spec, Subcommand } from "../types.js";
import type { SuggestInit } from "./types.js";
import { argAt, minArgs } from "../args.js";
import { formsOf, separatorProblem } from "../forms.js";
import type { OptionForm } from "../forms.js";
import {
  classify,
  directivesAt,
  findOption,
  firstUses,
  optionsAllowed,
  optionsAt,
  read,
  reader,
  room,
  subcommandsAllowed,
} from "../parse.js";
import type { Directives, Line } from "../parse.js";
import { asArray } from "../util.js";

/** A subcommand the next word can name, and its names. */
export interface LiveSubcommand {
  command: Subcommand;
  names: readonly string[];
}

/**
 * What the word after a command line can be, as the parser would read it.
 * The lists are functions, worked out the first time they're called, so a
 * completion that doesn't need one doesn't pay for it.
 */
export interface NextToken {
  /** What the line before the word gives a suggester. */
  line: Omit<SuggestInit, "word">;
  /** The directives in effect. */
  directives: Readonly<Directives>;
  /** Whether the word can be an option. */
  optionsAllowed: boolean;
  /** The subcommands the word can name, hidden ones included. */
  subcommands(): readonly LiveSubcommand[];
  /**
   * The options the word can use, hidden ones included, local options first.
   * Empty when the word can't be an option.
   */
  options(): readonly UsableOption[];
  /** The open option, if the word can be its value, and whether it must be. */
  value: { option: Option; arg: Arg | undefined; required: boolean } | null;
  /** The argument the word fills if it isn't an option, subcommand or value. */
  arg: Arg | undefined;
  /**
   * The partial word, if the parser reads it as an option with a value
   * attached. `prefix` is everything before the value.
   */
  attached: { option: Option; arg: Arg; prefix: string; value: string } | null;
  /**
   * Whether the parser reads the partial word as an option, known or
   * unknown, or as `--`. If it doesn't, the word is a value, argument or
   * subcommand.
   */
  partialIsOption: boolean;
}

/**
 * An option the next word can use without going over its repeat limit or
 * breaking an `exclusiveOn` rule.
 */
export interface UsableOption {
  option: Option;
  /** How each name the parser reads as this option here is written. */
  forms: readonly OptionForm[];
  /** Whether the option was used earlier on the line. */
  used: boolean;
}

/**
 * Whether using `option` next would go over its repeat limit or break an
 * `exclusiveOn` rule: its own, or one of an option used, which means what it
 * means where that option was first used.
 */
function conflicts(s: Line, option: Option): boolean {
  const uses = s.uses.get(option);
  if (uses !== undefined && typeof option.isRepeatable === "number" && uses.length >= option.isRepeatable) {
    return true;
  }
  const isUsed = (other: Option | null) => other !== null && s.uses.has(other);
  if ((option.exclusiveOn ?? []).some((name) => isUsed(findOption(s.path, name)))) {
    return true;
  }
  return firstUses(s.tape).some(({ option: used, depth }) => {
    const at = s.path.slice(0, depth + 1);
    return (used.exclusiveOn ?? []).some((name) => findOption(at, name) === option);
  });
}

/** The options the next word can use. See {@link NextToken.options}. */
function usableOptions(s: Line, directives: Directives): UsableOption[] {
  const usable: UsableOption[] = [];
  const { local, persistent } = optionsAt(s.path);
  for (const option of local.concat(persistent)) {
    const forms = formsOf(option, directives, (name) => findOption(s.path, name) === option);
    if (forms.length > 0 && !conflicts(s, option)) {
      usable.push({ option, forms, used: s.uses.has(option) });
    }
  }
  return usable;
}

/**
 * What the next word can be, where `partial` is that word as typed so far.
 * It reads nothing, so the lists it gives are worked out from the line as it
 * stands when they're asked for.
 */
function next(s: Line, partial: string): NextToken {
  const directives = directivesAt(s.path);
  const open = room(s) ? s.open! : null;
  const command = s.path[s.path.length - 1];
  let attached: NextToken["attached"] = null;
  let partialIsOption = false;
  if (partial !== "" && optionsAllowed(s)) {
    const entries = classify(s, partial);
    const last = entries[entries.length - 1];
    partialIsOption = entries[0].kind === "option" || entries[0].kind === "separator";
    // Completion offers values only for a value the option accepts there.
    if (last.kind === "option" && last.value !== undefined && last.option !== null) {
      const arg = argAt(last.option.args, 0);
      if (arg && separatorProblem(last.option, last.name, last.separator!, directives) === null) {
        attached = { option: last.option, arg, prefix: partial.slice(0, last.start), value: last.value };
      }
    }
  }
  let subcommands: readonly LiveSubcommand[] | undefined;
  let options: readonly UsableOption[] | undefined;
  return {
    line: {
      path: s.path,
      args: s.args as string[],
      argSeparatorIndex: s.argSeparatorIndex,
      // The spec's types say what each value is. Here every value is a string.
      options: reader(s, null) as OptionArgs,
    },
    directives,
    optionsAllowed: optionsAllowed(s),
    subcommands: () =>
      (subcommands ??= subcommandsAllowed(s)
        ? (command.subcommands ?? []).map((sub) => ({ command: sub, names: asArray(sub.name) }))
        : []),
    options: () => (options ??= optionsAllowed(s) ? usableOptions(s, directives) : []),
    value: open && {
      option: open.entry.option,
      arg: argAt(open.entry.option.args, open.typed),
      required: open.typed < minArgs(open.entry.option.args),
    },
    arg: open ? undefined : argAt(command.args, s.args.length),
    attached,
    partialIsOption,
  };
}

/**
 * Work out what the word after `before` can be, and how the parser reads
 * `partial`: whether it's an option, and if so, whether it has a value
 * attached. Reads leniently, so a line that's wrong at the moment still has
 * an answer. Completion is built on this.
 */
export async function readNext(spec: Spec, before: readonly string[], partial: string): Promise<NextToken> {
  return next(await read(spec, before, true), partial);
}
