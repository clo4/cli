/**
 * `spec` and `command`: the same plain objects as `Spec` and `Subcommand`,
 * with each command's action typed from the command's own `args` and
 * `options`.
 *
 * Both functions return their argument. Everything else here is types.
 *
 * @module
 */

import type { ActionInit, Spec, StandardSchemaV1, Subcommand } from "./types.js";

type Result = Promise<number | void> | number | void;

/** A value in a list, or the value itself where the schema allows either. */
type Element<T> = T extends readonly (infer E)[] ? E : T;

type AsArray<T> = T extends readonly unknown[] ? T : T extends undefined ? [] : [T];

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

/**
 * Whether the fields that decide how many values an argument takes might be
 * set without the type saying so. That's the case for an argument typed `Arg`,
 * or spread from one, where each field is `true | undefined`.
 */
type Unsure<A> = A extends unknown
  ? undefined extends A[keyof A & ("isOptional" | "isVariadic" | "default")]
    ? true
    : never
  : never;

/** What the schema `P` gives. */
type Parsed<P> = P extends { readonly "~standard": { readonly types?: infer T } }
  ? NonNullable<T> extends { readonly output: infer O }
    ? O
    : unknown
  : unknown;

/**
 * What argument `H` gives an action: a string, or what its parser gives. An
 * argument typed `Arg` might have a parser without its type saying what it
 * gives. Its value is read as a string, like any value outside a spec, and
 * the action says otherwise when it reads it: `options.get<number>(name)`.
 */
type Out<H> = H extends { parse: infer P } ? ([P] extends [undefined] ? string : Parsed<P>) : string;

/** The arguments of the options in `O`, as a union. */
type OptionArgsOf<O> = O extends { args?: infer A } ? Element<NonNullable<A>> : never;

/**
 * The positional arguments a command's action receives. `Defaults` is whether
 * every optional argument so far has a default. The parser adds defaults up to
 * the first optional argument without one, so an argument after that can be
 * missing even if it has a default of its own.
 *
 * An argument that can be missing gives two tuples, one without it and one
 * with it. A single tuple with an optional element, `[string, string?]`,
 * would say the element can be `undefined`, and TypeScript then refuses to
 * pass the arguments to anything that takes `string[]`.
 */
type Positionals<A, Defaults extends boolean = true> = A extends readonly [infer H, ...infer R]
  ? H extends { isVariadic: true }
    ? H extends { isOptional: true }
      ? Out<H>[]
      : [Out<H>, ...Out<H>[]]
    : H extends { isOptional: true }
      ? H extends { default: string }
        ? Defaults extends true
          ? [Out<H>, ...Positionals<R, true>]
          : [] | [Out<H>, ...Positionals<R, false>]
        : [] | [Out<H>, ...Positionals<R, false>]
      : [Out<H>, ...Positionals<R, Defaults>]
  : A extends readonly []
    ? []
    : Out<Element<A>>[];

/** The `args` of the action of command `Y`. */
type ArgsOf<Y> = Y extends { args: infer A }
  ? [Unsure<Element<A>>] extends [never]
    ? Positionals<AsArray<A>>
    : Out<Element<A>>[]
  : [];

/** The options command `Y` defines, as a union. */
type OptionsOf<Y> = Y extends { options: infer O } ? Element<O> : never;

/**
 * The options of `O` that descendants inherit. An option typed `Option` might
 * be persistent without its type saying so, and counts.
 */
type Persistent<O> = O extends { isPersistent: true }
  ? O
  : O extends { isPersistent?: infer P }
    ? unknown extends P
      ? never
      : undefined extends P
        ? O
        : never
    : never;

/** The names of the options in `O`. */
type NamesOf<O> = O extends { name: infer N } ? (N extends readonly string[] ? N[number] : N) : never;

/**
 * What the options in `O` can be read by: their names.
 *
 * This and the other types an editor shows are written as conditional types.
 * TypeScript shows the result of a conditional type, and shows any other
 * alias by its name and arguments, which here would be every option's
 * definition.
 */
type KeysOf<O> = O extends unknown ? NamesOf<O> : never;

/** `N` without `string`, which is the name of an option whose names aren't written out in the spec. */
type Written<N> = N extends unknown ? (string extends N ? never : N) : never;

