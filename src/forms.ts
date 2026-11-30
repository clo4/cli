/**
 * Option forms: how an option is written with its value at a command. Help
 * shows them, completion offers them, and the spec checks read each one back
 * through the parser, so what help and completion show is what the parser
 * reads.
 *
 * @module
 */

import type { Option } from "./types.js";
import { argAt, maxArgs } from "./args.js";
import { incorrectSeparator, missingSeparator } from "./errors.js";
import type { Directives } from "./parse.js";

/** How one name of an option is written with its value, at one command. */
export interface OptionForm {
  name: string;
  /**
   * What joins the name to the option's first value in the same word, or null
   * if the value is the next word: the separator for an option that requires
   * one, or whose first argument is optional. It's null for an option without
   * arguments.
   */
  join: string | null;
}

/** The separator an option that requires any of them is written with: the first one in effect. */
function firstSeparator(directives: Pick<Directives, "optionArgSeparators">): string {
  return directives.optionArgSeparators[0] ?? "=";
}

/**
 * What joins `option` to its first value at a command with `directives`. See
 * {@link OptionForm.join}. The value of an optional argument is always
 * attached, so a bare option and its next word stay apart.
 */
export function join(option: Option, directives: Pick<Directives, "optionArgSeparators">): string | null {
  if (maxArgs(option.args) === 0) {
    return null;
  }
  if (option.requiresSeparator) {
    return option.requiresSeparator === true ? firstSeparator(directives) : option.requiresSeparator;
  }
  const first = argAt(option.args, 0)!;
  return first.isOptional && !first.isVariadic ? firstSeparator(directives) : null;
}

/** Each name of `option` that `refersTo` says still refers to it, with how it's written. */
export function formsOf(
  option: Option,
  directives: Pick<Directives, "optionArgSeparators">,
  refersTo: (name: string) => boolean,
): OptionForm[] {
  const forms: OptionForm[] = [];
  const names = typeof option.name === "string" ? [option.name] : option.name;
  for (const name of names) {
    if (refersTo(name)) {
      forms.push({ name, join: join(option, directives) });
    }
  }
  return forms;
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
  directives: Pick<Directives, "optionArgSeparators">,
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
