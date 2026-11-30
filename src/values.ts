/**
 * Runs each argument's parser on a command line the command-line parser has
 * accepted. The command-line parser only calls it for a line with an
 * argument's parser to run, so a CLI without one never compiles it.
 *
 * @module
 */

import type { Arg, StandardResult, StandardSchemaV1 } from "./types.js";
import { argName } from "./args.js";
import type { ArgList } from "./args.js";
import { invalidValue, ParseError } from "./errors.js";
import { describeParser } from "./description.js";
import type { ErrorContext, Problem } from "./errors.js";
import { describeThrown } from "./util.js";

/**
 * One value to parse: `values[index]`, which is for `arg`. What it parses to
 * goes in its place. `target` is what it's for, as a message says it, and
 * `word` and `start` are where it was typed, or undefined for a default.
 */
export interface Job {
  arg: Arg & { parse: StandardSchemaV1 };
  values: unknown[];
  index: number;
  target: string;
  word: number | undefined;
  start: number | undefined;
}

/** A value its parser rejected, with what that parser said about the value. */
export class Rejected {
  constructor(readonly reason: string) {}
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

/**
 * What a value of `arg`, the argument at `index` of `args`, is for, as the
 * user would write it: `<name>` for a positional argument, or the option's
 * name, which `option` is otherwise.
 */
export function targetOf(option: string | null, args: ArgList, arg: Arg, index: number): string {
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
 * Run the parser of each job, and put what each value parsed to in its
 * place. Rejects with every problem together: `problems`, the ones the
 * command-line parser found, then each value its parser rejected, in the order
 * of `jobs`. `context` is where the problems are.
 */
export async function parseValues(
  context: ErrorContext,
  problems: Problem[],
  jobs: readonly Job[],
): Promise<void> {
  const results = await Promise.all(jobs.map((job) => apply(job.arg.parse, job.values[job.index] as string)));
  for (let i = 0; i < jobs.length; i++) {
    const { arg, values, index, target, word, start } = jobs[i];
    const result = results[i];
    if (result instanceof Rejected) {
      problems.push(
        invalidValue(
          values[index] as string,
          target,
          result.reason,
          word === undefined,
          { ...context, token: word, start },
          describeParser(arg)?.choices,
        ),
      );
    } else {
      values[index] = result;
    }
  }
  if (problems.length > 0) {
    throw new ParseError(problems);
  }
}
