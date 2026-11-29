/**
 * Native Fish completion, loaded only by the `completion fish` subcommand.
 *
 * The script keeps the declarative spec in Fish variables and registers
 * conditions and candidates with `complete`. It never starts the application
 * for static input. Suggesters, parser completions and unloaded command trees
 * use the existing machine-facing completion command.
 *
 * @module
 */
import type { Arg, Option, Spec, Subcommand, Suggestion } from "./types.js";
import { minArgs, maxArgs } from "./args.js";
import { shownDescription } from "./help.js";
import { optionKey } from "./scope.js";
import { asArray, print } from "./util.js";

/** Single-quote for Fish, including a second quoting pass for `complete -a`. */
function quote(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function description(value: string | undefined): string {
  return (
    shownDescription(value)
      ?.split("\n", 1)[0]
      .replace(/[\t\r]/g, " ")
      .trim() ?? ""
  );
}

/** Candidates must fit Fish's value<Tab>description line protocol. */
function printable(value: string): boolean {
  return value !== "" && !/[\0\t\n\r]/.test(value);
}

/** Generate a script without entering (or importing) any lazy command. */
export function fishScript(spec: Spec): string {
  // Encoding every code point avoids collisions between e.g. foo-bar and foo_bar.
  const prefix = `__clo4_fish_${Array.from(spec.name, (char) => char.codePointAt(0)!.toString(16)).join("_")}`;
  const commands = new Map<Subcommand, number>();
  const options = new Map<Option, number>();
  const args = new Map<Arg, number>();
  const keys = new Map<string, number>();
  const data: string[] = [];
  const rules: string[] = [];
  const set = (group: string, id: number, field: string, values: readonly (string | number)[]) => {
    data.push(`set -g ${prefix}_${group}_${id}_${field} ${values.map((v) => quote(String(v))).join(" ")}`);
  };
  const register = (condition: string, candidates: string, desc = "") => {
    rules.push(
      `complete -c ${quote(spec.name)} -f -n ${quote(`${prefix}_state`)} -n ${quote(`${prefix}_${condition}`)} -a ${quote(candidates)}${desc ? ` -d ${quote(desc)}` : ""}`,
    );
  };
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
    const callback =
      arg.suggest !== undefined ||
      (arg.parse !== undefined && arg.suggestions === undefined && arg.template === undefined);
    const lines: string[] = [];
    const incomplete: string[] = [];
    const seen = new Set<string>();
    if (!callback) {
      for (const suggestion of arg.suggestions ?? []) {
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
    if (callback || lines.length || arg.template) {
      register(`condition arg ${id}`, `(${prefix}_values)`);
    }
    return id;
  };
  const optionId = (option: Option): number => {
    const known = options.get(option);
    if (known !== undefined) {
      return known;
    }
    const id = options.size + 1;
    options.set(option, id);
    const key = optionKey(option);
    if (!keys.has(key)) {
      keys.set(key, keys.size + 1);
    }
    set("o", id, "key", [keys.get(key)!]);
    set("o", id, "hidden", [option.hidden ? 1 : 0]);
    set("o", id, "names", asArray(option.name));
    set("o", id, "persistent", [option.isPersistent ? 1 : 0]);
    set("o", id, "args", asArray(option.args).map(argId));
    set("o", id, "min", [minArgs(option.args)]);
    set("o", id, "max", [maxArgs(option.args) === Infinity ? -1 : maxArgs(option.args)]);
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
      for (const name of asArray(option.name)) {
        if (printable(name)) {
          // Forms depend on the directives at the selected command, so even
          // persistent options get their separator from the live Fish scope.
          register(`condition option ${id} ${quote(name)}`, `(${prefix}_form ${id} ${quote(name)})`);
        }
      }
    }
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
    set("c", id, "persistent", [command.isPersistent ? 1 : 0]);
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
    if (!command.hidden && command !== spec) {
      for (const name of asArray(command.name)) {
        if (printable(name)) {
          register(`condition command ${id} ${quote(name)}`, quote(name), description(command.description));
        }
      }
    }
    return id;
  };
  commandId(spec);
  register("condition fallback", `(${prefix}_callback all)`);
  return [
    `# Native Fish completions for ${spec.name.replace(/[\r\n]/g, " ")}. Regenerate after upgrading the CLI.`,
    `complete -c ${quote(spec.name)} -e`,
    ...data,
    runtime.replaceAll("@P@", prefix),
    `complete -c ${quote(spec.name)} -f`,
    ...rules,
    "",
  ].join("\n");
}

/** The loaded implementation of the public completion command's Fish child. */
export const fishCommand: Subcommand = {
  name: "fish",
  description: "Print native Fish completions",
  action({ path }) {
    print(fishScript(path[0]));
  },
};

// Only Fish builtins and native path completion run for a static spec. Metadata
// has numeric IDs so names never become code or variable names. No eval is used.
const runtime = String.raw`
function @P@_get
  set -l key @P@_"$argv[1]"_"$argv[2]"_"$argv[3]"
  for value in $$key
    printf '%s\n' "$value"
  end
end

function @P@_starts
  test (string sub -l (string length -- "$argv[2]") -- "$argv[1]") = "$argv[2]"
end

function @P@_resolve
  for id in $@P@_options[-1..1]
    if contains -- "$argv[1]" (@P@_get o $id names)
      echo $id
      return
    end
  end
  echo 0
end

function @P@_scope
  set -g @P@_command $argv[1]
  set -l local_options
  for id in (@P@_get c $argv[1] options)
    if test (@P@_get o $id persistent) = 1
      set -ga @P@_persistent $id
    else
      set -a local_options $id
    end
  end
  set -g @P@_options $@P@_persistent $local_options
  set -g @P@_children (@P@_get c $argv[1] children)
  for field in flagsArePosixNoncompliant optionsMustPrecedeArguments subcommandsMatchUniquePrefix
    set -l value (@P@_get c $argv[1] $field)
    if test (count $value) -gt 0
      set -g @P@_$field $value
    end
  end
  if test (@P@_get c $argv[1] hasSeparators) = 1
    set -g @P@_separators (@P@_get c $argv[1] separators)
  end
  set -g @P@_fallback (@P@_get c $argv[1] lazy)
end

# 0: no subcommand; 1: exact names; 2: also a unique local prefix.
function @P@_submode
  set -g @P@_submode 0
  if test $@P@_found = 1; or test $@P@_ended = 1; or test $@P@_valueindex -le $@P@_min
    return
  end
  if test $@P@_max = -1
    return
  end
  set -g @P@_submode 2
  if test $@P@_valueindex -le $@P@_max
    set -g @P@_submode 1
  end
end

function @P@_subcommand
  for id in $@P@_children $@P@_inherited
    if contains -- "$argv[1]" (@P@_get c $id names)
      echo $id
      return
    end
  end
  if test "$argv[2]" = 2; and test $@P@_subcommandsMatchUniquePrefix = 1; and test -n "$argv[1]"
    set -l matches
    for id in $@P@_children
      if test (@P@_get c $id hidden) = 0
        for name in (@P@_get c $id names)
          if @P@_starts "$name" "$argv[1]"
            contains -- $id $matches; or set -a matches $id
          end
        end
      end
    end
    if test (count $matches) = 1
      echo $matches[1]
      return
    end
  end
  echo 0
end

function @P@_room
  test $@P@_max = -1; or test $@P@_valueindex -le $@P@_max
end

# Inspect one word without consuming it. Uses include 0 for an unknown option.
function @P@_classify
  set -l word "$argv[1]"
  set -g @P@_kind argument
  set -g @P@_uses
  set -g @P@_attach 0
  set -g @P@_separator ''
  if test $@P@_ended = 1
    return
  end
  if test "$word" = --; and test $@P@_allowed = 1
    set -g @P@_kind separator
    return
  end
  @P@_submode
  if test $@P@_submode -gt 0
    set -g @P@_target (@P@_subcommand "$word" $@P@_submode)
    if test $@P@_target != 0
      set -g @P@_kind command
      return
    end
  end
  if test $@P@_allowed = 1
    set -l length (string length -- "$word")
    set -l first (string sub -l 1 -- "$word")
    set -l two (string sub -l 2 -- "$word")
    if test $@P@_flagsArePosixNoncompliant = 0; and test $length -gt 1; and contains -- "$first" - +; and test "$two" != --
      set -l dash (@P@_resolve "$first")
      if test $dash != 0; and test (@P@_get o $dash max) != 0; and test (@P@_resolve "$two") = 0
        set -g @P@_uses $dash
        set -g @P@_attach 2
      else
        set -l char 2
        while test $char -le $length
          set -l name "$first"(string sub -s $char -l 1 -- "$word")
          set -l id (@P@_resolve "$name")
          set -ga @P@_uses $id
          if test $id != 0; and test $char -lt $length
            set -l rest (string sub -s (math $char + 1) -- "$word")
            set -l separator ''
            for sep in $@P@_separators
              if @P@_starts "$rest" "$sep"
                set separator "$sep"
                break
              end
            end
            set -l next "$first"(string sub -s (math $char + 1) -l 1 -- "$word")
            if test (@P@_get o $id max) != 0; or begin; test -n "$separator"; and test (@P@_resolve "$next") = 0; end
              set -g @P@_attach (math $char + 1 + (string length -- "$separator"))
              set -g @P@_separator "$separator"
              break
            end
          end
          set char (math $char + 1)
        end
      end
      set -g @P@_kind options
    else if test $@P@_flagsArePosixNoncompliant = 1; or begin; test $length -gt 2; and test "$two" = --; end
      set -l at 0
      set -l separator ''
      for sep in $@P@_separators
        set -l match (string match -rn -- (string escape --style=regex -- "$sep") "$word")
        if test (count $match) -gt 0
          set -l index (string split ' ' -- $match[1])[1]
          if test $at = 0; or test $index -lt $at; or begin; test $index = $at; and test (string length -- "$sep") -gt (string length -- "$separator"); end
            set at $index
            set separator "$sep"
          end
        end
      end
      set -l name "$word"
      if test $at -gt 0
        set name (string sub -l (math $at - 1) -- "$word")
      end
      set -l id (@P@_resolve "$name")
      if test $id != 0; or test $@P@_flagsArePosixNoncompliant = 0
        set -g @P@_kind options
        set -g @P@_uses $id
        if test $id != 0; and test $at -gt 0
          set -g @P@_attach (math $at + (string length -- "$separator"))
          set -g @P@_separator "$separator"
        end
      end
    end
  end
  if test "$@P@_kind" = options; and test "$@P@_uses[1]" != 0
    return
  end
  if @P@_room
    set -g @P@_kind value
    set -g @P@_attach 0
  end
end

function @P@_use
  set -l id $argv[1]
  set -l key (@P@_get o $id key)
  if not contains -- $key $@P@_seen
    set -ga @P@_seen $key
    for name in (@P@_get o $id excludes)
      set -l excluded (@P@_resolve "$name")
      if test $excluded != 0
        set -ga @P@_blocked (@P@_get o $excluded key)
      end
    end
  end
  if test (@P@_get o $id repeat) != 0
    set -ga @P@_repeated $key
  end
  set -g @P@_open $id
  set -g @P@_valueindex 1
  set -g @P@_min (@P@_get o $id min)
  set -g @P@_max (@P@_get o $id max)
  set -l required_separator (@P@_get o $id separator)
  if test -n "$required_separator"; or test (@P@_get o $id anySeparator) = 1
    set -g @P@_max 0
  end
end

function @P@_usable
  set -l id $argv[1]
  set -l key (@P@_get o $id key)
  set -l repeat (@P@_get o $id repeat)
  if test $repeat = 0; and contains -- $key $@P@_seen; and test "$argv[2]" != gate
    return 1
  end
  if test $repeat -gt 0; and test (count (string match -- $key $@P@_repeated)) -ge $repeat
    return 1
  end
  if contains -- $key $@P@_blocked
    return 1
  end
  for name in (@P@_get o $id excludes)
    set -l excluded (@P@_resolve "$name")
    if test $excluded != 0; and contains -- (@P@_get o $excluded key) $@P@_seen
      return 1
    end
  end
  return 0
end

function @P@_argument
  set -l ids
  set -l index $@P@_position
  if @P@_room
    set ids (@P@_get o $@P@_open args)
    set index $@P@_valueindex
  else
    set ids (@P@_get c $@P@_command args)
  end
  set -g @P@_arg 0
  if test $index -le (count $ids)
    set -g @P@_arg $ids[$index]
  else if test (count $ids) -gt 0; and test (@P@_get a $ids[-1] variadic) = 1
    set -g @P@_arg $ids[-1]
  end
end

# Fish caches the shared condition for one completion attempt. A repeated Tab
# reparses and refreshes dynamic suggestions even when the text is unchanged.
function @P@_state
  set -l tokens (commandline -xpc 2>/dev/null)
  or set tokens (commandline -opc)
  set -l raw (commandline -ct)
  set -l word (string unescape -- "$raw")
  if test (count $word) = 0
    set word (string replace -r '^[\x27"]' '' -- "$raw")
  end
  set -e @P@_arglines_cache
  set -g @P@_incomplete
  set -g @P@_word "$word"
  set -g @P@_tokens $tokens
  set -g @P@_position 1
  set -g @P@_persistent
  set -g @P@_inherited
  set -g @P@_seen
  set -g @P@_repeated
  set -g @P@_blocked
  set -g @P@_found 0
  set -g @P@_ended 0
  set -g @P@_allowed 1
  set -g @P@_open 0
  set -g @P@_valueindex 1
  set -g @P@_min 0
  set -g @P@_max 0
  set -g @P@_separators =
  set -g @P@_flagsArePosixNoncompliant 0
  set -g @P@_optionsMustPrecedeArguments 0
  set -g @P@_subcommandsMatchUniquePrefix 0
  @P@_scope 1
  for token in $tokens[2..-1]
    @P@_classify "$token"
    switch $@P@_kind
      case value
        set -g @P@_valueindex (math $@P@_valueindex + 1)
      case command
        set -l persistent
        for id in $@P@_children
          if test (@P@_get c $id persistent) = 1
            set -a persistent $id
          end
        end
        set -g @P@_inherited $persistent $@P@_inherited
        set -g @P@_max 0
        set -g @P@_min 0
        @P@_scope $@P@_target
        if test $@P@_fallback = 1
          break
        end
      case options
        for id in $@P@_uses
          if test $id != 0
            @P@_use $id
          end
        end
        if test $@P@_attach -gt 0
          set -g @P@_max 0
          set -g @P@_min 0
        end
      case separator
        set -g @P@_ended 1
        set -g @P@_allowed 0
        set -g @P@_max 0
        set -g @P@_min 0
      case argument
        set -g @P@_found 1
        set -g @P@_position (math $@P@_position + 1)
        if test $@P@_optionsMustPrecedeArguments = 1
          set -g @P@_allowed 0
        end
    end
  end
  @P@_argument
  @P@_submode
  set -g @P@_required 0
  if @P@_room; and test $@P@_valueindex -le $@P@_min
    set -g @P@_required 1
  end
  @P@_classify "$word"
  set -g @P@_prefix ''
  set -g @P@_values 1
  if test $@P@_flagsArePosixNoncompliant = 0; and contains -- $@P@_kind options separator
    set -g @P@_values 0
  end
  if test $@P@_required = 1
    set -g @P@_values 1
  end
  if test $@P@_kind = options; and test $@P@_attach -gt 0
    set -l id $@P@_uses[-1]
    set -l required (@P@_get o $id separator)
    set -l ids (@P@_get o $id args)
    set -l accepts_separator 0
    if test (@P@_get o $id anySeparator) = 1
      if test -n "$@P@_separator"
        set accepts_separator 1
      end
    else if test -z "$required"; or test "$required" = "$@P@_separator"
      set accepts_separator 1
    end
    if test (count $ids) -gt 0; and test $accepts_separator = 1
      set -g @P@_arg $ids[1]
      set -g @P@_prefix (string sub -l (math $@P@_attach - 1) -- "$word")
      set -g @P@_values 1
    end
  end
  return 0
end

function @P@_condition
  if test "$argv[1]" = fallback
    test $@P@_fallback = 1
    return
  end
  if test $@P@_fallback = 1
    return 1
  end
  if test "$argv[1]" = arg
    test $@P@_arg = $argv[2]; and test $@P@_values = 1
    return
  end
  if test -n "$@P@_prefix"; or test $@P@_required = 1
    return 1
  end
  if test "$argv[1]" = command
    test $@P@_submode -gt 0; or return 1
    set -l visible 0
    for id in $@P@_children
      if test (@P@_get c $id hidden) = 0; and contains -- "$argv[3]" (@P@_get c $id names)
        set visible $id
        break
      end
    end
    if test $visible = 0
      set visible (@P@_subcommand "$argv[3]" 1)
    end
    test $visible = $argv[2]; or return 1
    test $@P@_values = 1; or @P@_starts "$argv[3]" "$@P@_word"
    return
  end
  test $@P@_allowed = 1; or return 1
  test (@P@_resolve "$argv[3]") = $argv[2]; or return 1
  @P@_usable $argv[2]; or return 1
  if test $@P@_values = 1; and test $@P@_arg != 0
    set -l form (@P@_formname $argv[2] "$argv[3]")
    if contains -- "$form" (string replace -r '\t.*$' '' -- (@P@_arglines))
      return 1
    end
  end
  if test $@P@_submode -gt 0; and test (@P@_subcommand "$argv[3]" $@P@_submode) != 0
    return 1
  end
  # POSIX options appear once some live option name starts the typed word.
  if test $@P@_flagsArePosixNoncompliant = 1
    return 0
  end
  test -n "$@P@_word"; or return 1
  for id in $@P@_options
    @P@_usable $id gate; or continue
    for name in (@P@_get o $id names)
      if test $@P@_submode -gt 0; and test (@P@_subcommand "$name" $@P@_submode) != 0
        continue
      end
      if test (@P@_resolve "$name") = $id; and @P@_starts "$name" "$@P@_word"
        return 0
      end
    end
  end
  return 1
end

function @P@_formname
  set -l name "$argv[2]"
  set -l separator (@P@_get o $argv[1] separator)
  if test (@P@_get o $argv[1] max) != 0
    if test (@P@_get o $argv[1] anySeparator) = 1
      set separator $@P@_separators[1]
      if test (count $separator) = 0
        set separator =
      end
    else if test -z "$separator"; and test $@P@_flagsArePosixNoncompliant = 0; and contains -- "$name" - +
      return
    end
    printf '%s%s\n' "$name" "$separator"
  else
    printf '%s\n' "$name"
  end
end

# Other visible candidates matter to Fish's single-incomplete-value workaround.
function @P@_structural
  for id in $@P@_children $@P@_inherited
    if test (@P@_get c $id hidden) = 0
      for name in (@P@_get c $id names)
        if @P@_condition command $id "$name"
          printf '%s\n' "$name"
        end
      end
    end
  end
  for id in $@P@_options
    if test (@P@_get o $id hidden) = 0
      for name in (@P@_get o $id names)
        if @P@_condition option $id "$name"
          @P@_formname $id "$name"
        end
      end
    end
  end
end

function @P@_only
  set -l matches
  set -l insensitive
  for value in $argv
    if @P@_starts "$value" "$@P@_word"
      contains -- "$value" $matches; or set -a matches "$value"
    end
    if @P@_starts (string lower -- "$value") (string lower -- "$@P@_word")
      contains -- "$value" $insensitive; or set -a insensitive "$value"
    end
  end
  if test (count $matches) = 0
    set matches $insensitive
  end
  test (count $matches) = 1; and test "$matches[1]" = "$argv[1]"
end

function @P@_form
  set -l value (@P@_formname $argv)
  if test (count $value) = 0
    return
  end
  set -l desc (@P@_get o $argv[1] description)
  if test -n "$desc"
    printf '%s\t%s\n' "$value" "$desc"
  else
    printf '%s\n' "$value"
  end
  set -l separator (@P@_get o $argv[1] separator)
  if test (@P@_get o $argv[1] max) != 0; and begin; test -n "$separator"; or test (@P@_get o $argv[1] anySeparator) = 1; end
    set -l argnames
    if test $@P@_values = 1; and test $@P@_arg != 0
      set argnames (string replace -r '\t.*$' '' -- (@P@_arglines))
    end
    if @P@_only "$value" (@P@_structural) $argnames
      printf '%s.\n' "$value"
    end
  end
end

# Cache only within this completion attempt; suggesters run once, even when
# option conditions need their names to enforce first-occurrence precedence.
function @P@_arglines
  if not set -q @P@_arglines_cache
    set -g @P@_arglines_cache
    set -l lines
    if test (@P@_get a $@P@_arg callback) = 1
      for line in (@P@_callback values)
        set -l fields (string split \t -- "$line")
        if test (count $fields) = 3
          set -a lines "$fields[1]"\t"$fields[2]"
          if test "$fields[3]" = 1
            set -ga @P@_incomplete "$fields[1]"
          end
        end
      end
    else
      for line in (@P@_get a $@P@_arg lines)
        set -a lines "$@P@_prefix$line"
      end
      for name in (@P@_get a $@P@_arg incomplete)
        set -ga @P@_incomplete "$@P@_prefix$name"
      end
    end
    set -l template (@P@_get a $@P@_arg template)
    if test -n "$template"
      set -a lines (@P@_paths "$template")
    end
    set -l names
    for line in $lines
      set -l name (string split -m 1 \t -- "$line")[1]
      if test -z "$@P@_prefix"; and test $@P@_required = 0; and test $@P@_submode -gt 0; and test (@P@_subcommand "$name" 1) != 0
        continue
      end
      if not contains -- "$name" $names
        set -a names "$name"
        set -ga @P@_arglines_cache "$line"
      end
    end
  end
  for line in $@P@_arglines_cache
    printf '%s\n' "$line"
  end
end

function @P@_values
  set -l lines (@P@_arglines)
  set -l names (string replace -r '\t.*$' '' -- $lines)
  for line in $lines
    printf '%s\n' "$line"
  end
  for name in $@P@_incomplete
    if contains -- "$name" $names; and @P@_only "$name" $names (@P@_structural)
      printf '%s.\n' "$name"
    end
  end
end

function @P@_paths
  set -l value "$@P@_word"
  if test -n "$@P@_prefix"
    set value (string sub -s (math (string length -- "$@P@_prefix") + 1) -- "$value")
  end
  set -l lines
  if test "$argv[1]" = folders
    set lines (__fish_complete_directories "$value")
  else
    set lines (__fish_complete_path "$value")
  end
  for line in $lines
    printf '%s%s\n' "$@P@_prefix" "$line"
  end
end

function @P@_callback
  set -l bin "$@P@_tokens[1]"
  command -q -- "$bin"; or test -x "$bin"; or return
  set -l flags --shell fish --gate-options
  if test "$argv[1]" = values
    set -a flags --values-only
  end
  set -lx SHELL_COMPLETION_GENERATOR fish
  command "$bin" completion complete $flags -- $@P@_tokens[2..-1] "$@P@_word" 2>/dev/null
end
`;
