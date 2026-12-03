/**
 * Native Bash completion, imported only by `completion bash`.
 * Static specs and finite parser grammars run in Bash; application values and
 * unloaded command trees use the internal completion callback protocol.
 *
 * @module
 */
import type { Spec, Subcommand } from "../types.js";
import { compileCompletionSpec } from "./native.js";
import { print } from "../util.js";

import {
  completionName,
  completionProtocol,
  outdatedExitCode,
  scriptVersion,
  versionMismatchExitCode,
} from "./shell.js";

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Generate Bash 3.2-compatible completion without entering lazy loaders. */
export function bashScript(spec: Spec): string {
  const prefix = completionName(spec.name, "bash");
  const data: string[] = [];
  compileCompletionSpec(spec, {
    data(group, id, field, values) {
      data.push(
        `  local -a ${prefix}_${group}_${id}_${field}=( ${values.map((v) => quote(String(v))).join(" ")} )`,
      );
    },
  });
  return [
    `# Native Bash completions for ${spec.name.replace(/[\r\n]/g, " ")}. Load fresh output during shell startup.`,
    runtime
      .replaceAll("@P@", prefix)
      .replaceAll("@{", "${")
      .replace("@PROTOCOL@", String(completionProtocol))
      .replace("@VERSION@", quote(scriptVersion(spec)))
      .replaceAll("@OUTDATED@", String(outdatedExitCode))
      .replaceAll("@MISMATCH@", String(versionMismatchExitCode))
      .replace("@DATA@", data.join("\n")),
    `complete -o nospace -F ${prefix}_complete -- ${quote(spec.name)}`,
    "",
  ].join("\n");
}

export const bashCommand: Subcommand = {
  name: "bash",
  description: "Print native Bash completions",
  action({ path }) {
    print(bashScript(path[0]));
  },
};

