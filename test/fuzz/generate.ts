// Random specs and command lines for the fuzz tests. Everything comes from one
// seeded generator, so a seed and case number reproduce a failure exactly.

import type { Action, Arg, Option, Spec, Subcommand } from "../../src/types.js";
import { asArray } from "../../src/util.js";

export interface Random {
  next(): number;
  int(n: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** A small, fast seeded generator (mulberry32). */
export function random(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return {
    next,
    int,
    chance: (p) => next() < p,
    pick: (items) => items[int(items.length)],
  };
}

// Names overlap on purpose: short and long options that share characters,
// subcommand names that are prefixes of each other or look like options, and
// odd ones like "-", "+", "" and "--".
export const OPTION_NAMES = [
  "-a",
  "-b",
  "-c",
  "-v",
  "-o",
  "--foo",
  "--bar",
  "--f",
  "--foo-bar",
  "-",
  "+",
  "+x",
  "+a",
  "/x",
  "x",
  "build",
  "-5",
  "--",
];
const SUBCOMMAND_NAMES = [
  "build",
  "b",
  "bu",
  "bun",
  "run",
  "r",
  "rm",
  "remove",
  "x",
  "",
  "-a",
  "--foo",
  "val",
];
const SEPARATORS = ["=", ":", "==", ["=", ":"], [":", "="], ["=", "=="], ["==", "="], []] as const;
const VALUES = ["1", "", "a=b", "-a", "b"];
const LOOSE_WORDS = [
  "--",
  "",
  "-",
  "+",
  "x",
  "val",
  "-5",
  "--unknown",
  "-z",
  "-az",
  "-ab",
  "-abc",
  "-oval",
  "-o=val",
  "-o:val",
  "-a=",
  "+xa",
  "+5",
  "--foo=1",
  "--foo:1",
  "--foo==1",
  "--foo=a:b",
  "--foo:a=b",
  "--bar=",
  "/x",
  "/x=1",
  "x=1",
  "build=1",
  "---",
  "-=",
  "=",
  ":",
];

export interface GenerateOptions {
  /** Include empty strings in `optionArgSeparators`, which spec validation rejects. */
  emptySeparators?: boolean;
  /**
   * Give some arguments a `default`. The defaults come from a random generator
   * of their own, so the spec is otherwise the same as without them.
   */
  defaults?: boolean;
  /**
   * Make some subcommands hidden. Like defaults, these come from a random
   * generator of their own, so the spec is otherwise the same as without them.
   */
  hiddenSubcommands?: boolean;
  /**
   * Add what only help shows: descriptions, argument names, hidden options and
   * a help option. Like defaults, these come from a random generator of their
   * own, so the spec is otherwise the same as without them.
   */
  help?: boolean;
  /**
   * Reuse objects the way a spec written by hand does: list an option of a
   * command above again, the same object or a copy that repeats differently.
   * Like defaults, these come from a random generator of their own, so the
   * spec is otherwise the same as without them.
   */
  sharing?: boolean;
  /**
   * Only make specs the 8.0 spec checks would accept the names of: options
   * named with a dash that keep a name to themselves wherever they can be
   * used, and subcommands named without one. Command lines have no word
   * starting with '+', which 7.0 read as options.
   */
  shared8?: boolean;
  /**
   * With `shared8`, also have an option with an optional argument require a
   * separator, and make that its only argument, since 7.0 took the value as
   * the next word otherwise. Specs made this way read the same in 7.0 and
   * 8.0, so comparing the versions on them finds what changed that wasn't
   * meant to.
   */
  like7?: boolean;
}

// Odd values too, so a default that looks like an option or `--` can't change
// how anything else reads.
const DEFAULT_VALUES = ["d", "", "-v", "--", "build"];

// Descriptions that help lays out differently: several lines, an indented
// block after a leading newline, paragraphs, trailing spaces and a tab.
const DESCRIPTIONS = [
  "Short.",
  "",
  "Two lines,\nthe second one here.",
  "\n  Indented under a leading newline.\n    Indented more.\n  ",
  "\n  One indented line.\n",
  "First paragraph.\n\nSecond paragraph.",
  "Line one.\nLine two.\n\nNext paragraph.",
  "Trailing spaces   ",
  "Tab\tinside",
  "\n",
  "\nNo trailing newline",
  "\n    Indented more.\n  Less.\n",
];
const ARG_NAMES = ["v", "", "file", "a-much-longer-argument-name", "x"];
const HELP_OPTION = { name: ["-h", "--help"], description: "Print a help message", isPersistent: true };

// How often a subcommand is persistent in a 7.0 spec, which is drawn so that a
// spec is the same with or without it, how often one is hidden, and how often
// a command line starts with a walk down the spec.
const PERSISTENT_RATE = 0.2;
const HIDDEN_RATE = 0.15;
const WALK_RATE = 0.25;

/** Create a generator of random specs and command lines from one seed. */
export function generator(seed: number, options: GenerateOptions = {}) {
  const r = random(seed);
  const defaults = random(seed ^ 0x5eed);
  const kinds = random(seed ^ 0x5ab5);
  const extras = random(seed ^ 0x4e1b);
  const sharing = random(seed ^ 0x54a2);
  /**
   * A description, sometimes with a last line of a random length, so a
   * default lands on either side of the 68-character limit.
   */
  const description = (): string => {
    if (extras.chance(0.3)) {
      return `${extras.pick(["", "Above.\n"])}${"Word ".repeat(1 + extras.int(15)).trimEnd()}`;
    }
    return extras.pick(DESCRIPTIONS);
  };
  /** Copy `item` with a description, at `rate`, or return it unchanged if `help` is off. */
  const describe = <T extends object>(item: T, rate: number): T =>
    options.help && extras.chance(rate) ? { ...item, description: description() } : item;
  let actionCount = 0;

  const action = (): Action => {
    const id = actionCount++;
    return Object.defineProperty(() => {}, "name", { value: `action${id}` });
  };

  const args = (): Arg | Arg[] | undefined => {
    const one = (): Arg =>
      describe(
        {
          name: options.help ? extras.pick(ARG_NAMES) : "v",
          ...(r.chance(0.3) ? { isOptional: true } : {}),
          ...(r.chance(0.25) ? { isVariadic: true } : {}),
          ...(options.defaults && defaults.chance(0.5) ? { default: defaults.pick(DEFAULT_VALUES) } : {}),
        },
        0.3,
      );
    const kind = r.int(6);
    if (kind < 2) {
      return undefined;
    }
    if (kind < 4) {
      return one();
    }
    return Array.from({ length: 1 + r.int(3) }, one);
  };

  // Both draws happen whichever options are on, so turning one on doesn't
  // change which subcommands the other picks.
  const subcommandKind = () => {
    kinds.chance(PERSISTENT_RATE);
    const hidden = kinds.chance(HIDDEN_RATE);
    return options.hiddenSubcommands && hidden ? { hidden: true } : {};
  };

  const names = (pool: readonly string[]) =>
    r.chance(0.3) ? Array.from({ length: 2 + r.int(2) }, () => r.pick(pool)) : r.pick(pool);

  const option = (): Option => {
    const o: Record<string, unknown> = { name: names(OPTION_NAMES) };
    const a = args();
    if (a) {
      o.args = a;
    }
    if (r.chance(0.25)) {
      o.isRepeatable = r.chance(0.5) ? true : 1 + r.int(3);
    }
    if (r.chance(0.15)) {
      o.requiresSeparator = r.chance(0.5) ? true : r.pick(["=", ":", "=="]);
    }
    if (r.chance(0.3)) {
      o.isPersistent = true;
    }
    if (r.chance(0.1)) {
      o.isRequired = true;
    }
    if (r.chance(0.1)) {
      o.dependsOn = [r.pick(OPTION_NAMES)];
    }
    if (r.chance(0.1)) {
      o.exclusiveOn = [r.pick(OPTION_NAMES)];
    }
    if (r.chance(0.15)) {
      o.action = action();
    }
    if (options.help && extras.chance(0.15)) {
      o.hidden = true;
    }
    return describe(o, 0.7) as unknown as Option;
  };

  const command = (depth: number): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    if (r.chance(0.85)) {
      c.options = Array.from({ length: r.int(6) }, option);
    }
    if (options.help && extras.chance(0.2)) {
      c.options = [...((c.options as Option[] | undefined) ?? []), HELP_OPTION];
    }
    if (options.help && extras.chance(0.7)) {
      c.description = description();
    }
    const a = args();
    if (a) {
      c.args = a;
    }
    if (r.chance(0.3)) {
      c.action = action();
    }
    // Where 7.0 drew `requiresSubcommand`.
    r.chance(0.15);
    if (r.chance(0.5)) {
      const d: Record<string, unknown> = {};
      if (r.chance(0.4)) {
        d.optionArgSeparators = r.pick(SEPARATORS);
        if (options.emptySeparators && r.chance(0.2)) {
          d.optionArgSeparators = r.pick(["", ["", "="], ["=", ""]]);
        }
      }
      if (r.chance(0.4)) {
        d.subcommandsMatchUniquePrefix = r.chance(0.7);
      }
      if (r.chance(0.3)) {
        d.optionsMustPrecedeArguments = r.chance(0.6);
      }
      if (r.chance(0.3)) {
        d.flagsArePosixNoncompliant = r.chance(0.5);
      }
      c.parserDirectives = d;
    }
    if (depth < 3 && r.chance(0.6)) {
      c.subcommands = Array.from({ length: 1 + r.int(4) }, () => ({
        name: names(SUBCOMMAND_NAMES),
        ...subcommandKind(),
        ...command(depth + 1),
      }));
    }
    return c;
  };

  /**
   * Reuse objects in `c` and below it, where `above` are the commands from
   * the root to `c`'s parent. See {@link GenerateOptions.sharing}.
   */
  const share = (c: Spec | Subcommand, above: (Spec | Subcommand)[], visited: Set<Spec | Subcommand>) => {
    if (visited.has(c)) {
      return;
    }
    visited.add(c);
    const command = c as { options?: Option[]; subcommands?: Subcommand[] };
    const options = above.flatMap((a) => a.options ?? []);
    if (options.length > 0 && sharing.chance(0.3)) {
      // The same object, or a copy with the same names that repeats differently.
      const option = sharing.pick(options);
      const repeats: Option["isRepeatable"][] = [undefined, true, 1 + sharing.int(3)];
      const copy: Option = { ...option, isRepeatable: sharing.pick(repeats) };
      command.options = [...(command.options ?? []), sharing.chance(0.5) ? option : copy];
    }
    for (const sub of command.subcommands ?? []) {
      share(sub, [...above, c], visited);
    }
  };

  const spec = (): Spec => {
    const s = { name: "fuzz", ...command(0) } as Spec;
    if (options.sharing) {
      share(s, [], new Set());
    }
    if (options.shared8) {
      shared8(s, [], options);
    }
    return s;
  };

  /** The exact names of a few nested subcommands from the top of `s`, so a line gets below them. */
  const walk = (s: Spec): string[] => {
    const names: string[] = [];
    let command: Spec | Subcommand = s;
    while (command.subcommands && kinds.chance(0.8)) {
      command = kinds.pick(command.subcommands);
      names.push(kinds.pick(asArray(command.name)));
    }
    return names;
  };

  /** A command line for `s`, mostly made of names from the spec itself. */
  const input = (s: Spec): string[] => {
    const optionNames: string[] = [];
    const subcommandNames: string[] = [];
    const collect = (c: Spec | Subcommand) => {
      for (const o of c.options ?? []) {
        optionNames.push(...[o.name].flat());
      }
      for (const sub of c.subcommands ?? []) {
        subcommandNames.push(...[sub.name].flat());
        collect(sub);
      }
    };
    collect(s);

    const word = (): string => {
      if (r.chance(0.5) && (optionNames.length || subcommandNames.length)) {
        const kind = r.int(6);
        if (subcommandNames.length && kind < 2) {
          return r.pick(subcommandNames);
        }
        if (subcommandNames.length && kind < 3) {
          const name = r.pick(subcommandNames);
          return name.slice(0, 1 + r.int(Math.max(1, name.length)));
        }
        if (optionNames.length && kind < 5) {
          return r.pick(optionNames);
        }
        if (optionNames.length) {
          return r.pick(optionNames) + r.pick(["=", ":", "==", ""]) + r.pick(VALUES);
        }
      }
      const kind = r.int(10);
      if (kind < 3) {
        return r.pick(LOOSE_WORDS);
      }
      if (kind < 5) {
        return r.pick(SUBCOMMAND_NAMES);
      }
      if (kind < 6) {
        const name = r.pick(SUBCOMMAND_NAMES);
        return name.slice(0, Math.max(0, name.length - 1 - r.int(2)));
      }
      if (kind < 8) {
        return r.pick(OPTION_NAMES);
      }
      if (kind < 9) {
        return r.pick(OPTION_NAMES) + r.pick(["=", ":", "==", ""]) + r.pick(VALUES.slice(0, 4));
      }
      const chars = ["a", "b", "c", "v", "o", "5", "=", "x", "z"];
      return r.pick(["-", "+"]) + Array.from({ length: 1 + r.int(3) }, () => r.pick(chars)).join("");
    };

    let words = Array.from({ length: r.int(7) }, word);
    if (options.shared8) {
      // 7.0 read a word starting with '+' as options.
      words = words.map((each) => (each.startsWith("+") ? each.slice(1) : each));
    }
    return kinds.chance(WALK_RATE) ? [...walk(s), ...words] : words;
  };

  return { spec, input, random: r };
}

/**
 * Make a failing case smaller. Tries removing tokens, array items and object
 * keys (except `name`) one at a time, keeping any change that still fails,
 * until nothing more can go. `fails` can answer with a promise.
 */
export async function shrink(
  spec: Spec,
  input: string[],
  fails: (spec: Spec, input: string[]) => boolean | Promise<boolean>,
): Promise<{ spec: Spec; input: string[] }> {
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < input.length; i++) {
      const smaller = without(input, i);
      if (await fails(spec, smaller)) {
        input = smaller;
        changed = true;
        i--;
      }
    }
    for (const smaller of smallerValues(spec)) {
      if (await fails(smaller as Spec, input)) {
        spec = smaller as Spec;
        changed = true;
        break;
      }
    }
  }
  return { spec, input };
}

