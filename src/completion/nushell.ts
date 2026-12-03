/** Native Nushell completion, loaded only by `completion nushell`. */
import type { Spec, Subcommand } from "../types.js";
import { compileCompletionSpec } from "./native.js";
import {
  completionName,
  completionProtocol,
  nuQuote,
  outdatedExitCode,
  scriptVersion,
  versionMismatchExitCode,
} from "./shell.js";
import { print } from "../util.js";

export function nushellScript(spec: Spec): string {
  const prefix = completionName(spec.name, "nushell");
  const data: Record<string, readonly (string | number)[]> = {};
  compileCompletionSpec(spec, {
    data(group, id, field, values) {
      data[`${group}_${id}_${field}`] = values;
    },
  });
  const names = ["", ".exe", ".cmd", ".bat"].map((ext) => nuQuote(spec.name + ext)).join(" ");
  return [
    "# Native Nushell completions. Load fresh output during shell startup.",
    runtime
      .replaceAll("@P@", prefix)
      .replace("@NAMES@", names)
      .replace("@PROTOCOL@", String(completionProtocol))
      .replace("@VERSION@", nuQuote(scriptVersion(spec)))
      .replaceAll("@OUTDATED@", String(outdatedExitCode))
      .replaceAll("@MISMATCH@", String(versionMismatchExitCode))
      .replace("@DATA@", nuQuote(JSON.stringify(data))),
    "",
  ].join("\n");
}

export const nushellCommand: Subcommand = {
  name: "nushell",
  description: "Print native Nushell completions",
  action({ path }) {
    print(nushellScript(path[0]));
  },
};

