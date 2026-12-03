/** Static spec metadata shared by the lazily loaded native shell generators. */
import type { Arg, Option, Spec, Subcommand } from "../types.js";
import type { Suggestion } from "./types.js";
import { minArgs, maxArgs } from "../args.js";
import { shownDescription } from "../help.js";
import { staticParser } from "./parser.js";
import { asArray } from "../util.js";

/** The first line shown by completion, normalized for the shell line protocol. */
export function description(value: string | undefined): string {
  return (
    shownDescription(value)
      ?.split("\n", 1)[0]
      .replace(/[\t\r]/g, " ")
      .trim() ?? ""
  );
}

/** Whether a candidate fits the shells' line protocol. */
export function printable(value: string): boolean {
  return value !== "" && !/[\0\t\n\r]/.test(value);
}

interface Visitor {
  data(group: string, id: number, field: string, values: readonly (string | number)[]): void;
  argument?(arg: Arg, id: number, hasValues: boolean): void;
  option?(option: Option, id: number): void;
  command?(command: Subcommand, id: number): void;
}

/**
 * Assign stable numeric IDs and describe the static graph, preserving object
 * identity and inherited directive overrides. Never enter a loadSpec: the
 * shell delegates completion inside that command to the app.
 */
export function compileCompletionSpec(spec: Spec, visitor: Visitor): void {
  const commands = new Map<Subcommand, number>();
  const options = new Map<Option, number>();
  const args = new Map<Arg, number>();
  const parserRows = new Map<string, number>();
  const set = visitor.data;
  const argId = (arg: Arg): number => {
    const known = args.get(arg);
    if (known !== undefined) {
      return known;
    }
    const id = args.size + 1;
    args.set(arg, id);
    set("a", id, "variadic", [arg.isVariadic ? 1 : 0]);
    // A dynamic suggester may repeat a static name; the application preserves
    // first occurrence and descriptions in the same order as complete().
    const parser =
      arg.suggest === undefined && arg.suggestions === undefined && arg.template === undefined
        ? staticParser(arg)
        : undefined;
    const callback =
      arg.suggest !== undefined ||
      (arg.parse !== undefined &&
        arg.suggestions === undefined &&
        arg.template === undefined &&
        parser === undefined);
    const inputs: string[] = [];
    const rows: number[] = [];
    for (const input of parser?.inputs ?? []) {
      const signature = JSON.stringify(input.suggestions);
      let row = parserRows.get(signature);
      if (row === undefined) {
        row = parserRows.size + 1;
        parserRows.set(signature, row);
        set(
          "p",
          row,
          "names",
          input.suggestions.map((suggestion) => String(suggestion.name)),
        );
        set(
          "p",
          row,
          "incomplete",
          input.suggestions
            .filter((suggestion) => suggestion.incomplete)
            .map((suggestion) => String(suggestion.name)),
        );
      }
      inputs.push(input.word);
      rows.push(row);
    }
    set("a", id, "parserInputs", inputs);
    set("a", id, "parserRows", rows);
    set("a", id, "parser", [parser?.inputs ? 1 : 0]);
    const lines: string[] = [];
    const incomplete: string[] = [];
    const seen = new Set<string>();
    if (!callback) {
      for (const suggestion of arg.suggestions ?? parser?.suggestions ?? []) {
        const value: Suggestion = typeof suggestion === "string" ? { name: suggestion } : suggestion;
        for (const name of asArray(value.name)) {
          if (printable(name) && !seen.has(name)) {
            seen.add(name);
            const desc = description(value.description);
            lines.push(desc ? `${name}\t${desc}` : name);
            if (value.incomplete) {
              incomplete.push(name);
            }
          }
        }
      }
    }
    set("a", id, "lines", lines);
    set("a", id, "incomplete", incomplete);
    set("a", id, "callback", [callback ? 1 : 0]);
    let template = "";
    if (arg.template) {
      template = arg.template === "folders" ? "folders" : "files";
    }
    set("a", id, "template", [template]);
    visitor.argument?.(arg, id, !!(callback || lines.length || arg.template || parser?.inputs));
    return id;
  };
  const optionId = (option: Option): number => {
    const known = options.get(option);
    if (known !== undefined) {
      return known;
    }
    const id = options.size + 1;
    options.set(option, id);
    // An option is itself: its uses, repeats and exclusions are its own.
    set("o", id, "key", [id]);
    set("o", id, "hidden", [option.hidden ? 1 : 0]);
    set("o", id, "required", [option.isRequired ? 1 : 0]);
    set("o", id, "names", asArray(option.name));
    set("o", id, "persistent", [option.isPersistent ? 1 : 0]);
    set("o", id, "args", asArray(option.args).map(argId));
    // Optional arguments still consume an attached value in a short-option cluster.
    set("o", id, "hasArgs", [option.args === undefined ? 0 : 1]);
    set("o", id, "min", [minArgs(option.args)]);
    // How many values it takes as words of their own. An optional argument's
    // value is attached, so past the required ones, only a variadic argument
    // takes more.
    set("o", id, "max", [maxArgs(option.args) === Infinity ? -1 : minArgs(option.args)]);
    set("o", id, "separator", [typeof option.requiresSeparator === "string" ? option.requiresSeparator : ""]);
    set("o", id, "anySeparator", [option.requiresSeparator === true ? 1 : 0]);
    set("o", id, "repeat", [option.isRepeatable === true ? -1 : (option.isRepeatable ?? 0)]);
    set("o", id, "excludes", option.exclusiveOn ?? []);
    if (!option.hidden) {
      let desc = description(option.description);
      if (option.dependsOn) {
        desc = desc
          ? `${desc} (requires ${option.dependsOn.join(", ")})`
          : `requires ${option.dependsOn.join(", ")}`;
      }
      if (option.isRequired) {
        desc += `${desc ? " " : ""}[required]`;
      }
      set("o", id, "description", [desc]);
    }
    visitor.option?.(option, id);
    return id;
  };
  const commandId = (command: Subcommand): number => {
    const known = commands.get(command);
    if (known !== undefined) {
      return known;
    }
    const id = commands.size + 1;
    commands.set(command, id);
    set("c", id, "names", asArray(command.name));
    set("c", id, "hidden", [command.hidden ? 1 : 0]);
    set("c", id, "persistent", [0]);
    set("c", id, "lazy", [command.loadSpec ? 1 : 0]);
    set("c", id, "args", asArray(command.args).map(argId));
    set("c", id, "options", (command.options ?? []).map(optionId));
    set("c", id, "children", (command.subcommands ?? []).map(commandId));
    for (const field of [
      "flagsArePosixNoncompliant",
      "optionsMustPrecedeArguments",
      "subcommandsMatchUniquePrefix",
    ] as const) {
      const configured = command.parserDirectives?.[field];
      set("c", id, field, configured === undefined ? [] : [configured ? 1 : 0]);
    }
    const separators = command.parserDirectives?.optionArgSeparators;
    set("c", id, "hasSeparators", [separators === undefined ? 0 : 1]);
    set("c", id, "separators", asArray(separators));
    set("c", id, "description", [description(command.description)]);
    visitor.command?.(command, id);
    return id;
  };
  commandId(spec);
}
