/** Completion reads the shared token scanner without parsing argument values. */
import type { Arg, Option, OptionArgs, Spec } from "../types.js";
import type { SuggestInit } from "./types.js";
import type { Directives, LiveSubcommand } from "../scope.js";
import { separatorProblem } from "../forms.js";
import type { OptionForm } from "../forms.js";
import { argAt } from "../args.js";
import { Scanner } from "../parse.js";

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
  /**
   * The subcommands the word can name, hidden ones included, each with the
   * names that still refer to it. While the open option can still take a
   * value, only an exact name matches.
   */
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
  /**
   * How each name the parser reads as this option here is written. A name
   * that another option shadows, or that a subcommand matches, isn't one of
   * them.
   */
  forms: readonly OptionForm[];
  /**
   * Whether the option was used earlier on the line. Options with the same
   * names count as the same option, like a subcommand's copy of a parent's.
   */
  used: boolean;
}

class CompletionScanner extends Scanner {
  /** The options the next word can use. See {@link NextToken.options}. */
  private usableOptions(): UsableOption[] {
    const { local, persistent } = this.scope.live(this.subcommandMatching);
    const usable: UsableOption[] = [];
    for (const { option, forms } of local.concat(persistent)) {
      if (!this.optionUses.conflicts(option, this.scope)) {
        usable.push({ option, forms, used: this.optionUses.has(option) });
      }
    }
    return usable;
  }

  /**
   * What the next word can be, where `partial` is that word as typed so
   * far. See {@link readNext}. It reads nothing, so the lists it gives are
   * worked out from the line as it stands when they're asked for.
   */
  next(partial: string): NextToken {
    const { min, separateMax } = this.open;
    const count = this.open.use.typed;
    const open = count < separateMax ? this.open.use.option : null;
    const command = this.scope.command;
    let attached: NextToken["attached"] = null;
    let partialIsOption = false;
    if (partial !== "" && this.optionsAllowed) {
      const token = this.peek(partial);
      partialIsOption = token.kind === "options" || token.kind === "separator";
      if (token.kind === "options" && token.attached) {
        // Completion offers values only for a value the option accepts there.
        const { start, separator, arg } = token.attached;
        const { option, name } = token.uses[token.uses.length - 1];
        if (option && arg && separatorProblem(option, name, separator, this.directives) === null) {
          attached = { option, arg, prefix: partial.slice(0, start), value: partial.slice(start) };
        }
      }
    }
    let subcommands: readonly LiveSubcommand[] | undefined;
    let options: readonly UsableOption[] | undefined;
    return {
      line: {
        path: this.scope.path,
        args: this.args,
        argSeparatorIndex: this.argSeparatorIndex,
        // The spec's types say what each value is. Here every value is a string.
        options: this.optionUses.reader(this.scope) as OptionArgs,
      },
      directives: this.directives,
      optionsAllowed: this.optionsAllowed,
      // Every word after `--` is an argument.
      subcommands: () =>
        (subcommands ??=
          this.argSeparatorIndex === -1 && this.subcommandMatching ? this.scope.subcommands() : []),
      options: () => (options ??= this.optionsAllowed ? this.usableOptions() : []),
      value: open && {
        option: open,
        arg: argAt(open.args, count),
        required: count < min,
      },
      arg: open ? undefined : argAt(command.args, this.args.length),
      attached,
      partialIsOption,
    };
  }
}

/**
 * Work out what the word after `before` can be, and how the parser reads
 * `partial`: whether it's an option, and if so, whether it has a value
 * attached. Reads leniently, so a line that's wrong at the moment still has
 * an answer. Completion is built on this.
 */
export async function readNext(spec: Spec, before: readonly string[], partial: string): Promise<NextToken> {
  const s = new CompletionScanner(spec, false);
  await s.readAll(before);
  return s.next(partial);
}
