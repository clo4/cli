/**
 * Option forms: how an option is written with its value at a command, and
 * how the parser splits a word into option names and a value. Both use the
 * option arg separators in effect, so what help shows and completion offers
 * is what the parser reads, as long as every separator an option requires is
 * one of them. The spec checks report one that isn't, and read every form
 * back through the parser.
 *
 * @module
 */

import type { Option } from "./types.js";
import type { Token } from "./parse.js";
import type { CommandScope, Directives } from "./scope.js";
import { argAt, maxArgs } from "./args.js";
import { incorrectSeparator, missingSeparator } from "./errors.js";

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

/** A token of one or more options. */
export type OptionsToken = Extract<Token, { kind: "options" }>;

/**
 * What joins `option`, written as `name`, to its first value at a command
 * with `directives`. See {@link OptionForm.join}. Help shows the forms,
 * completion offers them, and the spec checks read each one back through the
 * parser.
 */
export function join(option: Option, name: string, directives: Directives): string | null {
  if (maxArgs(option.args) === 0) {
    return null;
  }
  if (option.requiresSeparator) {
    return option.requiresSeparator === true ? firstSeparator(directives) : option.requiresSeparator;
  }
  return !directives.flagsArePosixNoncompliant && (name === "-" || name === "+") ? "" : null;
}

/** The separator an option that requires any of them is written with: the first one in effect. */
function firstSeparator(directives: Directives): string {
  return directives.optionArgSeparators[0] ?? "=";
}

/**
 * Why `option`, used as `name`, can't take a value given after `separator`
 * at a command with `directives`, or null if it can. A separate word has the
 * separator "".
 */
export function separatorProblem(
  option: Option,
  name: string,
  separator: string,
  directives: Directives,
): string | null {
  const required = option.requiresSeparator;
  if (required === true) {
    return separator === "" ? missingSeparator(firstSeparator(directives), name) : null;
  }
  if (required !== undefined && separator !== required) {
    return incorrectSeparator(required, separator);
  }
  return null;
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

/**
 * The options `word` uses, if it's written like an option, or null. A word
 * written like an option whose first name refers to no option is still
 * options, with a null option for that name. the parser reads it as an
 * unknown option, or as a value if the open option has room for one.
 */
export function optionsIn(word: string, scope: CommandScope): OptionsToken | null {
  const { optionArgSeparators: separators, flagsArePosixNoncompliant: noncompliant } = scope.directives;
  const first = word.charCodeAt(0);
  const isDoubleDash = first === 45 /* - */ && word.charCodeAt(1) === 45;

  if (!noncompliant && word.length > 1 && (first === 45 || first === 43) /* + */ && !isDoubleDash) {
    return shortOptions(word, scope);
  }

  if (!noncompliant && !(word.length > 2 && isDoubleDash)) {
    return null;
  }
  // A word like `--name` or `--name=value`, or any word when options
  // aren't POSIX compliant. The separator that appears first splits it, so
  // the value can contain the other separators. When two separators start
  // at the same place, the longer one wins.
  let separator = "";
  let index = -1;
  for (let i = 0; i < separators.length; i++) {
    const candidate = separators[i];
    const at = word.indexOf(candidate);
    if (at !== -1 && (index === -1 || at < index || (at === index && candidate.length > separator.length))) {
      separator = candidate;
      index = at;
    }
  }
  const name = separator ? word.slice(0, index) : word;
  const option = scope.resolve(name);
  // When options aren't POSIX compliant, no word looks like an option, so
  // one that isn't an option is an argument.
  if (!option && noncompliant) {
    return null;
  }
  const attached =
    option && separator ? { start: index + separator.length, separator, arg: argAt(option.args, 0) } : null;
  return { kind: "options", uses: [{ option, name }], attached };
}

/**
 * The token a word like `-abc`, `+x` or `-ovalue` is. See {@link optionsIn}.
 * It's a method of its own so that a cold parse of a line without one
 * doesn't compile it.
 */
function shortOptions(word: string, scope: CommandScope): OptionsToken {
  const separators = scope.directives.optionArgSeparators;
  // A single dash or plus option takes the rest of the word as its value
  // if it takes arguments and the first character after it isn't an option.
  const leadingChar = word[0];
  const dashOption = scope.resolve(leadingChar);
  if (dashOption?.args && !scope.resolve(word.slice(0, 2))) {
    return {
      kind: "options",
      uses: [{ option: dashOption, name: leadingChar }],
      attached: { start: 1, separator: "", arg: argAt(dashOption.args, 0) },
    };
  }
  // Otherwise it's chained short options. An option that takes arguments
  // takes the rest of the word as its value, after a separator if one
  // follows. So does an option without arguments that a separator follows,
  // so that `-v=1` fails like `--verbose=1`, unless the next character is
  // an option.
  const uses: { option: Option | null; name: string }[] = [];
  for (let char = 1; char < word.length; char++) {
    const name = leadingChar + word[char];
    const option = scope.resolve(name);
    uses.push({ option, name });
    if (!option || char === word.length - 1) {
      continue;
    }
    let separator = "";
    for (let i = 0; i < separators.length; i++) {
      if (word.startsWith(separators[i], char + 1)) {
        separator = separators[i];
        break;
      }
    }
    if (option.args || (separator && !scope.resolve(leadingChar + word[char + 1]))) {
      return {
        kind: "options",
        uses,
        attached: { start: char + separator.length + 1, separator, arg: argAt(option.args, 0) },
      };
    }
  }
  return { kind: "options", uses, attached: null };
}