/**
 * `N`, as what a caller can pass. Where every option in scope has its names
 * written out, only those names. An option typed `Option` could have any name,
 * so with one in scope any string is accepted, and the written names are still
 * suggested.
 */
type OneOf<N> = string extends N ? Written<N> | (string & {}) : N;

/** A name to read an option in `O` by. */
type Name<O> = OneOf<KeysOf<O>>;

/** The options in `O` that take a value. An option typed `Option` might. */
type Valued<O> = O extends { args: object } ? O : string extends NamesOf<O> ? O : never;

/** A name to read the value of an option in `O` by. A flag has no value to read. */
type ValueName<O> = OneOf<KeysOf<Valued<O>>>;

/** A name of an option in `O`, for another option to refer to it by. */
type Referred<O> = OneOf<NamesOf<O>>;

type Named<O, K> = O extends unknown ? (K extends Written<KeysOf<O>> ? O : never) : never;

/** What `get` returns for option `O`. */
type Get<O> = O extends { args: infer A }
  ? AsArray<A> extends readonly [infer H, ...unknown[]]
    ? H extends { isOptional: true }
      ? Out<H> | undefined
      : H extends { default: string }
        ? Out<H>
        : O extends { isRequired: true }
          ? Out<H>
          : Out<H> | undefined
    : Out<Element<A>> | undefined
  : undefined;

type Required<A> = A extends readonly [infer H, ...infer R]
  ? H extends { isOptional: true } | { isVariadic: true }
    ? never
    : [Out<H>, ...Required<R>]
  : A extends readonly []
    ? []
    : never;

type EveryDefault<A> = A extends readonly [infer H, ...infer R]
  ? H extends { default: string }
    ? EveryDefault<R>
    : false
  : true;

/**
 * What `all` returns for option `O`: one value for each argument where all of
 * them are required and the option must have been used or every argument has
 * a default, and a list otherwise.
 */
type All<O> = O extends { isRepeatable: true | number }
  ? Out<OptionArgsOf<O>>[]
  : O extends { args: infer A }
    ? [Unsure<Element<A>>] extends [never]
      ? [Required<AsArray<A>>] extends [never]
        ? Out<Element<A>>[]
        : O extends { isRequired: true }
          ? Required<AsArray<A>>
          : EveryDefault<AsArray<A>> extends true
            ? Required<AsArray<A>>
            : Out<Element<A>>[]
      : Out<Element<A>>[]
    : string[];

/**
 * The options an action can read. Its type arguments are worked out from the
 * options before they get here, so that an editor shows the names and what
 * each one gives, and not every option's definition.
 *
 * - `Name`: what any option can be read by.
 * - `ValueName`: what an option with a value can be read by.
 * - `Value`: what `get` returns, for each of those.
 * - `Values`: what `all` returns, for each of those.
 * - `Other`: what a value is, for an option whose names aren't written out in
 *   the spec.
 */
interface OptionReader<Name, ValueName, Value, Values, Other = string> {
  /** Every argument supplied to an option, or the defaults of its arguments if it wasn't supplied. */
  all<K extends Name>(name: WithValue<K, ValueName>): K extends keyof Values ? Values[K] : Other[];

  /**
   * `all`, with the type of the result written at the call. An action has
   * no use for this one. It's here so that these options fit `OptionArgs`,
   * whose reader says what a value is.
   */
  all<K extends Name, Read>(name: WithValue<K, ValueName>): Read;

  /** The first argument supplied to an option, or the default of its first argument if it wasn't supplied. */
  get<K extends Name>(name: WithValue<K, ValueName>): K extends keyof Value ? Value[K] : Other | undefined;

  /** `get`, with the type of the result written at the call. See the second `all`. */
  get<K extends Name, Read>(name: WithValue<K, ValueName>): Read;

  /** Whether an option was supplied. Defaults don't count. */
  has(name: Name): boolean;

  /** How many values an option has, or how many times a repeatable flag was used. A use without values counts 1. */
  count(name: Name): number;
}

/** Whether `T` is more than one type. */
type IsUnion<T, Whole = T> = T extends unknown ? ([Whole] extends [T] ? false : true) : never;

/**
 * The argument of `get` and `all` for the name `K`. A name of an option with
 * a value is itself. A name of a flag is a message that says so. Anything
 * else, like a misspelling, leaves `K` as every name there is, and the
 * argument is then any name with a value, which is what TypeScript lists in
 * its error and an editor suggests.
 *
 * The message is joined to `K` so that it's still a kind of string. The
 * typed options are then accepted wherever `OptionArgs` is asked for.
 */
