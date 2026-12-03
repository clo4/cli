/**
 * Native Zsh completion, imported only by the `completion zsh` subcommand.
 * Static spec metadata stays in the shell; application values and unloaded
 * command trees use the existing completion callback protocol.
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

/** Generate sourceable and autoloadable Zsh completion without entering loaders. */
export function zshScript(spec: Spec): string {
  const prefix = completionName(spec.name, "zsh");
  const data: string[] = [];
  compileCompletionSpec(spec, {
    data(group, id, field, values) {
      data.push(
        `  local -a ${prefix}_${group}_${id}_${field}=( ${values.map((v) => quote(String(v))).join(" ")} )`,
      );
    },
  });
  return [
    `#compdef ${spec.name.replace(/[\r\n]/g, " ")}`,
    `# Native Zsh completions. Load fresh output during shell startup.`,
    runtime
      .replaceAll("@P@", prefix)
      .replaceAll("@{", "${")
      .replace("@PROTOCOL@", String(completionProtocol))
      .replace("@VERSION@", quote(scriptVersion(spec)))
      .replaceAll("@OUTDATED@", String(outdatedExitCode))
      .replaceAll("@MISMATCH@", String(versionMismatchExitCode))
      .replace("@DATA@", data.join("\n")),
    `if (( \${+compstate} )); then`,
    `  ${prefix}_complete "$@"`,
    `else`,
    `  compdef ${prefix}_complete ${quote(spec.name)}`,
    `fi`,
    "",
  ].join("\n");
}

export const zshCommand: Subcommand = {
  name: "zsh",
  description: "Print native Zsh completions",
  action({ path }) {
    print(zshScript(path[0]));
  },
};

