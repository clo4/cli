/** Each way the docs install the zsh script, read from `$DIR/forge.zsh`. */
export const zshInstalls = {
  // The file goes on fpath as _forge before compinit runs.
  fpath: "",
  eval: 'eval "$(<$DIR/forge.zsh)"',
  functions: 'functions[_forge]="$(<$DIR/forge.zsh)"; compdef _forge forge',
};

/**
 * Sourced by an interactive zsh, which installs the script with `install`. A
 * wrapper around compadd prints each match and display string that
 * `_describe` hands to zsh. Tab prints the command line once it has completed.
 */
export const zshSetup = (install: string) =>
  [
    "PS1=",
    "RPS1=",
    "fpath=($DIR/fpath $fpath)",
    "autoload -Uz compinit",
    "compinit -u -D",
    install,
    "compadd() {",
    // A call with -O, -A or -D only asks which words match.
    '  if [[ ${@[1,(i)(-|--)]} == *-(O|A|D)\\ * ]]; then builtin compadd "$@"; return; fi',
    "  local -a __matches __display",
    '  builtin compadd -O __matches "$@"',
    "  local -i __i=${@[(i)-d]}",
    '  (( __i < $# )) && __display=( "${(@P)argv[__i+1]}" )',
    "  local __m",
    `  for __m in $__matches; do print -r -- $'\\n'"MATCH<$__m>"; done`,
    `  for __m in $__display; do print -r -- $'\\n'"DISPLAY<$__m>"; done`,
    '  builtin compadd "$@"',
    "}",
    `_tab() { zle complete-word; print -r -- $'\\n'"LINE<$BUFFER>"; print -r -- "DO""NE" }`,
    "zle -N _tab",
    "bindkey '^I' _tab",
    'print -r -- "REA""DY"',
  ].join("\n");

/**
 * Types each line and Tab into an interactive zsh in a pseudo-terminal, and
 * prints what the setup printed.
 */
export const zshDriver = [
  "zmodload zsh/zpty || exit 2",
  "export DIR=$1",
  "shift",
  "local line out",
  "zpty z zsh -f -i",
  'zpty -w z "source $DIR/setup.zsh"',
  "zpty -r z out '*READY*'",
  'for line in "$@"; do',
  // Ctrl-U clears the line the last completion left.
  `  zpty -w -n z $'\\x15'"$line"$'\\t'`,
  "  zpty -r z out '*DONE*'",
  '  print -r -- "--- $line"',
  `  print -r -- "$out" | tr -d '\\r' | grep -ao 'MATCH<[^>]*>\\|DISPLAY<[^>]*>\\|LINE<.*>'`,
  "done",
  "zpty -d z",
].join("\n");
