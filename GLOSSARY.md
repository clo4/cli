# @clo4/cli

A declarative CLI framework: one spec describes a command line, and the parser, help, shell completion and spec checks all read it.

## Language

These terms are for internal discussions. Public documentation should use familiar wording, such as "global option" for an option shared with child commands.

**Spec**: The root command of a CLI, with everything below it.

**Command**: Any node in a spec, the root included. A **subcommand** is a command below another one.

**Loaded command**: The **command** a subcommand's `loadSpec` supplies when a command line enters it, with the subcommand's name, description and visibility. _Avoid_: command body

**Path**: The commands from the root to the selected one.

**Option**: A name a command accepts, optionally followed by values. Help output calls these flags. _Avoid_: flag (outside help output)

**Persistent option**: An **option** that the descendants of the **command** defining it can use too, with names none of them can reuse. _Avoid_: global option

**Command scope**: What each name means at one command on a path: which option or subcommand it refers to, and the directives and argument limits in effect there. _Avoid_: option scope

**Shadowed**: Said of an **option** name that another option has taken at a **command**, so it no longer refers to the option that defines it. **Spec checks** reject overlapping names at the same command.

**Option use**: One time a command line names an **option**. Uses belong to the option itself; separate definitions with identical names have separate uses.

**Directives**: A command's parsing switches, such as its option arg separators. A subcommand inherits each one until it sets its own.

**Option arg separator**: What joins an option's name to a value in the same word, `=` by default.

**Form**: How one name of an option is written with its value at one command: as a separate word, after a separator, or glued on.

**Argument list**: What a command's or an option's `args` holds: one argument, a list of them, or none. It says how many values the command or option takes, and which defaults fill in for the arguments a use leaves out, once every required one is given.

**Argument's parser**: What an argument's `parse` property holds. It turns the string the user typed into the value the action receives, or rejects it. It's a built-in parser or a Standard Schema from another library. Written as "the argument's parser" or "its parser". _Avoid_: `parse` as a noun, validator, coercion

**Parser description**: What an argument's parser says about the values it takes: the strings it lists, the range of numbers it takes, what help shows, and what completion offers. A built-in parser describes itself, and another Standard Schema is described by the JSON Schema it gives.

**Built-in parser**: An **argument's parser** supplied by the library, such as `number`, `choice` or `seq`. It defines the accepted values, their parsed results and a **parser description**.

**Command-line parser**: The part of the library that reads the command line against the spec. "The parser" on its own means this one. Where a sentence mentions an argument's parser too, it's written out in full.

**Part**: A piece of a parser: a string that must appear exactly as written, or another parser.

**Pattern**: A parser as help shows it, like `<integer>(s|m|h|d)`.

**Label**: A name that `as` gives a parser. A pattern shows it in the parser's place, like `<width>x<height>`.

**Word**: A string of the command line, before the parser reads it. `argv` is the words after the program's name. The docs, and the comments a CLI author sees in their editor, call it a token, the term readers know.

**Token**: A word as the parser reads it: a subcommand, one or more options, `--`, a value of the open option, or an argument. A token says what the word was read as, and a problem says what's wrong with it, so an option that doesn't exist is a use with no option. A value's or argument's token says which argument it's for. _Avoid_: reading, token kind

**Problem**: Something the **command-line parser** can't accept about a command line, with the **word** it's in when it has one.

**Analysis**: How a spec reads a whole command line: the token each word is, every problem and the word it's in, and what the action gets. `analyze` gives it, from `@clo4/cli/analyze`.

**Completion**: A value the **word** being typed can become, as the **command-line parser** reads the line before it. Shell scripts offer completions from the spec or request them from the CLI; `complete` supplies them to other integrations. _Avoid_: candidate (outside the shell adapters)

**Suggestion**: A value an argument offers for completion, as a spec author writes it: in `suggestions`, or returned by a suggester. A suggestion is one source of a completion.

**Suggester**: A function in an argument's `suggest` that works out its suggestions when the user presses Tab. It gets what the action would get from the line so far, as strings, and the word being typed. _Avoid_: generator

**Completion protocol**: What a shell script and the CLI's `completion complete` callback agree on: the flags and environment the script gives, and the lines and exit codes it gets back. It has a version, which a script sends so that a CLI with another one can say the script is out of date. Only the way it says so never changes.

**Version**: The text a command's `version` holds, shown in its help and printed by `CLI.version`. Completion compares the root's with a script's to tell that the script is out of date.

**Spec check**: An assertion from `./testing` that a spec is one the parser reads the way help and completion present it.