type WithValue<K, ValueName> = [K] extends [ValueName]
  ? K
  : IsUnion<K> extends true
    ? ValueName
    : K & Invalid<`'${K & string}' takes no value. Use has() or count() to read it.`>;

/** The options a command's action can read: the command's own, and the persistent ones above it. */
type OptionsFor<O> = [O] extends [never]
  ? OptionReader<never, never, unknown, unknown>
  : OptionReader<
      Name<O>,
      ValueName<O>,
      { [K in Extract<Written<KeysOf<Valued<O>>>, string>]: Get<Named<O, K>> },
      { [K in Extract<Written<KeysOf<Valued<O>>>, string>]: All<Named<O, K>> },
      Other<Out<OptionArgsOf<Unwritten<O>>>>
    >;

/** The options in `O` whose names aren't written out in the spec, like one typed `Option`. */
type Unwritten<O> = O extends unknown ? (string extends NamesOf<O> ? O : never) : never;

/** `V`, or a string where there's no option for `V` to be the value of. */
type Other<V> = [V] extends [never] ? string : V;

/**
 * What an action receives: `ActionInit`, with the positional arguments as
 * `Args` and the options as `Options`.
 */
interface Init<Args, Options> extends Omit<ActionInit, "args" | "options"> {
  /** Positional arguments found for the selected command. */
  args: Args;

  /** Options found for this invocation. */
  options: Options;
}

/** What the action of command `Y` receives, below ancestors whose persistent options are `Inherited`. */
type InitFor<Y, Inherited> = Y extends unknown
  ? Init<ArgsOf<Y>, OptionsFor<OptionsOf<Y> | Inherited>>
  : never;

/*
 * TypeScript types a function with unannotated parameters after it has
 * inferred everything else, and it won't infer a value that holds one of
 * those functions. So `Tree` gives each value two readings. `Whole` reads a
 * value in one piece, which works when it holds no such function. The
 * recursion beside it reads the value key by key, or element by element,
 * which works when it does.
 *
 * Three rules keep that working and fast:
 *
 * - No conditional type sits between the root and a nested command, because
 *   TypeScript infers nothing through one. Conditional types only appear as
 *   type arguments and as members of an intersection.
 * - A list is never required to match two tuple types at once. Requiring
 *   that made the check take time in the square of the number of commands.
 * - A command in a list is never read whole, for the same reason.
 */

/**
 * `S` is the schema type for a place in the spec: `Spec`, `Subcommand`,
 * `Option`, `Arg` and so on. A command is a schema with subcommands, and an
 * option is any other schema with an action.
 */
type IsCommand<S> = "subcommands" extends keyof S ? true : false;
type IsOption<S> = "action" extends keyof S ? true : false;

type IsObject<E> = [E] extends [(...args: never[]) => unknown] ? false : [E] extends [object] ? true : false;

/** The schema of the values under key `K`, where they're objects that `Tree` reads one by one. */
type Child<S, K> = K extends keyof S
  ? IsObject<Element<NonNullable<S[K]>>> extends true
    ? Element<NonNullable<S[K]>>
    : never
  : never;

/** The typed action of command `Y`. */
type Typed<Y, Inherited> = { action?: (init: InitFor<Y, Inherited>) => Result };

/**
 * The action of a command whose action was written for any command, against
 * `ActionInit<unknown>`. One written against `ActionInit` reads strings, and
 * has to fit the typed action, which it doesn't where an argument's parser gives
 * something else.
 */
type Loose = { action?: (init: ActionInit<unknown>) => Result };

/**
 * The options an option's action can read: the ones in `O`, by name. Each
 * value is as loose as `OptionArgs` gives it, because an option's action
 * runs without the checks for required options and without any argument's parser.
 */
type OptionsIn<O> = [O] extends [never]
  ? OptionReader<never, never, unknown, unknown>
  : OptionReader<Name<O>, ValueName<O>, unknown, unknown>;

/**
 * The action of an option on a command that can read the options in `Scope`.
 * `Tree` gives an option that scope as what it inherits. An option's action runs in place of the command's, without the
 * checks for argument counts, so `args` is a list of any length. The option
 * names are the same either way, so they're still checked.
 */
