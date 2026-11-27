/**
 * The options used on a command line: the values stored under each name,
 * how often each repeatable option was used, the `dependsOn` and
 * `exclusiveOn` rules of the options used, and the last option action. The
 * parser records each use here, and asks it what the uses allow next, what
 * they break once the line ends, and what an action reads for each name.
 *
 * Options with the same names, in any order, are one option. See
 * {@link optionKey}.
 *
 * @module
 */

import type { Action, Option, OptionArgs, Spec } from "./types.js";
import { unusedDefaults, hasParse } from "./args.js";
import { excludesOption, missingOption, Problem, requiresOption } from "./errors.js";
import type { ErrorContext } from "./errors.js";
import { optionKey } from "./scope.js";
import type { CommandScope } from "./scope.js";
import { asArray } from "./util.js";

/** The values a repeatable option has collected, and how many times it's been used. */
interface RepeatedUses {
  values: string[];
  count: number;
}

/**
 * How many times `option` can be used. Copies of an option with the same
 * names share their uses, but each copy keeps its own limit.
 */
function repeatLimit(option: Option): number {
  return typeof option.isRepeatable === "number" ? option.isRepeatable : Infinity;
}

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

export class OptionUses {
  /** The last option action used. */
  action: Action | undefined = undefined;

  /** The values of each name used. They're strings until each argument's parser runs. */
  private readonly values: Map<string, unknown[]> = new Map();

  /** Each option used, in order. */
  private readonly seen: Option[] = [];

  /**
   * The key of each option in {@link seen}, worked out when it's first asked
   * for, since a line without rules, parsers or completion never asks. See
   * {@link optionKey}.
   */
  private keys: Set<string> | null = null;

  // The rules of the options used that have any, or null until one is used.
  private rules: UsedRules[] | null = null;

  // The uses of each repeatable option, keyed by `optionKey`, or null until
  // one is used. A subcommand's copy of a parent's option has the same names,
  // so it continues the parent's uses. An option with other names, even a
  // subset, has uses of its own.
  private repeated: Map<string, RepeatedUses> | null = null;

  /** Whether an option with the same names as `option` was used. */
  has(option: Option): boolean {
    if (this.keys === null) {
      this.keys = new Set();
      for (let i = 0; i < this.seen.length; i++) {
        this.keys.add(optionKey(this.seen[i]));
      }
    }
    return this.keys.has(optionKey(option));
  }

  /** Whether `option` has been used as often as it can be. */
  atLimit(option: Option): boolean {
    return (this.repeated?.get(optionKey(option))?.count ?? 0) >= repeatLimit(option);
  }

  /**
   * Record a use of `option` in the token at index `token`, at the command
   * `scope` is for. Returns the array its values go in.
   */
  add(option: Option, token: number, scope: CommandScope): string[] {
    this.seen.push(option);
    this.keys = null;
    if (option.action) {
      this.action = option.action;
    }
    if (option.dependsOn || option.exclusiveOn) {
      this.noteRules(option, token, scope);
    }
    // A repeatable option collects the values from every use. Otherwise the
    // last use of an option wins, so a user can override a flag that a shell
    // alias already sets.
    const values = option.isRepeatable ? this.repeatUse(option) : [];
    // A repeatable option stores its values again on each use, because another
    // option may have taken one of its names since the last use.
    const names = option.name;
    if (typeof names === "string") {
      this.values.set(names, values);
    } else {
      for (let i = 0; i < names.length; i++) {
        this.values.set(names[i], values);
      }
    }
    // An option that shares a name with another one is read by its ref, which
    // no other option sets.
    if (option.ref !== undefined) {
      this.values.set(option.ref, values);
    }
    // Each use of a repeatable option without arguments adds an empty string,
    // so its values count the uses.
    if (option.isRepeatable && !option.args) {
      values.push("");
    }
    return values;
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
   * Count a use of the repeatable `option`, and return the values its uses
   * share. It's a method of its own so that a cold parse of a line without a
   * repeatable option doesn't compile it.
   */
  private repeatUse(option: Option): string[] {
    const key = optionKey(option);
    const repeated = (this.repeated ??= new Map());
    let uses = repeated.get(key);
    if (!uses) {
      uses = { values: [], count: 0 };
      repeated.set(key, uses);
    }
    uses.count += 1;
    return uses.values;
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
    for (const option of scope.local.concat(scope.persistent)) {
      if (!option.isRequired) {
        continue;
      }
      let name: string | undefined;
      for (const each of asArray(option.name)) {
        if (!this.values.has(each)) {
          name = each;
          break;
        }
      }
      if (name !== undefined) {
        const definedAt = option.isPersistent ? definerIndex(scope, option) : scope.path.length - 1;
        (problems ??= []).push(new Problem(contextAt(scope, entered[definedAt]), missingOption(name)));
      }
    }
    return problems;
  }

  /** The options in effect at the command `scope` is for that have a parser and weren't used. */
  unusedWithParse(scope: CommandScope): Option[] {
    const unused: Option[] = [];
    for (const option of scope.local.concat(scope.persistent)) {
      if (hasParse(option.args) && !this.has(option)) {
        unused.push(option);
      }
    }
    return unused;
  }

  /**
   * The options used, as an action asks about them. `scope` is for the
   * selected command, which decides the option each unused name refers to.
   * `defaults` is what the defaults of the unused options parsed to, if an
   * argument's parser ran. Each function is a property of the object, so an
   * action can take one off it and call it alone. A cold parse only makes the
   * object, and each function compiles the first time it's called.
   */
  reader(scope: CommandScope, defaults: Map<Option, unknown[]> | null): OptionArgs<unknown> {
    const options = this.values;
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

/** The index on the path of `scope` of the command that defines the persistent `option`. */
function definerIndex(scope: CommandScope, option: Option): number {
  const path = scope.path;
  for (let i = path.length - 2; i >= 0; i--) {
    if (asArray(path[i].options).includes(option)) {
      return i;
    }
  }
  return path.length - 1;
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
 * by name or by ref, when no option of that name was used: what `parsed` has
 * for it, or else its defaults as written. See {@link unusedDefaults}.
 */
function unusedValues(
  scope: CommandScope,
  name: string,
  parsed: Map<Option, unknown[]> | null,
): unknown[] | undefined {
  const option = scope.resolve(name) ?? scope.withRef(name);
  return option ? (parsed?.get(option) ?? unusedDefaults(option)) : undefined;
}