/** Every copy of `value` with one array item or object key removed, at any depth. */
function* smallerValues(value: unknown): Generator<unknown> {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      yield without(value, i);
    }
    for (let i = 0; i < value.length; i++) {
      for (const item of smallerValues(value[i])) {
        yield replaced(value, i, item);
      }
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key === "name") {
      continue;
    }
    const { [key]: _, ...rest } = record;
    yield rest;
  }
  for (const key of Object.keys(record)) {
    for (const item of smallerValues(record[key])) {
      yield { ...record, [key]: item };
    }
  }
}

function without<T>(items: readonly T[], i: number): T[] {
  return [...items.slice(0, i), ...items.slice(i + 1)];
}

function replaced<T>(items: readonly T[], i: number, item: T): T[] {
  const copy = items.slice();
  copy[i] = item;
  return copy;
}

/** Show a spec as JSON, with actions by name and Infinity spelled out. */
export function showSpec(spec: Spec): string {
  return JSON.stringify(spec, (_, v: unknown) => {
    if (typeof v === "function") {
      return `<${v.name}>`;
    }
    return v === Infinity ? "Infinity" : v;
  });
}

/**
 * Make `c` and below it, in place, a spec of the shape `shared8` asks for,
 * where `above` are the commands from the root to `c`'s parent. See
 * {@link GenerateOptions.shared8}. Making a spec that has the shape again
 * changes nothing, so a test that shrinks one can keep each smaller spec in
 * the shape.
 */