// All state is local to one completion invocation, shared through Bash's dynamic
// scoping. Indexed arrays and indirection work on Bash 3.2. Neither spec text nor
// command-line words are evaluated as shell code.
const runtime = String.raw`
function @P@_get {
  local parameter="@P@_$1_$2_$3[@]"
  reply=( "@{!parameter}" )
}

function @P@_contains {
  local wanted=$1 value
  shift
  for value in "$@"; do
    [[ $value == "$wanted" ]] && return 0
  done
  return 1
}

# Remove shell quotes without evaluating expansions, substitutions or commands.
# The last opening quote also tells Readline how a reply needs to be escaped.
function @P@_unquote {
  local input=$1 char next quote=''
  local -i i
  REPLY=''
  _cli_quotedprefix=''
  for (( i=0; i<@{#input}; i++ )); do
    char=@{input:i:1}
    if [[ $quote == "'" ]]; then
      if [[ $char == "'" ]]; then quote=''; else REPLY+=$char; fi
    elif [[ $char == '"' || $char == "'" ]] && [[ -z $quote ]]; then
      quote=$char
      _cli_quotedprefix=$REPLY
    elif [[ $char == '"' && $quote == '"' ]]; then
      quote=''
    elif [[ $char == \\ ]]; then
      next=@{input:i+1:1}
      if [[ -z $quote || $next == \\ || $next == '"' || $next == '$' || $next == $'\x60' || $next == $'\n' ]]; then
        (( i++ ))
        [[ $next == $'\n' ]] || REPLY+=$next
      else
        REPLY+=$char
      fi
    else
      REPLY+=$char
    fi
  done
  _cli_quote=$quote
}

# Rejoin the pieces Readline splits at = and :, retaining the prefix that
# Readline will leave in place when it replaces only the final piece.
function @P@_words {
  local -a words=()
  local rest=$COMP_LINE piece last='' before=''
  local -i i joined
  for (( i=0; i<=COMP_CWORD; i++ )); do
    piece=@{COMP_WORDS[i]}
    joined=0
    if (( i > 0 )) && [[ $rest != [[:space:]]* ]] && [[ $piece =~ ^[=:]+$ || $last =~ ^[=:]+$ ]]; then
      joined=1
    fi
    rest=@{rest#"@{rest%%[![:space:]]*}"}
    rest=@{rest#"$piece"}
    if (( joined )); then
      before=@{words[@{#words[@]}-1]}
      words[@{#words[@]}-1]="$before$piece"
    else
      before=''
      words+=( "$piece" )
    fi
    last=$piece
  done
  [[ $last =~ ^[=:]+$ ]] && before=@{words[@{#words[@]}-1]}
  if (( BASH_VERSINFO[0] < 4 )) && [[ $last != [\"\']* ]]; then
    piece=''
    [[ $COMP_WORDBREAKS == *=* ]] && piece+='='
    [[ $COMP_WORDBREAKS == *:* ]] && piece+=':'
    if [[ -n $piece && $last == *[$piece]* ]]; then
      before=@{last%"@{last##*[$piece]}"}
    fi
  fi
  @P@_unquote "$before"; _cli_replace=$REPLY
  @P@_unquote "@{words[0]}"; _cli_bin=$REPLY
  for (( i=1; i<@{#words[@]}-1; i++ )); do
    @P@_unquote "@{words[i]}"; _cli_before+=( "$REPLY" )
  done
  @P@_unquote "@{words[@{#words[@]}-1]}"; _cli_word=$REPLY
  if [[ -n $_cli_quote ]] && (( @{#_cli_quotedprefix} > @{#_cli_replace} )); then
    _cli_replace=$_cli_quotedprefix
  fi
}

function @P@_resolve {
  local -i id i
  local -a reply
  REPLY=0
  for (( i=@{#_cli_options[@]}-1; i>=0; i-- )); do
    id=@{_cli_options[i]}
    @P@_get o $id names
    if @P@_contains "$1" "@{reply[@]}"; then
      REPLY=$id
      return
    fi
  done
}

function @P@_scope {
  _cli_command=$1
  local -i id
  local -a reply
  _cli_local=()
  @P@_get c $1 options
  local -a ids=( "@{reply[@]}" )
  for id in "@{ids[@]}"; do
    @P@_get o $id persistent
    if (( reply[0] )); then
      _cli_persistent+=( $id )
    else
      _cli_local+=( $id )
    fi
  done
  _cli_options=( "@{_cli_persistent[@]}" "@{_cli_local[@]}" )
  @P@_get c $1 children; _cli_children=( "@{reply[@]}" )
  @P@_get c $1 flagsArePosixNoncompliant
  (( @{#reply[@]} )) && _cli_nonposix=@{reply[0]}
  @P@_get c $1 optionsMustPrecedeArguments
  (( @{#reply[@]} )) && _cli_ordered=@{reply[0]}
  @P@_get c $1 subcommandsMatchUniquePrefix
  (( @{#reply[@]} )) && _cli_unique=@{reply[0]}
  @P@_get c $1 hasSeparators
  if (( reply[0] )); then
    @P@_get c $1 separators; _cli_separators=( "@{reply[@]}" )
  fi
  @P@_get c $1 lazy; _cli_fallback=@{reply[0]}
}

function @P@_room {
  (( _cli_max == -1 || _cli_valueindex <= _cli_max ))
}

function @P@_submode {
  _cli_submode=0
  (( _cli_found || _cli_ended || _cli_valueindex <= _cli_min || _cli_max == -1 )) && return
  _cli_submode=2
  @P@_room && _cli_submode=1
  return 0
}

function @P@_subcommand {
  local word=$1 name
  local -i id mode=$2
  local -a reply matches
  REPLY=0
  for id in "@{_cli_children[@]}" "@{_cli_inherited[@]}"; do
    @P@_get c $id names
    if @P@_contains "$word" "@{reply[@]}"; then
      REPLY=$id
      return
    fi
  done
  if (( mode == 2 && _cli_unique )) && [[ -n $word ]]; then
    for id in "@{_cli_children[@]}"; do
      @P@_get c $id hidden
      (( reply[0] )) && continue
      @P@_get c $id names
      for name in "@{reply[@]}"; do
        if [[ $name == "$word"* ]]; then
          @P@_contains "$id" "@{matches[@]}" || matches+=( $id )
        fi
      done
    done
    (( @{#matches[@]} == 1 )) && REPLY=@{matches[0]}
  fi
  return 0
}

# Inspect a token without consuming it. Unknown short uses have ID zero.
function @P@_classify {
  local word=$1 name rest next sep before
  local first=@{word:0:1} two=@{word:0:2}
  local -i id dash char length=@{#1} at=0 index size
  local -a reply
  _cli_kind=argument
  _cli_uses=()
  _cli_attach=0
  _cli_separator=''
  (( _cli_ended )) && return
  if [[ $word == -- ]] && (( _cli_allowed )); then
    _cli_kind=separator
    return
  fi
  @P@_submode
  if (( _cli_submode )); then
    @P@_subcommand "$word" $_cli_submode
    _cli_target=$REPLY
    if (( _cli_target )); then
      _cli_kind=command
      return
    fi
  fi
  if (( _cli_allowed )); then
    if (( ! _cli_nonposix && length > 1 )) && [[ $first == [-+] && $two != -- ]]; then
      @P@_resolve "$first"; dash=$REPLY
      @P@_resolve "$two"; id=$REPLY
      size=0
      if (( dash )); then
        @P@_get o $dash hasArgs; size=@{reply[0]}
      fi
      if (( dash && size != 0 && id == 0 )); then
        _cli_uses=( $dash )
        _cli_attach=2
      else
        for (( char=2; char<=length; char++ )); do
          name="$first@{word:char-1:1}"
          @P@_resolve "$name"; id=$REPLY
          _cli_uses+=( $id )
          if (( id && char < length )); then
            rest=@{word:char}
            _cli_separator=''
            for sep in "@{_cli_separators[@]}"; do
              if [[ $rest == "$sep"* ]]; then
                _cli_separator=$sep
                break
              fi
            done
            next="$first@{word:char:1}"
            @P@_resolve "$next"
            next=$REPLY
            @P@_get o $id hasArgs
            if (( reply[0] != 0 )) || { [[ -n $_cli_separator ]] && (( next == 0 )); }; then
              _cli_attach=$(( char + 1 + @{#_cli_separator} ))
              break
            fi
          fi
        done
      fi
      _cli_kind=options
    elif (( _cli_nonposix )) || { (( length > 2 )) && [[ $two == -- ]]; }; then
      for sep in "@{_cli_separators[@]}"; do
        if [[ $word == *"$sep"* ]]; then
          before=@{word%%"$sep"*}
          index=$(( @{#before} + 1 ))
          if (( ! at || index < at || ( index == at && @{#sep} > @{#_cli_separator} ) )); then
            at=$index
            _cli_separator=$sep
          fi
        fi
      done
      name=$word
      (( at )) && name=@{word:0:at-1}
      @P@_resolve "$name"; id=$REPLY
      if (( id || ! _cli_nonposix )); then
        _cli_kind=options
        _cli_uses=( $id )
        (( id && at )) && _cli_attach=$(( at + @{#_cli_separator} ))
      fi
    fi
  fi
  [[ $_cli_kind == options ]] && (( _cli_uses[0] )) && return
  if @P@_room; then
    _cli_kind=value
    _cli_attach=0
  fi
  return 0
}

function @P@_use {
  local -i id=$1 key excluded repeat
  local name
  local -a reply excludes
  @P@_get o $id key; key=@{reply[0]}
  if (( ! _cli_seen[key] )); then
    _cli_seen[$key]=1
    @P@_get o $id excludes; excludes=( "@{reply[@]}" )
    for name in "@{excludes[@]}"; do
      @P@_resolve "$name"; excluded=$REPLY
      if (( excluded )); then
        @P@_get o $excluded key
        _cli_blocked[@{reply[0]}]=1
      fi
    done
  fi
  @P@_get o $id repeat; repeat=@{reply[0]}
  if (( repeat )); then
    _cli_repeated[$key]=$(( _cli_repeated[key] + 1 ))
  fi
  _cli_open=$id
  _cli_valueindex=1
  @P@_get o $id min; _cli_min=@{reply[0]}
  @P@_get o $id max; _cli_max=@{reply[0]}
  @P@_get o $id anySeparator
  if (( reply[0] )); then
    _cli_max=0
  else
    @P@_get o $id separator
    [[ -n @{reply[0]} ]] && _cli_max=0
  fi
  return 0
}

function @P@_usable {
  local -i id=$1 key repeat excluded
  local name
  local -a reply excludes
  @P@_get o $id key; key=@{reply[0]}
  @P@_get o $id repeat; repeat=@{reply[0]}
  if [[ @{2-} != gate ]] && (( repeat == 0 && _cli_seen[key] )); then return 1; fi
  (( repeat > 0 && _cli_repeated[key] >= repeat )) && return 1
  (( _cli_blocked[key] )) && return 1
  @P@_get o $id excludes; excludes=( "@{reply[@]}" )
  for name in "@{excludes[@]}"; do
    @P@_resolve "$name"; excluded=$REPLY
    if (( excluded )); then
      @P@_get o $excluded key
      (( _cli_seen[reply[0]] )) && return 1
    fi
  done
  return 0
}

function @P@_argument {
  local -i index=$_cli_position
  local -a reply ids
  _cli_arg=0
  if @P@_room; then
    @P@_get o $_cli_open args
    index=$_cli_valueindex
  else
    @P@_get c $_cli_command args
  fi
  ids=( "@{reply[@]}" )
  if (( index <= @{#ids[@]} )); then
    _cli_arg=@{ids[index-1]}
  elif (( @{#ids[@]} )); then
    @P@_get a @{ids[@{#ids[@]}-1]} variadic
    (( reply[0] )) && _cli_arg=@{ids[@{#ids[@]}-1]}
  fi
  return 0
}

function @P@_state {
  local token
  local -i id
  local -a reply persistent
  @P@_scope 1
  for token in "@{_cli_before[@]}"; do
    @P@_classify "$token"
    case $_cli_kind in
      value) (( _cli_valueindex++ ));;
      command)
        persistent=()
        for id in "@{_cli_children[@]}"; do
          @P@_get c $id persistent
          (( reply[0] )) && persistent+=( $id )
        done
        _cli_inherited=( "@{persistent[@]}" "@{_cli_inherited[@]}" )
        _cli_max=0 _cli_min=0
        @P@_scope $_cli_target
        (( _cli_fallback )) && break
        ;;
      options)
        for id in "@{_cli_uses[@]}"; do
          (( id )) && @P@_use $id
        done
        (( _cli_attach )) && { _cli_max=0; _cli_min=0; }
        ;;
      separator) _cli_ended=1 _cli_allowed=0 _cli_max=0 _cli_min=0;;
      argument)
        _cli_found=1
        (( _cli_position++ ))
        (( _cli_ordered )) && _cli_allowed=0
        ;;
    esac
  done
  @P@_argument
  @P@_submode
  @P@_room && (( _cli_valueindex <= _cli_min )) && _cli_required=1
  @P@_classify "$_cli_word"
  if (( ! _cli_nonposix && ! _cli_required )) && [[ $_cli_kind == options || $_cli_kind == separator ]]; then
    _cli_values=0
  fi
  if [[ $_cli_kind == options ]] && (( _cli_attach )); then
    id=@{_cli_uses[@{#_cli_uses[@]}-1]}
    @P@_get o $id args
    local -a ids=( "@{reply[@]}" )
    @P@_get o $id separator
    local required=@{reply[0]}
    @P@_get o $id anySeparator
    local -i accepts=0
    if (( reply[0] )); then
      [[ -n $_cli_separator ]] && accepts=1
    elif [[ -z $required || $required == "$_cli_separator" ]]; then
      accepts=1
    fi
    if (( @{#ids[@]} && accepts )); then
      _cli_arg=@{ids[0]}
      _cli_prefix=@{_cli_word:0:_cli_attach-1}
      _cli_values=1
    fi
  fi
  return 0
}
function @P@_add {
  local name=$1 open=$2
  [[ -z $name || $name == *[$'\t\r\n']* ]] && return
  @P@_contains "$name" "@{_cli_names[@]}" && return
  _cli_names+=( "$name" )
  [[ $name == "$_cli_word"* ]] || return
  _cli_matches+=( "$name" )
  _cli_incomplete+=( "$open" )
}

function @P@_value {
  if [[ -z $_cli_prefix ]] && (( ! _cli_required && _cli_submode )); then
    @P@_subcommand "$1" 1
    (( REPLY )) && return
  fi
  @P@_add "$@"
}

# Sets _cli_lines to the lines the CLI gives. A CLI that says this script is
# out of date gives a message first: _cli_message, shown when the script
# speaks another protocol and gets nothing else. For another version, the
# completions still come, and Bash has nowhere to show it beside them.
function @P@_callback {
  _cli_lines=''
  command -v -- "$_cli_bin" >/dev/null 2>&1 || return
  local -a flags=( --shell bash --gate-options --raw )
  [[ $1 == values ]] && flags+=( --values-only )
  local -i code
  _cli_lines=$(SHELL_COMPLETION_GENERATOR=bash SHELL_COMPLETION_PROTOCOL=@PROTOCOL@ SHELL_COMPLETION_CLI_VERSION=@VERSION@ command "$_cli_bin" completion complete "@{flags[@]}" -- "@{_cli_before[@]}" "$_cli_word" 2>/dev/null)
  code=$?
  if (( code == @OUTDATED@ )); then
    _cli_message=$_cli_lines
    _cli_lines=''
  elif (( code == @MISMATCH@ )); then
    if [[ $_cli_lines == *$'\n'* ]]; then _cli_lines=@{_cli_lines#*$'\n'}; else _cli_lines=''; fi
  fi
}

# Readline has no place for a message. Print it above the prompt when Readline
# lists completions there, and print the prompt again when it won't.
function @P@_message {
  local -i count=@{#COMPREPLY[@]}
  local type=@{COMP_TYPE:-}
  # One completion goes into the line, and the first Tab of two lists nothing.
  (( count == 1 )) && return
  [[ $type == 9 ]] && return
  printf '\n%s' "$_cli_message" >&2
  # Bash before 4 has no COMP_TYPE, and menu completion goes straight into the line.
  if (( count == 0 )) || [[ $type != 63 && $type != 33 && $type != 64 ]]; then
    printf '\n' >&2
    # Prompt expansion is new in Bash 4.4.
    if ( : "@{PS1@P}" ) 2>/dev/null; then
      printf '%s' "@{PS1@P}$COMP_LINE" >&2
    else
      printf '%s' "$COMP_LINE" >&2
    fi
  fi
}

function @P@_records {
  local line name
  while IFS= read -r line; do
    [[ $line == *$'\t'*$'\t'* ]] || continue
    name=@{line%%$'\t'*}
    @P@_value "$name" "@{line##*$'\t'}"
  done
}

function @P@_values {
  (( _cli_arg && _cli_values )) || return
  local -a reply lines incomplete
  local line name open word=@{_cli_word#"$_cli_prefix"}
  local -i index row
  @P@_get a $_cli_arg callback
  if (( reply[0] )); then
    @P@_callback values
    @P@_records <<< "$_cli_lines"
  else
    @P@_get a $_cli_arg parser
    if (( reply[0] )); then
      @P@_get a $_cli_arg parserInputs
      for (( index=0; index<@{#reply[@]}; index++ )); do
        if [[ @{reply[index]} == "$word" ]]; then
          @P@_get a $_cli_arg parserRows; row=@{reply[index]}
          @P@_get p $row incomplete; incomplete=( "@{reply[@]}" )
          @P@_get p $row names
          for name in "@{reply[@]}"; do
            open=0
            @P@_contains "$name" "@{incomplete[@]}" && open=1
            @P@_value "$_cli_prefix$name" "$open"
          done
          break
        fi
      done
      return
    fi
    @P@_get a $_cli_arg incomplete; incomplete=( "@{reply[@]}" )
    @P@_get a $_cli_arg lines; lines=( "@{reply[@]}" )
    for line in "@{lines[@]}"; do
      name=@{line%%$'\t'*}
      open=0
      @P@_contains "$name" "@{incomplete[@]}" && open=1
      @P@_value "$_cli_prefix$name" "$open"
    done
  fi
}

function @P@_gate {
  (( _cli_nonposix )) && return 0
  [[ -n $_cli_word ]] || return 1
  local -i id
  local name
  local -a reply names
  for id in "@{_cli_options[@]}"; do
    @P@_usable $id gate || continue
    @P@_get o $id names; names=( "@{reply[@]}" )
    for name in "@{names[@]}"; do
      [[ $name == "$_cli_word"* ]] || continue
      @P@_resolve "$name"; (( REPLY == id )) || continue
      if (( _cli_submode )); then
        @P@_subcommand "$name" $_cli_submode
        (( REPLY )) && continue
      fi
      return 0
    done
  done
  return 1
}

function @P@_structure {
  (( _cli_required )) && return
  [[ -n $_cli_prefix ]] && return
  local -i id owner phase open
  local -a reply names taken=()
  local name separator
  if (( _cli_submode )); then
    for id in "@{_cli_children[@]}" "@{_cli_inherited[@]}"; do
      @P@_get c $id names; names=( "@{reply[@]}" )
      @P@_get c $id hidden; owner=@{reply[0]}
      for name in "@{names[@]}"; do
        if @P@_contains "$id" "@{_cli_children[@]}" || ! @P@_contains "$name" "@{taken[@]}"; then
          if (( ! owner && ( _cli_values || _cli_nonposix ) )) || [[ -n $_cli_word && $name == "$_cli_word"* ]]; then
            (( owner )) || @P@_add "$name" 0
          fi
        fi
        taken+=( "$name" )
      done
    done
  fi
  (( _cli_allowed )) || return
  @P@_gate || return
  for phase in 1 0; do
    for id in "@{_cli_local[@]}" "@{_cli_persistent[@]}"; do
      @P@_get o $id hidden; (( reply[0] )) && continue
      @P@_get o $id required; (( reply[0] == phase )) || continue
      @P@_usable $id || continue
      @P@_get o $id names; names=( "@{reply[@]}" )
      for name in "@{names[@]}"; do
        @P@_resolve "$name"; (( REPLY == id )) || continue
        if (( _cli_submode )); then
          @P@_subcommand "$name" $_cli_submode
          (( REPLY )) && continue
        fi
        separator='' open=0
        @P@_get o $id min
        if (( reply[0] != 0 )); then
          @P@_get o $id anySeparator
          if (( reply[0] )); then
            separator=@{_cli_separators[0]:-=}
          else
            @P@_get o $id separator; separator=@{reply[0]}
            [[ -z $separator && $_cli_nonposix == 0 && $name == [-+] ]] && continue
          fi
          [[ -n $separator ]] && open=1
        fi
        @P@_add "$name$separator" "$open"
      done
    done
  done
}

function @P@_files {
  (( _cli_arg && _cli_values )) || return
  local -a reply
  @P@_get a $_cli_arg template
  local template=@{reply[0]} name word=@{_cli_word#"$_cli_prefix"}
  [[ -n $template ]] || return
  local action=-f
  [[ $template == folders ]] && action=-d
  while IFS= read -r name; do
    if [[ -d $name ]]; then
      @P@_value "$_cli_prefix$name/" 1
    else
      @P@_value "$_cli_prefix$name" 0
    fi
  done < <(compgen "$action" -- "$word")
}

# Escape a reply as Readline will insert it: outside quotes, inside single
# quotes, or inside double quotes. Candidate text is never expanded.
function @P@_escape {
  local value=$1 char
  local -i i
  REPLY=''
  for (( i=0; i<@{#value}; i++ )); do
    char=@{value:i:1}
    if [[ $_cli_quote == "'" ]]; then
      if [[ $char == "'" ]]; then REPLY+="'\\''"; else REPLY+=$char; fi
    elif [[ $_cli_quote == '"' ]]; then
      case $char in
        '"'|'$'|'\'|$'\x60') REPLY+="\\$char";;
        *) REPLY+=$char;;
      esac
    else
      case $char in
        ' '|"'"|'"'|'\'|'$'|$'\x60'|'|'|'&'|';'|'('|')'|'<'|'>'|'{'|'}'|'*'|'?'|'['|'!'|'#'|'~') REPLY+="\\$char";;
        *) REPLY+=$char;;
      esac
    fi
  done
}

function @P@_complete {
  local -a reply=() _cli_before=() _cli_persistent=() _cli_local=() _cli_options=() _cli_children=() _cli_inherited=() _cli_uses=()
  local -a _cli_separators=( '=' ) _cli_matches=() _cli_incomplete=() _cli_names=()
  local -a _cli_seen=() _cli_repeated=() _cli_blocked=()
  local REPLY _cli_kind _cli_separator _cli_prefix='' _cli_word _cli_bin _cli_replace _cli_quote _cli_quotedprefix
  local _cli_lines _cli_message=''
  local -i _cli_command=1 _cli_position=1 _cli_found=0 _cli_ended=0 _cli_allowed=1
  local -i _cli_open=0 _cli_valueindex=1 _cli_min=0 _cli_max=0 _cli_nonposix=0 _cli_ordered=0 _cli_unique=0
  local -i _cli_target=0 _cli_attach=0 _cli_arg=0 _cli_submode=0 _cli_required=0 _cli_fallback=0 _cli_values=1 i
  @P@_words
@DATA@
  @P@_state
  if (( _cli_fallback )); then
    # The application resolves the complete scope of an unloaded subtree.
    _cli_submode=0
    @P@_callback all
    @P@_records <<< "$_cli_lines"
  else
    @P@_values
    @P@_files
    @P@_structure
  fi
  COMPREPLY=()
  local name
  for (( i=0; i<@{#_cli_matches[@]}; i++ )); do
    name=@{_cli_matches[i]#"$_cli_replace"}
    @P@_escape "$name"
    if [[ -z $_cli_quote ]] && (( ! _cli_incomplete[i] )); then REPLY+=' '; fi
    COMPREPLY+=( "$REPLY" )
  done
  # Readline closes an opening quote itself. Let it add a space outside that
  # quote for a whole value; incomplete values continue without a space.
  if [[ -n $_cli_quote ]] && (( @{#COMPREPLY[@]} == 1 && ! _cli_incomplete[0] )); then
    type compopt >/dev/null 2>&1 && compopt +o nospace 2>/dev/null
  fi
  [[ -n $_cli_message ]] && @P@_message
  return 0
}
`;
