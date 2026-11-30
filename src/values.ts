/**
 * Runs each argument's parser on a command line the command-line parser has
 * accepted. It's a module of its own, and the command-line parser only calls
 * it for a command line with an argument's parser to run, so a spec without
 * one never compiles it.
 *
 * @module
 */

import type { Arg, StandardResult, StandardSchemaV1 } from "./types.js";
import { invalidValue, ParseError } from "./errors.js";
import { describeParser } from "./description.js";
import type { ErrorContext, Problem } from "./errors.js";
import { argAt, argName } from "./args.js";
import type { ArgList } from "./args.js";
import { describeThrown } from "./util.js";

/**
 * Values for an argument list: a command's positional arguments, one use of
 * an option, or the defaults of an option that wasn't used. They're
 * `values[from]` up to `values[end]`: the typed ones first, then the
 * defaults. {@link parseValues} puts what each value parses to in its place.
 */
export interface ValueList {
  args: ArgList;
  /**
   * The option the values are for, as messages write it: the name the line
   * used it by, or every name of an option that wasn't used, like
   * `-v/--verbose`. Null for positional arguments.
   */
  name: string | null;
  values: unknown[];
  from: number;
  end: number;
  /** How many of the values were typed. */
  typed: number;
  /**
   * The index of the word each typed value is in, for positional arguments.
   * The values of an option's use are the words after its own, or the one
   * value attached to it.
   */
  words?: readonly number[];
  /** The index of the word of the option's use. */
  word: number;
  /** Where a value attached to the option starts in its word, or -1. */
  start: number;
}

/** A value its parser rejected, with what that parser said about the value. */
export class Rejected {
  constructor(readonly reason: string) {}
}

/** One value to parse: `list.values[list.from + index]`, which is for `arg`. What it parses to goes in its place. */
interface Job {
  arg: Arg & { parse: StandardSchemaV1 };
  list: ValueList;
  index: number;
}

function readResult(result: StandardResult<unknown>): unknown {
  if (result.issues) {
    const reasons: string[] = [];
    for (const issue of result.issues) {
      reasons.push(issue.message);
    }
    return new Rejected(reasons.join("; "));
  }
  return result.value;
}

/**
 * What `schema` gives for `raw`: the value, or a `Rejected`. A schema reports
 * a value it rejects as issues, so one that throws has a bug, and its message
 * is shown as the reason all the same.
 */
export async function apply(schema: StandardSchemaV1, raw: string): Promise<unknown> {
  try {
    return readResult(await schema["~standard"].validate(raw));
  } catch (thrown) {
    return new Rejected(describeThrown(thrown));
  }
}

/** Add a job for each of the values in `list` whose argument has a parser. */
function addJobs(jobs: Job[], list: ValueList): void {
  for (let index = 0; index < list.end - list.from; index++) {
    const arg = argAt(list.args, index);
    if (arg?.parse !== undefined) {
      jobs.push({ arg: arg as Job["arg"], list, index });
    }
  }
}

/** The index of the word the typed value at `index` of `list` is in. */
function wordOf(list: ValueList, index: number): number {
  if (list.words !== undefined) {
    return list.words[index];
  }
  return list.start === -1 ? list.word + 1 + index : list.word;
}

/** The problem with the value of `job`, which its parser rejected for `reason`. */
function rejection({ arg, list, index }: Job, reason: string, context: ErrorContext): Problem {
  const typed = index < list.typed;
  const attached = typed && list.words === undefined && list.start !== -1;
  return invalidValue(
    list.values[list.from + index] as string,
    targetOf(list.name, list.args, arg, index),
    reason,
    !typed,
    { ...context, token: typed ? wordOf(list, index) : undefined, start: attached ? list.start : undefined },
    describeParser(arg)?.choices,
  );
}

/**
 * What a value of `arg`, the argument at `index` of `args`, is for, as the
 * user would write it: `<name>` for a positional argument, or the option's
 * name, which `option` is otherwise.
 */
function targetOf(option: string | null, args: ArgList, arg: Arg, index: number): string {
  if (option === null) {
    return `<${argName(arg)}>`;
  }
  // An option with several arguments says which one the value is for.
  if (Array.isArray(args) && args.length > 1) {
    return `${option} <${argName(arg, `argument ${index + 1}`)}>`;
  }
  return option;
}

/**
 * Run each argument's parser on the values of each of `lists`, and put what
 * each value parsed to in its place. Rejects with every problem together:
 * `problems`, the ones the command-line parser found, then each value its
 * parser rejected, in the order of `lists`.
 */
export async function parseValues(
  context: ErrorContext,
  problems: Problem[] | null,
  lists: readonly ValueList[],
): Promise<void> {
  const jobs: Job[] = [];
  for (const list of lists) {
    addJobs(jobs, list);
  }
  const results = await Promise.all(
    jobs.map((job) => apply(job.arg.parse, job.list.values[job.list.from + job.index] as string)),
  );
  // In the order of the lists, whichever parser settled first.
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const result = results[i];
    if (result instanceof Rejected) {
      (problems ??= []).push(rejection(job, result.reason, context));
    } else {
      job.list.values[job.list.from + job.index] = result;
    }
  }
  if (problems) {
    throw new ParseError(problems);
  }
}
