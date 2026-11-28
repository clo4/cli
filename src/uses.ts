/**
 * The options used on a command line, one record for each use, in order.
 * The parser adds each use and its values here, and asks what the uses allow
 * next, what they break once the line ends, which values an argument's parser
 * runs on, and what an action reads for each name, which is worked out from
 * the uses when it's asked for.
 *
 * Options with the same names, in any order, are one option. See
 * {@link optionKey}.
 *
 * @module
 */

import type { Action, Option, OptionArgs, Spec } from "./types.js";
import { addDefaults, hasParse, minArgs, unusedDefaults } from "./args.js";
import { excludesOption, missingOption, optionNames, Problem, requiresOption } from "./errors.js";
import type { ErrorContext } from "./errors.js";
import { optionKey } from "./scope.js";
import type { CommandScope } from "./scope.js";
import { asArray } from "./util.js";
import type { ValueList } from "./values.js";

/** A name in a `dependsOn` or `exclusiveOn` rule, and the option it refers to, or null if none. */
interface RuleName {
  name: string;
  option: Option | null;
}

/**
 * An option used that has a `dependsOn` or `exclusiveOn` rule, with the option
 * each name in the rule refers to at the command the option was first used in.
 * A name means what it means to the option's own command, so a parent's option
 * that isn't persistent is out of a subcommand's reach, and a name a
 * subcommand's option has taken still means the parent's option to the
 * parent's.
 */
interface UsedRules {
  option: Option;
  /** The index of the token the option was first used in. */
  token: number;
  needs: readonly RuleName[];
  excludes: readonly RuleName[];
}

/** Whether `name` refers to `option`, or to an option with the same names. */
function refersTo(name: RuleName, option: Option): boolean {
  return name.option !== null && optionKey(name.option) === optionKey(option);
}

/** The context of a problem at the end of `scope`'s path, in the token at index `token`. */
function contextAt(scope: CommandScope<Spec>, token: number): ErrorContext {
  return { path: [...scope.path], token };
}

/**
 * One use of an option on the line: the values for its arguments, which an
 * argument's parser can run on, as {@link ValueList} says. Only this module
 * changes it.
 */
export interface Use extends ValueList {
  readonly option: Option;
  /** The name the line uses it by. */
  readonly name: string;
  /** The index of its token. */
  readonly token: number;
}

/**
 * Add `value`, in the token at index `token`, to the values of `use`. `start`
 * is where it starts in that token, for a value attached to the option's name.
 */
export function addValue(use: Use, value: string, token: number, start?: number): void {
  use.values.push(value);
  use.tokens.push(token);
  use.typed++;
  if (start !== undefined) {
    use.start = start;
  }
}

/**
 * End `use`. With every value it needs, the defaults of the optional
 * arguments it left out fill in, so a bare `--inspect` gets its port, and
 * this returns true. With too few, it returns false.
 */
export function endUse(use: Use): boolean {
  if (use.typed < minArgs(use.args)) {
    return false;
  }
  addDefaults(use.values as string[], use.args, use.typed);
  return true;
}

export class OptionUses {
  /** Each use, in order. */
  readonly uses: Use[] = [];

  /** The last option action used. */
  action: Action | undefined = undefined;

  /** Whether an option used has an argument with a parser. */
  parses = false;

  /**
   * The key of each option used, worked out when it's first asked for, since
   * a line without rules, parsers or completion never asks. See
   * {@link optionKey}.
   */
  private keys: Set<string> | null = null;

  // The rules of the options used that have any, or null until one is used.
  private rules: UsedRules[] | null = null;

  // How many times each repeatable option was used, keyed by `optionKey`, or
  // null until one is. A subcommand's copy of a parent's option has the same
  // names, so it continues the parent's count if it's repeatable too.
  private repeats: Map<string, number> | null = null;

  // What the defaults of each unused option parsed to, once {@link toParse}
  // has listed them.
  private defaults: Map<Option, unknown[]> | null = null;

  /** Whether an option with the same names as `option` was used. */
  has(option: Option): boolean {
    if (this.keys === null) {
      this.keys = new Set();
      for (let i = 0; i < this.uses.length; i++) {
        this.keys.add(optionKey(this.uses[i].option));
      }
    }
    return this.keys.has(optionKey(option));
  }

  /**
   * Whether `option` has been used as often as it can be. Repeatable copies
   * of an option with the same names share their uses, but each copy keeps
   * its own limit.
   */
  atLimit(option: Option): boolean {
    const limit = option.isRepeatable;
    return typeof limit === "number" && (this.repeats?.get(optionKey(option)) ?? 0) >= limit;
  }