type OfOption<Y, Scope> = {
  action?: (init: Init<string[], OptionsIn<Scope>>) => Result;
} & Refers<Y, Scope, "dependsOn"> &
  Refers<Y, Scope, "exclusiveOn">;

/**
 * Field `K` of option `Y`, which lists other options by name, as names of
 * options the command can use. An option typed `Option` lists plain strings,
 * and isn't checked.
 */
type Refers<Y, Scope, K extends "dependsOn" | "exclusiveOn"> = Y extends { [P in K]: readonly (infer N)[] }
  ? string extends N
    ? unknown
    : { [P in K]?: readonly Referred<Scope>[] }
  : unknown;

type Action<Y, Inherited, S> =
  IsCommand<S> extends true
    ? Y extends { action?: infer F }
      ? unknown extends F
        ? Typed<Y, Inherited>
        : NonNullable<F> extends (init: ActionInit<unknown>) => Result
          ? Loose
          : Typed<Y, Inherited>
      : Typed<Y, Inherited>
    : IsOption<S> extends true
      ? OfOption<Y, Inherited>
      : unknown;

/**
 * What each field of `S` has to be. A field that `Tree` reads one by one is
 * left open, unless nothing of it could be inferred. Then the schema type
 * gives its callbacks their parameter types.
 *
 * Any other field has its schema type, but only where the value doesn't
 * already fit it. Requiring the schema type of a value that fits would add
 * nothing, and it stops TypeScript reading a list that starts with a spread,
 * like `suggestions: [...names, "all"]`, as the tuple it inferred for it.
 */
type Fields<Y, S> = {
  [K in keyof S]: K extends "action" | "parse"
    ? unknown
    : K extends keyof Y
      ? [Child<S, K>] extends [never]
        ? Y[K] extends S[K]
          ? unknown
          : Y[K] extends Primitive
            ? Expected<NonNullable<S[K]>>
            : S[K]
        : unknown extends Y[K]
          ? S[K]
          : unknown
      : [Child<S, K>] extends [never]
        ? S[K]
        : unknown;
};

/**
 * What a plain value of the wrong type has to be, so that TypeScript names
 * the type it should have had. Requiring `T` itself of a value like `"yes"`
 * leaves it nothing it could be, and TypeScript then reports every other
 * field of the object too.
 */
interface Expected<T> {
  readonly [problem]: T;
}

declare const problem: unique symbol;

/**
 * What a value with something wrong with it has to be, so that it never
 * fits. TypeScript names this type in the error, and `Problem` is the
 * message. It's an object type and not `never`, because a field that can
 * only be `never` makes TypeScript report every other field of the object
 * too.
 */
interface Invalid<Problem extends string> {
  readonly [problem]: Problem;
}

/** What schema `S` describes, for a message. */
type Described<S> =
  IsCommand<S> extends true
    ? "a command"
    : IsOption<S> extends true
      ? "an option"
      : "isVariadic" extends keyof S
        ? "an argument"
        : "custom" extends keyof S
          ? "a generator"
          : "optionArgSeparators" extends keyof S
            ? "parserDirectives"
            : "this object";

/**
 * A key the schema doesn't have. The root command has every field of a
 * subcommand except `loadSpec`.
 */
type Unknown<Y, S> = {
  [K in Exclude<keyof Y, keyof S>]: IsCommand<S> extends true
    ? K extends keyof Subcommand
      ? Invalid<`'${K & string}' isn't a field of the root command. Only a subcommand has one.`>
      : Invalid<`'${K & string}' isn't a field of a command. Check its spelling.`>
    : K extends "generators"
      ? Invalid<"'generators' isn't a field of an argument. Use 'suggest', a function that gets the line so far.">
      : Invalid<`'${K & string}' isn't a field of ${Described<S>}. Check its spelling.`>;
};

/**
 * A list the schema says is too short: an empty one where it wants at least
 * one element, like `options`, or a list of one where it wants the element
 * written without the list, like `args`. A list with a spread in it has no
 * known length, and passes.
 */
type TooShort<Y, S> = {
  [K in Extract<keyof Y, keyof S>]?: [Child<S, K>] extends [never]
    ? unknown
    : Y[K] extends readonly []
      ? [] extends NonNullable<S[K]>
        ? unknown
        : Invalid<`'${K & string}' is empty. Leave it out instead.`>
      : Y[K] extends readonly [unknown]
        ? [Child<S, K>] extends NonNullable<S[K]>
          ? unknown
          : Invalid<`'${K & string}' is a list of one. Write the one value without the list.`>
        : unknown;
};