// Pure scanner helpers carry an invocation's state in a record. Static metadata
// is captured at initialization; candidate values are data, never evaluated code.
const runtime = String.raw`
def @P@_get [d: record, group: string, id: int, field: string] { $d | get -o $"($group)_($id)_($field)" | default [] }
def @P@_num [d: record, group: string, id: int, field: string] { @P@_get $d $group $id $field | get -o 0 | default 0 }
def @P@_resolve [d: record, s: record, name: string] {
  for id in ($s.options | reverse) {
    if $name in (@P@_get $d o $id names) { return $id }
  }
  0
}
def @P@_scope [d: record, state: record, id: int] {
  mut s = $state
  $s.command = $id; $s.local = []
  for option in (@P@_get $d c $id options) {
    if (@P@_num $d o $option persistent) == 1 { $s.persistent ++= [$option] } else { $s.local ++= [$option] }
  }
  $s.options = ($s.persistent ++ $s.local)
  $s.children = (@P@_get $d c $id children)
  for pair in [[nonposix flagsArePosixNoncompliant] [ordered optionsMustPrecedeArguments] [unique subcommandsMatchUniquePrefix]] {
    let value = (@P@_get $d c $id $pair.1)
    if not ($value | is-empty) { $s = ($s | upsert $pair.0 $value.0) }
  }
  if (@P@_num $d c $id hasSeparators) == 1 { $s.separators = (@P@_get $d c $id separators) }
  $s.fallback = (@P@_num $d c $id lazy)
  $s
}
def @P@_room [s: record] { $s.max == -1 or $s.valueindex <= $s.max }
def @P@_submode [s: record] {
  if $s.found == 1 or $s.ended == 1 or $s.valueindex <= $s.min or $s.max == -1 { return 0 }
  if (@P@_room $s) { 1 } else { 2 }
}
def @P@_subcommand [d: record, s: record, word: string, mode: int] {
  for id in ($s.children ++ $s.inherited) {
    if $word in (@P@_get $d c $id names) { return $id }
  }
  if $mode == 2 and $s.unique == 1 and ($word | is-not-empty) {
    mut matches = []
    for id in $s.children {
      if (@P@_num $d c $id hidden) == 1 { continue }
      for name in (@P@_get $d c $id names) {
        if ($name | str starts-with $word) and $id not-in $matches { $matches ++= [$id] }
      }
    }
    if ($matches | length) == 1 { return $matches.0 }
  }
  0
}
def @P@_classify [d: record, state: record, word: string] {
  mut s = $state
  $s.kind = 'argument'; $s.uses = []; $s.attach = -1; $s.separator = ''
  if $s.ended == 1 { return $s }
  if $word == '--' and $s.allowed == 1 { $s.kind = 'separator'; return $s }
  let mode = (@P@_submode $s)
  if $mode > 0 {
    $s.target = (@P@_subcommand $d $s $word $mode)
    if $s.target > 0 { $s.kind = 'command'; return $s }
  }
  if $s.allowed == 1 {
    let length = ($word | str length --utf-8-bytes)
    let first = ($word | str substring 0..<1)
    if $s.nonposix == 0 and $length > 1 and $first in ['-' '+'] and not ($word | str starts-with '--') {
      let dash = (@P@_resolve $d $s $first)
      let chars = ($word | split chars)
      let two = ($chars | take 2 | str join)
      let id = (@P@_resolve $d $s $two)
      if $dash > 0 and (@P@_num $d o $dash hasArgs) != 0 and $id == 0 { $s.uses = [$dash]; $s.attach = 1 } else {
        for char in (1..<($chars | length)) {
          let name = ($first + ($chars | get $char))
          let id = (@P@_resolve $d $s $name)
          $s.uses ++= [$id]
          if $id > 0 and $char < ($chars | length) - 1 {
            let rest = ($chars | skip ($char + 1) | str join)
            for sep in $s.separators {
              if ($rest | str starts-with $sep) { $s.separator = $sep; break }
            }
            let next = (@P@_resolve $d $s ($first + ($chars | get ($char + 1))))
            if (@P@_num $d o $id hasArgs) != 0 or (($s.separator | is-not-empty) and $next == 0) {
              $s.attach = (($chars | take ($char + 1) | str join | str length --utf-8-bytes) + ($s.separator | str length --utf-8-bytes)); break
            }
          }
        }
      }
      $s.kind = 'options'
    } else if $s.nonposix == 1 or ($length > 2 and ($word | str starts-with '--')) {
      mut at = -1
      for sep in $s.separators {
        let index = ($word | str index-of $sep)
        if $index >= 0 and ($at < 0 or $index < $at or ($index == $at and ($sep | str length --utf-8-bytes) > ($s.separator | str length --utf-8-bytes))) {
          $at = $index; $s.separator = $sep
        }
      }
      let name = if $at >= 0 { $word | str substring 0..<$at } else { $word }
      let id = (@P@_resolve $d $s $name)
      if $id > 0 or $s.nonposix == 0 {
        $s.kind = 'options'; $s.uses = [$id]
        if $id > 0 and $at >= 0 { $s.attach = ($at + ($s.separator | str length --utf-8-bytes)) }
      }
    }
  }
  if $s.kind == options and ($s.uses | get -o 0 | default 0) > 0 { return $s }
  if (@P@_room $s) { $s.kind = 'value'; $s.attach = -1 }
  $s
}
def @P@_use [d: record, state: record, id: int] {
  mut s = $state
  let key = (@P@_num $d o $id key)
  if $key not-in $s.seen {
    $s.seen ++= [$key]
    for name in (@P@_get $d o $id excludes) {
      let excluded = (@P@_resolve $d $s $name)
      if $excluded > 0 { $s.blocked ++= [(@P@_num $d o $excluded key)] }
    }
  }
  if (@P@_num $d o $id repeat) != 0 { $s.repeated ++= [$key] }
  $s.open = $id; $s.valueindex = 1
  $s.min = (@P@_num $d o $id min); $s.max = (@P@_num $d o $id max)
  if (@P@_num $d o $id anySeparator) == 1 or ((@P@_get $d o $id separator).0 | is-not-empty) { $s.max = 0 }
  $s
}
def @P@_usable [d: record, s: record, id: int, gate: bool = false] {
  let key = (@P@_num $d o $id key); let repeat = (@P@_num $d o $id repeat)
  if not $gate and $repeat == 0 and $key in $s.seen { return false }
  if $repeat > 0 and ($s.repeated | where {|value| $value == $key } | length) >= $repeat { return false }
  if $key in $s.blocked { return false }
  for name in (@P@_get $d o $id excludes) {
    let excluded = (@P@_resolve $d $s $name)
    if $excluded > 0 and (@P@_num $d o $excluded key) in $s.seen { return false }
  }
  true
}
def @P@_argument [d: record, state: record] {
  mut s = $state
  let index = if (@P@_room $s) { $s.valueindex } else { $s.position }
  let ids = if (@P@_room $s) { @P@_get $d o $s.open args } else { @P@_get $d c $s.command args }
  $s.arg = 0
  if $index <= ($ids | length) { $s.arg = ($ids | get ($index - 1)) } else if ($ids | is-not-empty) and (@P@_num $d a ($ids | last) variadic) == 1 { $s.arg = ($ids | last) }
  $s
}
# A CLI that says this script is out of date gives a message first, as a note
# for the completer to show beside the completions, which still follow unless
# it's for another protocol.
def @P@_callback [bin: string, before: list<string>, word: string, values: bool] {
  if (which $bin | is-empty) { return [] }
  let flags = if $values { [--shell nushell --gate-options --raw --values-only] } else { [--shell nushell --gate-options --raw] }
  let variables = {SHELL_COMPLETION_GENERATOR: nushell, SHELL_COMPLETION_PROTOCOL: '@PROTOCOL@', SHELL_COMPLETION_CLI_VERSION: @VERSION@}
  let output = (with-env $variables { ^$bin completion complete ...$flags -- ...$before $word | complete })
  let lines = ($output.stdout | lines)
  let outdated = $output.exit_code in [@OUTDATED@ @MISMATCH@] and ($lines | is-not-empty)
  let note = if $outdated { [{value: '', description: $lines.0, incomplete: true, note: true}] } else { [] }
  let lines = if $output.exit_code == @OUTDATED@ { [] } else if $outdated { $lines | skip 1 } else { $lines }
  $note ++ ($lines | each {|line|
    let fields = ($line | split row (char tab))
    if ($fields | length) == 3 { {value: $fields.0, description: $fields.1, incomplete: ($fields.2 == '1')} }
  } | compact)
}
def @P@_add [state: record, name: string, description: string, incomplete: bool] {
  mut s = $state
  if ($name | is-empty) or ($name | str contains (char nul)) or ($name | str contains (char tab)) or ($name | str contains (char newline)) or ($name | str contains (char carriage_return)) { return $s }
  if $name in ($s.results | get -o value) { return $s }
  $s.results ++= [{value: $name, description: $description, incomplete: $incomplete}]
  $s
}
def @P@_value [d: record, s: record, name: string, description: string, incomplete: bool] {
  if ($s.prefix | is-empty) and $s.required == 0 and $s.submode > 0 and (@P@_subcommand $d $s $name 1) > 0 { return $s }
  @P@_add $s $name $description $incomplete
}
def @P@_decode [segment: string, quote: string] {
  if $quote == '"' { try { ('"' + $segment + '"') | from json } catch { $segment } } else { $segment }
}
def @P@_unquote [word: string] {
  mut quote = ''; mut segment = ''; mut output = ''; mut escaped = false
  for char in ($word | split chars) {
    if ($quote | is-empty) {
      if $char in ["'" '"' (char -u '0060')] { $quote = $char } else { $output += $char }
    } else if $quote == '"' and $escaped { $segment += $char; $escaped = false
    } else if $quote == '"' and $char == '\' { $segment += $char; $escaped = true
    } else if $char == $quote {
      $output += (@P@_decode $segment $quote)
      $quote = ''; $segment = ''
    } else { $segment += $char }
  }
  $output + (@P@_decode $segment $quote)
}
def @P@_quote [word: string] {
  if ($word | str contains "'") { $word | to json --raw } else if $word =~ '[\s"\x60$|;#()\[\]{}]' { "'" + $word + "'" } else { $word }
}
def @P@_candidates [d: record, words: list<string>] {
  let words = ($words | each {|word| @P@_unquote $word })
  let bin = $words.0; let word = ($words | last); let before = ($words | skip 1 | drop)
  mut s = {command: 1, position: 1, found: 0, ended: 0, allowed: 1, open: 0, valueindex: 1, min: 0, max: 0, nonposix: 0, ordered: 0, unique: 0, target: 0, attach: -1, arg: 0, required: 0, fallback: 0, values: 1, prefix: '', separators: ['='], persistent: [], local: [], options: [], children: [], inherited: [], uses: [], seen: [], repeated: [], blocked: [], kind: argument, separator: '', results: []}
  $s = (@P@_scope $d $s 1)
  for token in $before {
    $s = (@P@_classify $d $s $token)
    match $s.kind {
      value => { $s.valueindex += 1 }
      command => {
        mut persistent = []
        for id in $s.children { if (@P@_num $d c $id persistent) == 1 { $persistent ++= [$id] } }
        $s.inherited = ($persistent ++ $s.inherited); $s.max = 0; $s.min = 0
        $s = (@P@_scope $d $s $s.target)
      }
      options => {
        for id in $s.uses { if $id > 0 { $s = (@P@_use $d $s $id) } }
        if $s.attach >= 0 { $s.max = 0; $s.min = 0 }
      }
      separator => { $s.ended = 1; $s.allowed = 0; $s.max = 0; $s.min = 0 }
      argument => { $s.found = 1; $s.position += 1; if $s.ordered == 1 { $s.allowed = 0 } }
    }
    if $s.fallback == 1 { break }
  }
  $s = (@P@_argument $d $s); $s.submode = (@P@_submode $s)
  if (@P@_room $s) and $s.valueindex <= $s.min { $s.required = 1 }
  $s = (@P@_classify $d $s $word)
  if $s.nonposix == 0 and $s.required == 0 and $s.kind in [options separator] { $s.values = 0 }
  if $s.kind == options and $s.attach >= 0 {
    let id = ($s.uses | last); let ids = (@P@_get $d o $id args); let required = ((@P@_get $d o $id separator).0)
    let accepts = if (@P@_num $d o $id anySeparator) == 1 { $s.separator | is-not-empty } else { ($required | is-empty) or $required == $s.separator }
    if ($ids | is-not-empty) and $accepts { $s.arg = $ids.0; $s.prefix = ($word | str substring 0..<$s.attach); $s.values = 1 }
  }
  if $s.fallback == 1 { return (@P@_callback $bin $before $word false) }
  if $s.arg > 0 and $s.values == 1 {
    if (@P@_num $d a $s.arg callback) == 1 {
      for candidate in (@P@_callback $bin $before $word true) {
        if ($candidate.note? == true) { $s.results ++= [$candidate] } else { $s = (@P@_value $d $s $candidate.value $candidate.description $candidate.incomplete) }
      }
    } else if (@P@_num $d a $s.arg parser) == 1 {
      let input = ($word | str substring ($s.prefix | str length --utf-8-bytes)..)
      let index = (@P@_get $d a $s.arg parserInputs | enumerate | where {|entry| $entry.item == $input } | get -o 0.index)
      if $index != null {
        let row = (@P@_get $d a $s.arg parserRows | get $index); let incomplete = (@P@_get $d p $row incomplete)
        for name in (@P@_get $d p $row names) { $s = (@P@_value $d $s ($s.prefix + $name) '' ($name in $incomplete)) }
      }
    } else {
      let incomplete = (@P@_get $d a $s.arg incomplete)
      for line in (@P@_get $d a $s.arg lines) {
        let fields = ($line | split row (char tab))
        $s = (@P@_value $d $s ($s.prefix + $fields.0) ($fields | get -o 1 | default '') ($fields.0 in $incomplete))
      }
    }
    let template = ((@P@_get $d a $s.arg template).0)
    if ($template | is-not-empty) {
      let path = ($word | str substring ($s.prefix | str length --utf-8-bytes)..)
      let source = if $template == folders { 'directory' } else { 'path' }
      for candidate in ($path | commandline complete --type $source --detailed) {
        let name = ($candidate | get -o display_override | default (@P@_unquote $candidate.value))
        let full = ($s.prefix + $name)
        $s = (@P@_value $d $s $full '' ($candidate.kind == directory))
        $s.results = ($s.results | each {|item| if $item.value == $full { $item | merge {path: true} } else { $item } })
      }
    }
  }
  if $s.required == 0 and ($s.prefix | is-empty) {
    if $s.submode > 0 {
      mut taken = []
      for id in ($s.children ++ $s.inherited) {
        for name in (@P@_get $d c $id names) {
          if ($id in $s.children or $name not-in $taken) and (@P@_num $d c $id hidden) == 0 and ($s.values == 1 or $s.nonposix == 1 or (($word | is-not-empty) and ($name | str starts-with $word))) {
            $s = (@P@_add $s $name ((@P@_get $d c $id description).0) false)
          }
          $taken ++= [$name]
        }
      }
    }
    mut gate = ($s.nonposix == 1)
    if $s.allowed == 1 and ($word | is-not-empty) and not $gate {
      for id in $s.options {
        if not (@P@_usable $d $s $id true) { continue }
        for name in (@P@_get $d o $id names) {
          if ($name | str starts-with $word) and (@P@_resolve $d $s $name) == $id and ($s.submode == 0 or (@P@_subcommand $d $s $name $s.submode) == 0) { $gate = true }
        }
      }
    }
    if $s.allowed == 1 and $gate {
      for phase in [1 0] {
        for id in ($s.local ++ $s.persistent) {
          if (@P@_num $d o $id hidden) == 1 or (@P@_num $d o $id required) != $phase or not (@P@_usable $d $s $id) { continue }
          for name in (@P@_get $d o $id names) {
            if (@P@_resolve $d $s $name) != $id or ($s.submode > 0 and (@P@_subcommand $d $s $name $s.submode) > 0) { continue }
            mut separator = ''
            if (@P@_num $d o $id min) != 0 {
              if (@P@_num $d o $id anySeparator) == 1 { $separator = ($s.separators | get -o 0 | default '=') } else {
                $separator = ((@P@_get $d o $id separator).0)
                if ($separator | is-empty) and $s.nonposix == 0 and $name in ['-' '+'] { continue }
              }
            }
            $s = (@P@_add $s ($name + $separator) ((@P@_get $d o $id description).0) ($separator | is-not-empty))
          }
        }
      }
    }
  }
  $s.results
}

def @P@_matches [] { {completions: ($env | get @P@_matches), options: {filter: true}} }
def @P@_match [context: string, value: string@@P@_matches] {}

let @P@_data = (@DATA@ | from json)
let @P@_previous = $env.config.completions.external.completer?
# Preserve the previous completer's requested inputs, including legacy spans.
let @P@_parameters = if $@P@_previous == null { [] } else {
  try { view source $@P@_previous | parse --regex '^\{\|(?<params>[^|]*)\|' | get 0.params | parse --regex '(?<name>[A-Za-z_][A-Za-z0-9_-]*)(?:\s*:\s*[^,\s]+)?' | get name } catch { [spans] }
}
$env.config.completions.external.completer = {|token, place, buffer|
  let words = $place.command
  if ((@P@_unquote $words.0) | path basename) not-in [@NAMES@] {
    if $@P@_previous == null { return null }
    let args = ($@P@_parameters | enumerate | each {|param|
      match $param.item { token => $token, place => $place, buffer => $buffer, _ => { if $param.index == 0 { $words } else { $place.cursor } } }
    })
    return (do $@P@_previous ...$args)
  }
  let found = (@P@_candidates $@P@_data $words)
  let notes = ($found | where {|candidate| $candidate.note? == true })
  let candidates = ($found | where {|candidate| $candidate.note? != true } | each {|candidate| {
    value: (@P@_quote $candidate.value), display_override: $candidate.value, description: $candidate.description,
    append_whitespace: (not $candidate.incomplete), path: ($candidate | get -o path | default false)
  }})
  # Give Nu a decoded argument so its own matcher also handles embedded quotes.
  let context = ($words | to json --raw | to json --raw)
  let input = ('@P@_match ' + $context + ' ' + ((@P@_unquote ($words | last)) | to json --raw))
  let values = ($candidates | where not path | reject path)
  let paths = ($candidates | where path | reject path)
  let matches = (with-env {'@P@_matches': $values} { $input | commandline complete --detailed })
  let completions = (($matches | each {|entry| $entry | reject -o span}) ++ $paths)
  # A note can only show in the menu beside other completions. Choosing it
  # gives back the word as it was. Alone, Nu would put it in the line unseen.
  let notes = if ($completions | is-empty) { [] } else {
    $notes | each {|note| {value: ($words | last), display_override: 'out of date', description: $note.description, append_whitespace: false} }
  }
  {completions: ($completions ++ $notes), options: {filter: false}}
}
`;