  /** Record a use of `option` as `name` in the token at index `token`, at the command `scope` is for. */
  add(option: Option, name: string, token: number, scope: CommandScope): Use {
    const use: Use = { option, name, token, args: option.args, values: [], typed: 0, tokens: [] };
    this.uses.push(use);
    this.keys = null;
    if (option.action) {
      this.action = option.action;
    }
    if (option.args) {
      this.parses ||= hasParse(option.args);
    }
    if (option.isRepeatable) {
      this.repeat(option);
    }
    if (option.dependsOn || option.exclusiveOn) {
      this.noteRules(option, token, scope);
    }
    return use;
  }

  /**
   * Count a use of the repeatable `option`. It's a method of its own so that
   * a cold parse of a line without a repeatable option doesn't compile it.
   */
  private repeat(option: Option): void {
    const key = optionKey(option);
    const repeats = (this.repeats ??= new Map());
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }

  /**
   * Keep what the rules of `option` refer to at the command `scope` is for,
   * where it was just used. It's a method of its own so that a cold parse of
   * a line without such an option doesn't compile it.
   */
  private noteRules(option: Option, token: number, scope: CommandScope): void {
    // An option's rules are the same however often it's used.
    if (this.rules?.some((rule) => optionKey(rule.option) === optionKey(option))) {
      return;
    }
    const needs = ruleNames(option.dependsOn, scope);
    const excludes = ruleNames(option.exclusiveOn, scope);
    (this.rules ??= []).push({ option, token, needs, excludes });
  }