export function shared8(
  c: Spec | Subcommand,
  above: (Spec | Subcommand)[],
  options: Pick<GenerateOptions, "like7">,
): void {
  const command = c as { options?: Option[]; subcommands?: Subcommand[] };
  // Every name of an option above, persistent or not, since 7.0 kept the
  // values of every option on a line under their names.
  const taken = new Set(above.flatMap((a) => (a.options ?? []).flatMap((o) => asArray(o.name))));
  const own = new Set<string>();
  const kept: Option[] = [];
  for (const option of command.options ?? []) {
    const names = asArray(option.name).filter(
      (name) =>
        name.length > 1 && name.startsWith("-") && name !== "--" && !taken.has(name) && !own.has(name),
    );
    if (names.length === 0) {
      continue;
    }
    names.forEach((name) => own.add(name));
    const o = option as Option & Record<string, unknown>;
    o.name = (names.length === 1 ? names[0] : [...new Set(names)]) as Option["name"];
    // A value of an optional argument is attached in 8.0, and in 7.0 too
    // where the option requires a separator. Then it's the only argument.
    const args = asArray(o.args);
    const optional = args.findIndex((arg) => arg.isOptional && !arg.isVariadic);
    if (options.like7 && optional !== -1) {
      o.args = args[optional];
      o.requiresSeparator ??= true;
    }
    kept.push(o);
  }
  if (command.options) {
    command.options = kept;
  }
  for (const sub of command.subcommands ?? []) {
    const names = asArray(sub.name).filter((name) => !name.startsWith("-"));
    (sub as { name: unknown }).name = names.length > 1 ? names : (names[0] ?? "sub");
    shared8(sub, [...above, c], options);
  }
}
