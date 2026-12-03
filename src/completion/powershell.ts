/** Native PowerShell completion, loaded only by `completion powershell`. */
import type { Spec, Subcommand } from "../types.js";
import { compileCompletionSpec } from "./native.js";
import {
  completionName,
  completionProtocol,
  outdatedExitCode,
  psQuote,
  scriptVersion,
  versionMismatchExitCode,
} from "./shell.js";
import { print } from "../util.js";

export function powershellScript(spec: Spec): string {
  const prefix = completionName(spec.name, "powershell");
  const data: string[] = [];
  compileCompletionSpec(spec, {
    data(group, id, field, values) {
      data.push(
        `    ${psQuote(`${group}_${id}_${field}`)} = @(${values.map((value) => psQuote(String(value))).join(", ")})`,
      );
    },
  });
  return [
    "# Native PowerShell completions. Load fresh output during shell startup.",
    runtime
      .replaceAll("@P@", prefix)
      .replace("@NAME@", psQuote(spec.name))
      .replace("@PROTOCOL@", String(completionProtocol))
      .replace("@VERSION@", psQuote(scriptVersion(spec)))
      .replaceAll("@OUTDATED@", String(outdatedExitCode))
      .replaceAll("@MISMATCH@", String(versionMismatchExitCode))
      .replace("@DATA@", data.join("\n")),
    "",
  ].join("\n");
}

export const powershellCommand: Subcommand = {
  name: "powershell",
  description: "Print native PowerShell completions",
  action({ path }) {
    print(powershellScript(path[0]));
  },
};