  /**
   * Whether using `option` next at the command `scope` is for would go over
   * its repeat limit or break an `exclusiveOn` rule.
   */
  conflicts(option: Option, scope: CommandScope): boolean {
    if (this.atLimit(option)) {
      return true;
    }
    // An option it excludes was used, or an option used excludes it.
    for (const name of option.exclusiveOn ?? []) {
      const excluded = scope.resolve(name);
      if (excluded && this.has(excluded)) {
        return true;
      }
    }
    for (const { excludes } of this.rules ?? []) {
      if (excludes.some((name) => refersTo(name, option))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Add what the options used break to `problems`, and return it: each
   * `dependsOn` or `exclusiveOn` rule, every missing option first, then every
   * pair that can't be used together, then each option that `scope` requires
   * and that's missing. `scope` is for the selected command, and `entered`
   * has the index of the token that named each command on its path.
   */
  problems(
    scope: CommandScope<Spec>,
    entered: readonly number[],
    problems: Problem[] | null,
  ): Problem[] | null {
    if (this.rules) {
      problems = this.brokenRules(this.rules, scope, problems);
    }
    if (scope.hasRequiredOption) {
      problems = this.missing(scope, entered, problems);
    }
    return problems;
  }

  /** The problems of the rules the options used break. See {@link problems}. */
  private brokenRules(
    rules: readonly UsedRules[],
    scope: CommandScope<Spec>,
    problems: Problem[] | null,
  ): Problem[] | null {
    const isUsed = (name: RuleName): name is { name: string; option: Option } =>
      name.option !== null && this.has(name.option);
    for (const { option, token, needs } of rules) {
      for (const need of needs) {
        if (!isUsed(need)) {
          (problems ??= []).push(new Problem(contextAt(scope, token), requiresOption(option, need.name)));
        }
      }
    }
    for (let i = 0; i < rules.length; i++) {
      const { option, token, excludes } = rules[i];
      for (const excluded of excludes) {
        if (isUsed(excluded) && !excludedBefore(rules, i, excluded.option)) {
          (problems ??= []).push(new Problem(contextAt(scope, token), excludesOption(option, excluded.name)));
        }
      }
    }
    return problems;
  }

  /** The problems of the required options that are missing. See {@link problems}. */
  private missing(
    scope: CommandScope<Spec>,
    entered: readonly number[],
    problems: Problem[] | null,
  ): Problem[] | null {
    // Checking local options first reports a missing local option before a
    // missing persistent one. A missing option is a problem with the command
    // that defines it.
    const used = new Set<string>();
    for (const { option } of this.uses) {
      for (const name of asArray(option.name)) {
        used.add(name);
      }
    }
    for (const option of scope.local.concat(scope.persistent)) {
      if (!option.isRequired) {
        continue;
      }
      let name: string | undefined;
      for (const each of asArray(option.name)) {
        if (!used.has(each)) {
          name = each;
          break;
        }
      }
      if (name !== undefined) {
        (problems ??= []).push(
          new Problem(contextAt(scope, entered[scope.definedAt(option)]), missingOption(name)),
        );
      }
    }
    return problems;
  }

  /**
   * The value lists an argument's parser runs on once the line has ended:
   * each use whose option has one, then the defaults of each option in effect
   * at the command `scope` is for that has one and wasn't used, since an
   * action can read those too. Each list's values are parsed in place, so
   * {@link reader} gives what they parsed to.
   */
  toParse(scope: CommandScope): ValueList[] {
    const lists: ValueList[] = [];
    for (const use of this.uses) {
      if (hasParse(use.args)) {
        lists.push(use);
      }
    }
    if (scope.hasParse) {
      for (const option of scope.local.concat(scope.persistent)) {
        const values = hasParse(option.args) && !this.has(option) ? unusedDefaults(option) : undefined;
        if (values) {
          (this.defaults ??= new Map()).set(option, values);
          lists.push({ args: option.args, name: optionNames(option), values, typed: 0, tokens: [] });
        }
      }
    }
    return lists;
  }

  /**
   * What each name used holds, as the uses leave it: each use sets every name
   * of its option, and its ref. A use of an option that isn't repeatable
   * replaces what the names held, so a user can override a flag that a shell
   * alias already sets. A repeatable option collects the values of every use,
   * shared with the options that have the same names, and one without
   * arguments adds an empty string for each use, so its values count the
   * uses.
   */
  private values(): Map<string, unknown[]> {
    const byName = new Map<string, unknown[]>();
    let repeated: Map<string, unknown[]> | null = null;
    for (const use of this.uses) {
      const option = use.option;
      let values = use.values;
      if (option.isRepeatable) {
        const key = optionKey(option);
        values = (repeated ??= new Map()).get(key) ?? [];
        repeated.set(key, values);
        if (!option.args) {
          values.push("");
        }
        for (const value of use.values) {
          values.push(value);
        }
      }
      for (const name of asArray(option.name)) {
        byName.set(name, values);
      }
      if (option.ref !== undefined) {
        byName.set(option.ref, values);
      }
    }
    return byName;
  }

  /**
   * The options used, as an action asks about them. `scope` is for the
   * current command, which decides the option each unused name refers to.
   * Each function is a property of the object, so an action can take one off
   * it and call it alone. A cold parse only makes the object, and each
   * function compiles the first time it's called.
   */
  reader(scope: CommandScope): OptionArgs<unknown> {
    const options = this.values();
    const defaults = this.defaults;
    return {
      options,
      has: (name) => options.has(name),
      // The spec's types, or the caller, say what each value is. See `OptionArgs`.
      get: <Read>(name: string) => (options.get(name) ?? unusedValues(scope, name, defaults))?.[0] as Read,
      all: <Read>(name: string) => (options.get(name) ?? unusedValues(scope, name, defaults) ?? []) as Read[],
      // A repeatable option without arguments stores an empty string for each
      // use, so its values count the uses. One used without values counts once.
      count: (name) => {
        const values = options.get(name);
        return values === undefined ? 0 : Math.max(values.length, 1);
      },
    };
  }
}

/** Each of `names` with the option it refers to at `scope`, leaving out a second name of the same option. */
function ruleNames(names: readonly string[] | undefined, scope: CommandScope): RuleName[] {
  const found: RuleName[] = [];
  for (const name of names ?? []) {
    const option = scope.resolve(name);
    if (option === null || !found.some((other) => refersTo(other, option))) {
      found.push({ name, option });
    }
  }
  return found;
}

/**
 * Whether `excluded` was used before the option of `rules[i]` and excludes it
 * too. Two options that exclude each other are one problem, which the first
 * of them reports.
 */
function excludedBefore(rules: readonly UsedRules[], i: number, excluded: Option): boolean {
  const { option } = rules[i];
  for (let k = 0; k < i; k++) {
    const earlier = rules[k];
    if (
      optionKey(earlier.option) === optionKey(excluded) &&
      earlier.excludes.some((name) => refersTo(name, option))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The defaults of the option `name` refers to at the command `scope` is for,
 * by name or by ref, when no option of that name was used: what `defaults`
 * has for it, or else its defaults as written. See {@link unusedDefaults}.
 */
function unusedValues(
  scope: CommandScope,
  name: string,
  defaults: ReadonlyMap<Option, unknown[]> | null,
): unknown[] | undefined {
  const option = scope.resolve(name) ?? scope.withRef(name);
  return option ? (defaults?.get(option) ?? unusedDefaults(option)) : undefined;
}