// Helpers share one completion invocation's local state through Zsh's dynamic
// scoping. Indirect reads use only compiler-assigned IDs, never executable spec
// text. Candidates go to _describe and _files without eval or shell expansion.
const runtime = String.raw`
function @P@_get {
  local parameter="@P@_$1_$2_$3"
  reply=( "@{(@P)parameter}" )
}

function @P@_resolve {
  local -i id i
  local -a reply
  REPLY=0
  for (( i=@{#_cli_options}; i>0; i-- )); do
    id=$_cli_options[i]
    @P@_get o $id names
    if (( @{reply[(Ie)$1]} )); then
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
  for id in $ids; do
    @P@_get o $id persistent
    if (( reply[1] )); then
      _cli_persistent+=( $id )
    else
      _cli_local+=( $id )
    fi
  done
  _cli_options=( $_cli_persistent $_cli_local )
  @P@_get c $1 children; _cli_children=( "@{reply[@]}" )
  @P@_get c $1 flagsArePosixNoncompliant
  (( @{#reply} )) && _cli_nonposix=$reply[1]
  @P@_get c $1 optionsMustPrecedeArguments
  (( @{#reply} )) && _cli_ordered=$reply[1]
  @P@_get c $1 subcommandsMatchUniquePrefix
  (( @{#reply} )) && _cli_unique=$reply[1]
  @P@_get c $1 hasSeparators
  if (( reply[1] )); then
    @P@_get c $1 separators; _cli_separators=( "@{reply[@]}" )
  fi
  @P@_get c $1 lazy; _cli_fallback=$reply[1]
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
  for id in $_cli_children $_cli_inherited; do
    @P@_get c $id names
    if (( @{reply[(Ie)$word]} )); then
      REPLY=$id
      return
    fi
  done
  if (( mode == 2 && _cli_unique )) && [[ -n $word ]]; then
    for id in $_cli_children; do
      @P@_get c $id hidden
      (( reply[1] )) && continue
      @P@_get c $id names
      for name in "@{reply[@]}"; do
        if [[ $name == "$word"* ]]; then
          (( @{matches[(Ie)$id]} )) || matches+=( $id )
        fi
      done
    done
    (( @{#matches} == 1 )) && REPLY=$matches[1]
  fi
  return 0
}

# Inspect a token without consuming it. Unknown short uses have ID zero.
function @P@_classify {
  local word=$1 name rest next sep before
  local first=$word[1] two=$word[1,2]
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
        @P@_get o $dash hasArgs; size=$reply[1]
      fi
      if (( dash && size != 0 && id == 0 )); then
        _cli_uses=( $dash )
        _cli_attach=2
      else
        for (( char=2; char<=length; char++ )); do
          name="$first$word[char]"
          @P@_resolve "$name"; id=$REPLY
          _cli_uses+=( $id )
          if (( id && char < length )); then
            rest=$word[char+1,-1]
            _cli_separator=''
            for sep in "@{_cli_separators[@]}"; do
              if [[ $rest == "$sep"* ]]; then
                _cli_separator=$sep
                break
              fi
            done
            next="$first$word[char+1]"
            @P@_resolve "$next"
            next=$REPLY
            @P@_get o $id hasArgs
            if (( reply[1] != 0 )) || { [[ -n $_cli_separator ]] && (( next == 0 )); }; then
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
      (( at )) && name=$word[1,at-1]
      @P@_resolve "$name"; id=$REPLY
      if (( id || ! _cli_nonposix )); then
        _cli_kind=options
        _cli_uses=( $id )
        (( id && at )) && _cli_attach=$(( at + @{#_cli_separator} ))
      fi
    fi
  fi
  [[ $_cli_kind == options ]] && (( _cli_uses[1] )) && return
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
  @P@_get o $id key; key=$reply[1]
  if (( ! @{+_cli_seen[$key]} )); then
    _cli_seen[$key]=1
    @P@_get o $id excludes; excludes=( "@{reply[@]}" )
    for name in "@{excludes[@]}"; do
      @P@_resolve "$name"; excluded=$REPLY
      if (( excluded )); then
        @P@_get o $excluded key
        _cli_blocked[$reply[1]]=1
      fi
    done
  fi
  @P@_get o $id repeat; repeat=$reply[1]
  if (( repeat )); then
    _cli_repeated[$key]=$(( @{_cli_repeated[$key]:-0} + 1 ))
  fi
  _cli_open=$id
  _cli_valueindex=1
  @P@_get o $id min; _cli_min=$reply[1]
  @P@_get o $id max; _cli_max=$reply[1]
  @P@_get o $id anySeparator
  if (( reply[1] )); then
    _cli_max=0
  else
    @P@_get o $id separator
    [[ -n $reply[1] ]] && _cli_max=0
  fi
  return 0
}

function @P@_usable {
  local -i id=$1 key repeat excluded
  local name
  local -a reply excludes
  @P@_get o $id key; key=$reply[1]
  @P@_get o $id repeat; repeat=$reply[1]
  (( repeat == 0 && @{+_cli_seen[$key]} )) && return 1
  (( repeat > 0 && @{_cli_repeated[$key]:-0} >= repeat )) && return 1
  (( @{+_cli_blocked[$key]} )) && return 1
  @P@_get o $id excludes; excludes=( "@{reply[@]}" )
  for name in "@{excludes[@]}"; do
    @P@_resolve "$name"; excluded=$REPLY
    if (( excluded )); then
      @P@_get o $excluded key
      (( @{+_cli_seen[$reply[1]]} )) && return 1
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
  if (( index <= @{#ids} )); then
    _cli_arg=$ids[index]
  elif (( @{#ids} )); then
    @P@_get a $ids[-1] variadic
    (( reply[1] )) && _cli_arg=$ids[-1]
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
        for id in $_cli_children; do
          @P@_get c $id persistent
          (( reply[1] )) && persistent+=( $id )
        done
        _cli_inherited=( $persistent $_cli_inherited )
        _cli_max=0 _cli_min=0
        @P@_scope $_cli_target
        (( _cli_fallback )) && break
        ;;
      options)
        for id in $_cli_uses; do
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
  if [[ $_cli_kind == options ]] && (( _cli_attach )); then
    id=$_cli_uses[-1]
    @P@_get o $id args
    local -a ids=( "@{reply[@]}" )
    @P@_get o $id separator
    local required=$reply[1]
    @P@_get o $id anySeparator
    local -i accepts=0
    if (( reply[1] )); then
      [[ -n $_cli_separator ]] && accepts=1
    elif [[ -z $required || $required == "$_cli_separator" ]]; then
      accepts=1
    fi
    if (( @{#ids} && accepts )); then
      _cli_arg=$ids[1]
      _cli_prefix=$_cli_word[1,_cli_attach-1]
    fi
  fi
  return 0
}

function @P@_add {
  local name=$1 desc=$2 open=$3
  [[ -z $name || $name == *[$'\t\r\n']* ]] && return
  (( @{+_cli_offered[$name]} )) && return
  _cli_offered[$name]=1
  _cli_names+=( "$name" )
  name=@{name//\\/\\\\}
  name=@{name//:/\\:}
  desc=@{desc//\\/\\\\}
  [[ -n $desc ]] && name+=":$desc"
  if (( open )); then
    _cli_incomplete+=( "$name" )
  else
    _cli_whole+=( "$name" )
  fi
  return 0
}

function @P@_value {
  if [[ -z $_cli_prefix ]] && (( ! _cli_required && _cli_submode )); then
    @P@_subcommand "$1" 1
    (( REPLY )) && return
  fi
  @P@_add "$@"
}

# Sets reply to the lines the CLI gives. A CLI that says this script is out of
# date gives a message first, shown above the completions.
function @P@_callback {
  reply=()
  command -v -- "$_cli_bin" >/dev/null 2>&1 || return
  local -x SHELL_COMPLETION_GENERATOR=zsh SHELL_COMPLETION_PROTOCOL=@PROTOCOL@
  local -x SHELL_COMPLETION_CLI_VERSION=@VERSION@
  local -a flags=( --shell zsh )
  [[ $1 == values ]] && flags+=( --values-only )
  local output
  output=$(command "$_cli_bin" completion complete "@{flags[@]}" -- "@{_cli_before[@]}" "$_cli_word" 2>/dev/null)
  local -i code=$?
  reply=( "@{(@f)output}" )
  if (( code == @OUTDATED@ || code == @MISMATCH@ )); then
    [[ -n $reply[1] ]] && _message -r "$reply[1]"
    if (( code == @OUTDATED@ )); then
      reply=()
    else
      reply[1]=()
    fi
  fi
}

function @P@_values {
  (( _cli_arg )) || return
  local -a reply lines incomplete
  local line name desc open
  @P@_get a $_cli_arg callback
  if (( reply[1] )); then
    @P@_callback values
    lines=( "@{reply[@]}" )
    for line in "@{lines[@]}"; do
      [[ $line == *$'\t'*$'\t'* ]] || continue
      name=@{line%%$'\t'*}
      line=@{line#*$'\t'}
      desc=@{line%$'\t'*}
      open=@{line##*$'\t'}
      @P@_value "$name" "$desc" "$open"
    done
  else
    @P@_get a $_cli_arg parser
    if (( reply[1] )); then
      local word=@{_cli_word#"$_cli_prefix"}
      @P@_get a $_cli_arg parserInputs
      local -i index=@{reply[(Ie)$word]}
      if (( index )); then
        @P@_get a $_cli_arg parserRows
        local -i row=$reply[index]
        @P@_get p $row incomplete; incomplete=( "@{reply[@]}" )
        @P@_get p $row names
        for name in "@{reply[@]}"; do
          open=0
          (( @{incomplete[(Ie)$name]} )) && open=1
          @P@_value "$_cli_prefix$name" '' "$open"
        done
      fi
      return
    fi
    @P@_get a $_cli_arg incomplete; incomplete=( "@{reply[@]}" )
    @P@_get a $_cli_arg lines; lines=( "@{reply[@]}" )
    for line in "@{lines[@]}"; do
      name=@{line%%$'\t'*}
      desc=''
      [[ $line == *$'\t'* ]] && desc=@{line#*$'\t'}
      open=0
      (( @{incomplete[(Ie)$name]} )) && open=1
      @P@_value "$_cli_prefix$name" "$desc" "$open"
    done
  fi
}

function @P@_structure {
  (( _cli_required )) && return
  [[ -n $_cli_prefix ]] && return
  local -i id owner required phase open
  local -a reply ids names
  local -A taken
  local name desc separator
  if (( _cli_submode )); then
    for id in $_cli_children $_cli_inherited; do
      @P@_get c $id names; names=( "@{reply[@]}" )
      @P@_get c $id hidden; owner=$reply[1]
      @P@_get c $id description; desc=$reply[1]
      for name in "@{names[@]}"; do
        # Own duplicate names are offered in definition order. Inherited
        # names are shadowed by any nearer command, including hidden ones.
        if (( @{_cli_children[(Ie)$id]} || ! @{+taken[$name]} )); then
          (( owner )) || @P@_add "$name" "$desc" 0
        fi
        taken[$name]=1
      done
    done
  fi
  (( _cli_allowed )) || return
  # Match the parser's local-before-persistent and required-first ordering.
  for phase in 1 0; do
    for id in $_cli_local $_cli_persistent; do
      @P@_get o $id hidden; (( reply[1] )) && continue
      @P@_get o $id required; (( reply[1] == phase )) || continue
      @P@_usable $id || continue
      @P@_get o $id names; names=( "@{reply[@]}" )
      @P@_get o $id description; desc=$reply[1]
      for name in "@{names[@]}"; do
        @P@_resolve "$name"; (( REPLY == id )) || continue
        if (( _cli_submode )); then
          @P@_subcommand "$name" $_cli_submode
          (( REPLY )) && continue
        fi
        separator='' open=0
        @P@_get o $id min
        if (( reply[1] != 0 )); then
          @P@_get o $id anySeparator
          if (( reply[1] )); then
            separator=@{_cli_separators[1]:-=}
          else
            @P@_get o $id separator; separator=$reply[1]
            [[ -z $separator && $_cli_nonposix == 0 && $name == [-+] ]] && continue
          fi
          [[ -n $separator ]] && open=1
        fi
        @P@_add "$name$separator" "$desc" "$open"
      done
    done
  done
}

function @P@_files {
  (( _cli_arg )) || return
  local -a reply ignored
  @P@_get a $_cli_arg template
  local template=$reply[1] name
  [[ -n $template ]] || return
  # Keep the shell's path handling, quoting, directory suffixes and styles.
  local PREFIX=$PREFIX IPREFIX=$IPREFIX SUFFIX=$SUFFIX ISUFFIX=$ISUFFIX
  if [[ -n $_cli_prefix ]]; then
    compset -P "@{(b)_cli_prefix}" || return
  fi
  for name in "@{_cli_names[@]}"; do
    [[ -n $_cli_prefix ]] && name=@{name#"$_cli_prefix"}
    ignored+=( "@{(b)name}" )
  done
  if (( _cli_submode && ! _cli_required )) && [[ -z $_cli_prefix ]]; then
    local -i id
    for id in $_cli_children $_cli_inherited; do
      @P@_get c $id names
      for name in "@{reply[@]}"; do
        ignored+=( "@{(b)name}" )
      done
    done
  fi
  if [[ $template == folders ]]; then
    _files -/ -F ignored
  else
    _files -F ignored
  fi
}

function @P@_complete {
  emulate -L zsh
  setopt extendedglob
  local -a reply _cli_before _cli_persistent _cli_local _cli_options _cli_children _cli_inherited _cli_uses
  local -a _cli_separators=( '=' ) _cli_whole _cli_incomplete _cli_names
  local -A _cli_seen _cli_repeated _cli_blocked _cli_offered
  local REPLY
  local -i _cli_command=1 _cli_position=1 _cli_found=0 _cli_ended=0 _cli_allowed=1
  local -i _cli_open=0 _cli_valueindex=1 _cli_min=0 _cli_max=0 _cli_nonposix=0 _cli_ordered=0 _cli_unique=0
  local -i _cli_target=0 _cli_attach=0 _cli_arg=0 _cli_submode=0 _cli_required=0 _cli_fallback=0 ret=1
  local _cli_kind _cli_separator _cli_prefix='' _cli_word="@{(Q)PREFIX}@{(Q)SUFFIX}" _cli_bin="@{(Q)words[1]}"
  if (( CURRENT > 2 )); then
    _cli_before=( "@{(@Q)words[2,CURRENT-1]}" )
  fi
@DATA@
  @P@_state
  if (( _cli_fallback )); then
    @P@_callback all
    local -a lines=( "@{reply[@]}" )
    local line
    for line in "@{lines[@]}"; do
      if [[ $line == *$'\t' ]]; then
        _cli_incomplete+=( "@{line%$'\t'}" )
      else
        _cli_whole+=( "$line" )
      fi
    done
  else
    @P@_values
    @P@_structure
    @P@_files && ret=0
  fi
  _describe -t values "$_cli_bin" _cli_whole -- _cli_incomplete -S '' && ret=0
  return ret
}
`;