// Helpers are local to one candidate request. State is an ordinal, case-sensitive
// dictionary; user-provided names are never interpreted as patterns or code.
const runtime = String.raw`
function @P@_candidates {
  param([string[]]$before, [string]$word, [string]$bin)
  Set-StrictMode -Off
  $d=@{
@DATA@
  }
  function __get($group, $id, $field) { return ,$d[($group + '_' + $id + '_' + $field)] }
  function __num($group, $id, $field) { return [int](__get $group $id $field)[0] }
  function __resolve([string]$name) {
    for ($i=$s.options.Count-1; $i -ge 0; $i--) {
      $id=$s.options[$i]
      if ((__get o $id names).Contains($name)) { return $id }
    }
    return 0
  }
  function __scope($id) {
    $s.command=$id; $s.local=@()
    foreach ($option in (__get c $id options)) {
      if (__num o $option persistent) { $s.persistent+=@($option) } else { $s.local+=@($option) }
    }
    $s.options=@($s.persistent)+@($s.local)
    $s.children=__get c $id children
    foreach ($pair in @(@('nonposix','flagsArePosixNoncompliant'),@('ordered','optionsMustPrecedeArguments'),@('unique','subcommandsMatchUniquePrefix'))) {
      $configured=__get c $id $pair[1]
      if ($configured.Count) { $s[$pair[0]]=[int]$configured[0] }
    }
    if (__num c $id hasSeparators) { $s.separators=__get c $id separators }
    $s.fallback=__num c $id lazy
  }
  function __room { return $s.max -eq -1 -or $s.valueindex -le $s.max }
  function __submode {
    if ($s.found -or $s.ended -or $s.valueindex -le $s.min -or $s.max -eq -1) { return 0 }
    if (__room) { return 1 }; return 2
  }
  function __subcommand([string]$token, $mode) {
    foreach ($id in (@($s.children)+@($s.inherited))) {
      if ((__get c $id names).Contains($token)) { return $id }
    }
    if ($mode -eq 2 -and $s.unique -and $token.Length) {
      $matches=@()
      foreach ($id in $s.children) {
        if (__num c $id hidden) { continue }
        foreach ($name in (__get c $id names)) {
          if ($name.StartsWith($token,[StringComparison]::Ordinal) -and -not $matches.Contains($id)) { $matches+=@($id) }
        }
      }
      if ($matches.Count -eq 1) { return $matches[0] }
    }
    return 0
  }
  function __classify([string]$token) {
    $s.kind='argument'; $s.uses=@(); $s.attach=-1; $s.separator=''
    if ($s.ended) { return }
    if ($token -ceq '--' -and $s.allowed) { $s.kind='separator'; return }
    $mode=__submode
    if ($mode) {
      $s.target=__subcommand $token $mode
      if ($s.target) { $s.kind='command'; return }
    }
    if ($s.allowed) {
      $first=if ($token.Length) { $token.Substring(0,1) } else { '' }
      if (-not $s.nonposix -and $token.Length -gt 1 -and ($first -ceq '-' -or $first -ceq '+') -and -not $token.StartsWith('--')) {
        $dash=__resolve $first; $id=__resolve $token.Substring(0,2)
        if ($dash -and (__num o $dash hasArgs) -ne 0 -and -not $id) { $s.uses=@($dash); $s.attach=1 }
        else {
          for ($char=1; $char -lt $token.Length; $char++) {
            $id=__resolve ($first+$token.Substring($char,1)); $s.uses+=@($id)
            if ($id -and $char -lt $token.Length-1) {
              $rest=$token.Substring($char+1)
              foreach ($sep in $s.separators) { if ($rest.StartsWith($sep,[StringComparison]::Ordinal)) { $s.separator=$sep; break } }
              $next=__resolve ($first+$token.Substring($char+1,1))
              if ((__num o $id hasArgs) -ne 0 -or ($s.separator.Length -and -not $next)) { $s.attach=$char+1+$s.separator.Length; break }
            }
          }
        }
        $s.kind='options'
      } elseif ($s.nonposix -or ($token.Length -gt 2 -and $token.StartsWith('--'))) {
        $at=-1
        foreach ($sep in $s.separators) {
          $index=$token.IndexOf($sep,[StringComparison]::Ordinal)
          if ($index -ge 0 -and ($at -lt 0 -or $index -lt $at -or ($index -eq $at -and $sep.Length -gt $s.separator.Length))) { $at=$index; $s.separator=$sep }
        }
        $name=if ($at -ge 0) { $token.Substring(0,$at) } else { $token }
        $id=__resolve $name
        if ($id -or -not $s.nonposix) {
          $s.kind='options'; $s.uses=@($id)
          if ($id -and $at -ge 0) { $s.attach=$at+$s.separator.Length }
        }
      }
    }
    if ($s.kind -ceq 'options' -and $s.uses[0]) { return }
    if (__room) { $s.kind='value'; $s.attach=-1 }
  }
  function __use($id) {
    $key=[string](__num o $id key)
    if (-not $s.seen.ContainsKey($key)) {
      $s.seen[$key]=1
      foreach ($name in (__get o $id excludes)) {
        $excluded=__resolve $name
        if ($excluded) { $s.blocked[[string](__num o $excluded key)]=1 }
      }
    }
    $repeat=__num o $id repeat
    if ($repeat) { $s.repeated[$key]=1+[int]$s.repeated[$key] }
    $s.open=$id; $s.valueindex=1; $s.min=__num o $id min; $s.max=__num o $id max
    if ((__num o $id anySeparator) -or (__get o $id separator)[0].Length) { $s.max=0 }
  }
  function __usable($id, $gate=$false) {
    $key=[string](__num o $id key); $repeat=__num o $id repeat
    if (-not $gate -and -not $repeat -and $s.seen.ContainsKey($key)) { return $false }
    if ($repeat -gt 0 -and [int]$s.repeated[$key] -ge $repeat) { return $false }
    if ($s.blocked.ContainsKey($key)) { return $false }
    foreach ($name in (__get o $id excludes)) {
      $excluded=__resolve $name
      if ($excluded -and $s.seen.ContainsKey([string](__num o $excluded key))) { return $false }
    }
    return $true
  }
  function __argument {
    $index=$s.position; $ids=__get c $s.command args
    if (__room) { $ids=__get o $s.open args; $index=$s.valueindex }
    $s.arg=0
    if ($index -le $ids.Count) { $s.arg=$ids[$index-1] }
    elseif ($ids.Count -and (__num a $ids[-1] variadic)) { $s.arg=$ids[-1] }
  }
  function __callback($values) {
    if (-not (Get-Command $bin -ErrorAction SilentlyContinue)) { return }
    $arguments=@('completion','complete','--shell','powershell','--gate-options','--raw')
    if ($values) { $arguments+='--values-only' }
    if ($word.Length -eq 0) { $arguments+='--empty-word' }
    $arguments+='--'; $arguments+=@($before)
    if ($word.Length) { $arguments+=$word }
    $generator=$env:SHELL_COMPLETION_GENERATOR; $protocol=$env:SHELL_COMPLETION_PROTOCOL; $version=$env:SHELL_COMPLETION_CLI_VERSION
    try {
      $env:SHELL_COMPLETION_GENERATOR='powershell'; $env:SHELL_COMPLETION_PROTOCOL='@PROTOCOL@'; $env:SHELL_COMPLETION_CLI_VERSION=@VERSION@
      $lines=@(& $bin @arguments 2>$null); $code=$LASTEXITCODE
    }
    finally { $env:SHELL_COMPLETION_GENERATOR=$generator; $env:SHELL_COMPLETION_PROTOCOL=$protocol; $env:SHELL_COMPLETION_CLI_VERSION=$version }
    # A CLI that says this script is out of date gives a message first, as a
    # note for the completer to show beside the completions, which still
    # follow unless it's for another protocol.
    if (($code -eq @OUTDATED@ -or $code -eq @MISMATCH@) -and $lines.Count) {
      $s.results.Add(@{value=''; description=$lines[0]; incomplete=$true; note=$true})
      $lines=if ($code -eq @OUTDATED@) { @() } else { @($lines | Select-Object -Skip 1) }
    }
    foreach ($line in $lines) {
      $parts=$line -split "\x09",3
      if ($parts.Count -eq 3) { __value $parts[0] $parts[1] ($parts[2] -ceq '1') }
    }
  }
  function __add([string]$name, [string]$description, $incomplete) {
    if (-not $name.Length -or $name.IndexOfAny([char[]]@(0,9,10,13)) -ge 0 -or $s.offered.ContainsKey($name)) { return }
    $s.offered[$name]=1
    $s.results.Add(@{value=$name; description=$description; incomplete=[bool]$incomplete})
  }
  function __value([string]$name, [string]$description, $incomplete) {
    if (-not $s.prefix.Length -and -not $s.required -and $s.submode -and (__subcommand $name 1)) { return }
    __add $name $description $incomplete
  }
  $s=@{command=1;position=1;found=0;ended=0;allowed=1;open=0;valueindex=1;min=0;max=0;nonposix=0;ordered=0;unique=0;target=0;attach=-1;arg=0;required=0;fallback=0;values=1;prefix='';separators=@('=');persistent=@();local=@();options=@();children=@();inherited=@();uses=@();seen=@{};repeated=@{};blocked=@{};offered=[Collections.Generic.Dictionary[string,int]]::new([StringComparer]::Ordinal);results=[Collections.Generic.List[object]]::new()}
  __scope 1
  foreach ($token in $before) {
    __classify $token
    switch -CaseSensitive ($s.kind) {
      'value' { $s.valueindex++ }
      'command' {
        $persistent=@($s.children | Where-Object { __num c $_ persistent })
        $s.inherited=@($persistent)+@($s.inherited); $s.max=0; $s.min=0
        __scope $s.target
      }
      'options' { foreach ($id in $s.uses) { if ($id) { __use $id } }; if ($s.attach -ge 0) { $s.max=0; $s.min=0 } }
      'separator' { $s.ended=1; $s.allowed=0; $s.max=0; $s.min=0 }
      'argument' { $s.found=1; $s.position++; if ($s.ordered) { $s.allowed=0 } }
    }
    if ($s.fallback) { break }
  }
  __argument; $s.submode=__submode
  if ((__room) -and $s.valueindex -le $s.min) { $s.required=1 }
  __classify $word
  if (-not $s.nonposix -and -not $s.required -and ($s.kind -ceq 'options' -or $s.kind -ceq 'separator')) { $s.values=0 }
  if ($s.kind -ceq 'options' -and $s.attach -ge 0) {
    $id=$s.uses[-1]; $ids=__get o $id args; $required=(__get o $id separator)[0]
    $accepts=if (__num o $id anySeparator) { $s.separator.Length -gt 0 } else { -not $required.Length -or $required -ceq $s.separator }
    if ($ids.Count -and $accepts) { $s.arg=$ids[0]; $s.prefix=$word.Substring(0,$s.attach); $s.values=1 }
  }
  if ($s.fallback) { $s.submode=0; __callback $false; return $s.results }
  if ($s.arg -and $s.values) {
    if (__num a $s.arg callback) { __callback $true }
    elseif (__num a $s.arg parser) {
      $input=$word.Substring($s.prefix.Length); $inputs=__get a $s.arg parserInputs
      $index=[Array]::IndexOf($inputs,$input)
      if ($index -ge 0) {
        $row=(__get a $s.arg parserRows)[$index]; $incomplete=__get p $row incomplete
        foreach ($name in (__get p $row names)) { __value ($s.prefix+$name) '' $incomplete.Contains($name) }
      }
    } else {
      $incomplete=__get a $s.arg incomplete
      foreach ($line in (__get a $s.arg lines)) {
        $parts=$line -split "\x09",2; $description=if ($parts.Count -gt 1) { $parts[1] } else { '' }
        __value ($s.prefix+$parts[0]) $description $incomplete.Contains($parts[0])
      }
    }
    $template=(__get a $s.arg template)[0]
    if ($template.Length) {
      $path=$word.Substring($s.prefix.Length)
      foreach ($match in [Management.Automation.CompletionCompleters]::CompleteFilename($path)) {
        if ($template -ceq 'folders' -and $match.ResultType -ne 'ProviderContainer') { continue }
        $name=$match.CompletionText
        if ($name.StartsWith("'") -and $name.EndsWith("'")) { $name=$name.Substring(1,$name.Length-2).Replace("''", "'") }
        if (-not $path.StartsWith('.') -and $name.StartsWith('./')) { $name=$name.Substring(2) }
        if ($match.ResultType -eq 'ProviderContainer' -and -not $name.EndsWith('/') -and -not $name.EndsWith('\')) { $name+=[IO.Path]::DirectorySeparatorChar }
        __value ($s.prefix+$name) '' ($match.ResultType -eq 'ProviderContainer')
        foreach ($offered in $s.results) { if ($offered.value -ceq ($s.prefix+$name)) { $offered.path=$true; break } }
      }
    }
  }
  if (-not $s.required -and -not $s.prefix.Length) {
    if ($s.submode) {
      $taken=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
      foreach ($id in (@($s.children)+@($s.inherited))) {
        foreach ($name in (__get c $id names)) {
          if (($s.children.Contains($id) -or -not $taken.Contains($name)) -and -not (__num c $id hidden) -and ($s.values -or $s.nonposix -or ($word.Length -and $name.StartsWith($word,[StringComparison]::Ordinal)))) { __add $name (__get c $id description)[0] $false }
          [void]$taken.Add($name)
        }
      }
    }
    $gate=[bool]$s.nonposix
    if ($s.allowed -and $word.Length -and -not $gate) {
      foreach ($id in $s.options) {
        if (-not (__usable $id $true)) { continue }
        foreach ($name in (__get o $id names)) {
          if ($name.StartsWith($word,[StringComparison]::Ordinal) -and (__resolve $name) -eq $id -and (-not $s.submode -or -not (__subcommand $name $s.submode))) { $gate=$true; break }
        }
      }
    }
    if ($s.allowed -and $gate) {
      foreach ($phase in @(1,0)) {
        foreach ($id in (@($s.local)+@($s.persistent))) {
          if ((__num o $id hidden) -or (__num o $id required) -ne $phase -or -not (__usable $id)) { continue }
          foreach ($name in (__get o $id names)) {
            if ((__resolve $name) -ne $id -or ($s.submode -and (__subcommand $name $s.submode))) { continue }
            $separator=''
            if ((__num o $id min) -ne 0) {
              if (__num o $id anySeparator) { $separator=if ($s.separators.Count) { $s.separators[0] } else { '=' } }
              else { $separator=(__get o $id separator)[0]; if (-not $separator.Length -and -not $s.nonposix -and ($name -ceq '-' -or $name -ceq '+')) { continue } }
            }
            __add ($name+$separator) (__get o $id description)[0] ($separator.Length -gt 0)
          }
        }
      }
    }
  }
  return $s.results
}

Register-ArgumentCompleter -Native -CommandName @NAME@ -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  Set-StrictMode -Off
  $elements=$commandAst.CommandElements; $first=$elements[0]
  $bin=if ($first -is [Management.Automation.Language.StringConstantExpressionAst]) { $first.Value } else { $first.Extent.Text }
  $partial=$wordToComplete
  if ($partial.StartsWith("'")) { $partial=$partial.Substring(1).TrimEnd("'").Replace("''", "'") }
  elseif ($partial.StartsWith('"')) { $partial=$partial.Substring(1).TrimEnd('"') }
  $before=@()
  for ($i=1; $i -lt $elements.Count; $i++) {
    $element=$elements[$i]
    if ($element.Extent.EndOffset -ge $cursorPosition) {
      if ($element.Extent.StartOffset -lt $cursorPosition -and $element -is [Management.Automation.Language.StringConstantExpressionAst]) { $partial=$element.Value }
      break
    }
    $before+=if ($element -is [Management.Automation.Language.StringConstantExpressionAst]) { $element.Value } else { $element.Extent.Text }
  }
  $results=[Collections.Generic.List[object]]::new(); $notes=@()
  foreach ($match in (@P@_candidates $before $partial $bin)) {
    if ($match.note) { $notes+=$match.description; continue }
    if (-not $match.path -and -not $match.value.StartsWith($partial,[StringComparison]::OrdinalIgnoreCase)) { continue }
    $text=$match.value
    if ($text -match '[\s\x27"\x60$&|;,(){}<>@#\u2018-\u201e]') { $text="'"+[regex]::Replace($text,"['\u2018-\u201b]",'$&$&')+"'" }
    $tooltip=if ($match.description.Length) { $match.description } else { $match.value }
    $type=if ($match.path) { if ($match.incomplete) { 'ProviderContainer' } else { 'ProviderItem' } } else { 'ParameterValue' }
    $results.Add([Management.Automation.CompletionResult]::new($text,$match.value,$type,$tooltip))
  }
  # A note can only show in the list beside other completions, as itself,
  # since a list without a menu shows no tooltips. Choosing it gives back the
  # word as it was, so there has to be one: a completion's text can't be
  # empty. Alone, PowerShell would put it in the line unseen.
  if ($results.Count -and $wordToComplete.Length) {
    foreach ($note in $notes) { $results.Add([Management.Automation.CompletionResult]::new($wordToComplete,$note,'ParameterValue',$note)) }
  }
  $results
}
`;