/** What an object with schema `S` has to be, beyond what `Tree` reads its keys for. */
type Checked<Y, Inherited, S> = [S] extends [never]
  ? unknown
  : Action<Y, Inherited, S> & Fields<Y, S> & Unknown<Y, S> & TooShort<Y, S>;

/** `V` read in one piece, as an element or field of `X`. */
type Whole<X, V, S> = V extends object
  ? unknown
  : X extends readonly unknown[]
    ? IsCommand<S> extends true
      ? unknown
      : V
    : V;

/**
 * The options that the values under key `I` of `X` are given as inherited. A
 * command's subcommands inherit its persistent options. Its own `options` are
 * given every option the command can read, so that an option's action can
 * read them by name.
 */
type Passed<X, I, Inherited> = I extends "options"
  ? Inherited | OptionsOf<X>
  : Inherited | Persistent<OptionsOf<X>>;

/**
 * What an argument's parser with the type `V` has to be: a Standard Schema that takes a
 * string, or some strings, like a schema for one of a few words.
 */
type ParseAt<V> = V extends { readonly "~standard": { readonly types?: infer T } }
  ? NonNullable<T> extends { readonly input: infer In }
    ? string extends In
      ? unknown
      : [Extract<In, string>] extends [never]
        ? Invalid<"This schema doesn't take a string, and every value on a command line is one.">
        : unknown
    : unknown
  : StandardSchemaV1;

/**
 * `S` is the schema of `X`, or of the elements of `X` where it's a list.
 *
 * An argument's parser is read in one piece and no further. It can be a schema from
 * another library, which is a large object that has nothing to check.
 */
type Tree<X, Inherited, S> = {
  [I in keyof X]: I extends "parse"
    ? X[I] & ParseAt<X[I]>
    : // A function's own properties, like a mock's, aren't fields of the spec.
      [X[I]] extends [(...args: never[]) => unknown]
      ? X[I]
      : Whole<X, X[I], S> &
          Tree<X[I], Passed<X, I, Inherited>, X extends readonly unknown[] ? S : Child<S, I>>;
} & (X extends readonly unknown[] | Primitive ? unknown : Checked<X, Inherited, S>);

/**
 * Define a CLI from a root {@link Spec} and return the same object unchanged.
 *
 * Every CLI should include `help` in its root options and `completion` in its
 * root subcommands. `help` is inherited; define it only at the root.
 * Validate the definition with `testSpec` from `@clo4/cli/testing` in a test.
 * See `../dist/docs/guides/setting-up-a-project.md` in the installed package.
 *
 * @example
 * ```ts
 * import * as CLI from "@clo4/cli";
 *
 * const definition = CLI.spec({
 *   name: "demo",
 *   description: "A small CLI",
 *   options: [CLI.help],
 *   subcommands: [CLI.completion],
 *   action() {
 *     console.log("Hello");
 *   },
 * });
 *
 * CLI.run(definition);
 * ```
 *
 * Each command's `action` receives `args` and `options` typed from that
 * command, at any depth: the positional arguments as a tuple, and the names
 * of the command's own options and of the persistent options above it.
 *
 * @typeParam T - Inferred from the definition. Do not supply it explicitly.
 * @param spec - A root command definition. The internal `Tree` type checks its
 * fields and infers action inputs. It adds no runtime behavior.
 * @returns The original definition as a `Spec`.
 */
export function spec<const T>(spec: Tree<T, never, Spec>): Spec {
  return spec as unknown as Spec;
}

/**
 * Define a command outside the spec that uses it, to list among a command's
 * `subcommands` or for a `loadSpec` to return. Takes the same object as
 * `Subcommand` and returns it.
 *
 * Its actions are typed like the ones in {@link spec}, except that they can't
 * see the persistent options of the commands it is placed under.
 *
 * @typeParam T - Inferred from the definition. Do not supply it explicitly.
 * @param command - A subcommand definition. The internal `Tree` type checks its
 * fields and infers action inputs. It adds no runtime behavior.
 * @returns The original definition as a `Subcommand`.
 */
export function command<const T>(command: Tree<T, never, Subcommand>): Subcommand {
  return command as unknown as Subcommand;
}
