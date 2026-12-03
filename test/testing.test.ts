import { expect, test } from "vitest";

import { completion } from "../src/completion.js";
import { help, helpCommand } from "../src/help.js";
import type { Option, Spec, Subcommand } from "../src/types.js";
import { parse } from "../src/parse.js";
import * as Testing from "../src/testing.js";
import { version } from "../src/version.js";
import { runSpecCheck } from "./helpers.js";

test("testing: run testSpec on helpCommand", async () => {
  await expect(
    Testing.testSpec(helpCommand, { allowNoHelpOption: true, allowNoCompletionCommand: true })(),
  ).resolves.toBeUndefined();
});

test("testing: assertOptionsHaveLocallyUniqueNames", async () => {
  await runSpecCheck("assertOptionsHaveLocallyUniqueNames", { name: "test" });
  await runSpecCheck("assertOptionsHaveLocallyUniqueNames", {
    name: "test",
    options: [{ name: "one" }],
  });
  await runSpecCheck("assertOptionsHaveLocallyUniqueNames", {
    name: "test",
    options: [{ name: "one" }, { name: "two" }],
  });
  await expect(
    runSpecCheck("assertOptionsHaveLocallyUniqueNames", {
      name: "test",
      options: [{ name: "one" }, { name: "one" }],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionsHaveLocallyUniqueNames", {
      name: "test",
      options: [{ name: ["one", "one"] }],
    }),
  ).rejects.toThrow();
});

test("testing: a subcommand can reuse a name of a parent's own option, but not of a persistent one", async () => {
  const spec = (persistent: boolean): Spec => ({
    name: "test",
    options: [{ name: "-C", args: { name: "path" }, ...(persistent ? { isPersistent: true } : {}) }],
    subcommands: [{ name: "one", options: [{ name: "-C" }] }],
  });
  await runSpecCheck("assertPersistentOptionNamesAreNotReused", spec(false));
  await expect(runSpecCheck("assertPersistentOptionNamesAreNotReused", spec(true))).rejects.toThrow(
    'Option `test one -C` (index 0) has the name "-C" of a persistent option above it, `test -C`. Give one of them another name.',
  );
});

test("testing: assertSubcommandsHaveLocallyUniqueNames", async () => {
  await runSpecCheck("assertSubcommandsHaveLocallyUniqueNames", { name: "test" });
  await runSpecCheck("assertSubcommandsHaveLocallyUniqueNames", {
    name: "test",
    subcommands: [{ name: "one" }, { name: "two" }],
  });
  await expect(
    runSpecCheck("assertSubcommandsHaveLocallyUniqueNames", {
      name: "test",
      subcommands: [{ name: "one" }, { name: "one" }],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertSubcommandsHaveLocallyUniqueNames", {
      name: "test",
      subcommands: [{ name: ["one", "one"] }],
    }),
  ).rejects.toThrow();
});

test("testing: assertRepeatableOptionsArePositiveIntegers", async () => {
  await runSpecCheck("assertRepeatableOptionsArePositiveIntegers", { name: "test" });
  await runSpecCheck("assertRepeatableOptionsArePositiveIntegers", {
    name: "test",
    options: [{ name: "one" }, { name: "two", isRepeatable: 2 }, { name: "three", isRepeatable: 2 }],
  });
  await runSpecCheck("assertRepeatableOptionsArePositiveIntegers", {
    name: "test",
    options: [{ name: "one", isRepeatable: true }],
    subcommands: [
      {
        name: "subcommand",
        options: [{ name: "two" }],
      },
    ],
  });
  for (const isRepeatable of [0, 1, -1, NaN, Infinity, 2.1]) {
    await expect(
      runSpecCheck("assertRepeatableOptionsArePositiveIntegers", {
        name: "test",
        options: [{ name: "one", isRepeatable }],
      }),
    ).rejects.toThrow();
  }
});

test("testing: assertRequiredArgumentsDoNotFollowOptionalArguments", async () => {
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", { name: "test" });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    options: [
      { name: "one" },
      { name: "two", args: {} },
      { name: "two", args: { isOptional: true } },
      { name: "three", args: [{}, {}] },
      { name: "four", args: [{}, { isOptional: true }] },
      { name: "four", args: [{ isOptional: true }, { isOptional: true }] },
    ],
  });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    args: {},
  });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    args: { isOptional: true },
  });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    args: [{}, {}],
  });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    args: [{}, { isOptional: true }],
  });
  await runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
    name: "test",
    args: [{ isOptional: true }, { isOptional: true }],
  });
  await expect(
    runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
      name: "test",
      args: [{ isOptional: true }, {}],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertRequiredArgumentsDoNotFollowOptionalArguments", {
      name: "test",
      options: [{ name: "one", args: [{ isOptional: true }, { name: "two" }] }],
    }),
  ).rejects.toThrow(
    "Option `test one` (index 0), argument two is required, but it must be optional since the argument at index 0 is optional",
  );
});

test("testing: assertOptionArgSeparatorsHaveCharacters", async () => {
  await runSpecCheck("assertOptionArgSeparatorsHaveCharacters", { name: "test" });
  await runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
    name: "test",
    options: [
      { name: "--a", args: { name: "a" }, requiresSeparator: true },
      { name: "--b", args: { name: "b" }, requiresSeparator: "=" },
    ],
  });
  await expect(
    runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
      name: "test",
      options: [{ name: "--a", args: { name: "a" }, requiresSeparator: "" }],
    }),
  ).rejects.toThrow("Option `test --a` (index 0) requires an empty string as its separator.");
  await runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
    name: "test",
    parserDirectives: { optionArgSeparators: ":" },
    subcommands: [
      {
        name: "1",
        parserDirectives: { optionArgSeparators: [] },
      },
      {
        name: "2",
        parserDirectives: { optionArgSeparators: [":", "="] },
      },
    ],
  });
  await expect(
    runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
      name: "test",
      parserDirectives: { optionArgSeparators: "" },
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
      name: "test",
      parserDirectives: { optionArgSeparators: [":", ""] },
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
      name: "test",
      subcommands: [
        {
          name: "example",
          parserDirectives: { optionArgSeparators: "" },
        },
      ],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionArgSeparatorsHaveCharacters", {
      name: "test",
      subcommands: [
        {
          name: "example",
          parserDirectives: { optionArgSeparators: [":", ""] },
        },
      ],
    }),
  ).rejects.toThrow();
});

test("testing: assertNamesHaveNoExtraWhitespace", async () => {
  await runSpecCheck("assertNamesHaveNoExtraWhitespace", { name: "test" });
  await runSpecCheck("assertNamesHaveNoExtraWhitespace", {
    name: "test",
    options: [{ name: "--option", args: { name: "arg" } }],
    args: { name: "no space" },
    subcommands: [
      {
        name: "subcommand",
        options: [{ name: "option" }],
        args: [{ name: "no additional space" }, {}],
      },
    ],
  });
  for (const spec of [
    { name: "test " },
    { name: " test" },
    { name: "test", options: [{ name: "--option " }] },
    { name: "test", options: [{ name: "--option", args: { name: "arg " } }] },
    { name: "test", subcommands: [{ name: "example " }] },
    {
      name: "test",
      subcommands: [{ name: "example", options: [{ name: " -o" }] }],
    },
  ] satisfies Spec[]) {
    await expect(runSpecCheck("assertNamesHaveNoExtraWhitespace", spec)).rejects.toThrow();
  }
  await expect(
    runSpecCheck("assertNamesHaveNoExtraWhitespace", {
      name: "test",
      options: [{ name: "--option", args: [{ name: "a" }, { name: "b " }] }],
    }),
  ).rejects.toThrow("Option `test --option` (index 0), argument at index 1 has a name with extra whitespace");
});

test("testing: assertEverythingHasDescription", async () => {
  await runSpecCheck("assertEverythingHasDescription", {
    name: "test",
    description: "test",
  });
  await runSpecCheck("assertEverythingHasDescription", {
    name: "test",
    description: "test",
    options: [{ name: "--option", description: "test", args: { name: "arg" } }],
    args: {},
    subcommands: [
      {
        name: "subcommand",
        description: "test",
        options: [{ name: "option", description: "option" }],
        args: {},
      },
    ],
  });
  await expect(runSpecCheck("assertEverythingHasDescription", { name: "test" })).rejects.toThrow();
  await expect(
    runSpecCheck("assertEverythingHasDescription", {
      name: "test",
      description: "test",
      options: [{ name: "test" }],
    }),
  ).rejects.toThrow();
});

test("testing: assertDescriptionLineLengthUnder69", async () => {
  await runSpecCheck("assertDescriptionLineLengthUnder69", { name: "test" });
  await runSpecCheck("assertDescriptionLineLengthUnder69", {
    name: "test",
    description: "test",
    options: [{ name: "--option", description: "test", args: { name: "arg" } }],
    args: {},
    subcommands: [
      {
        name: "subcommand",
        description: "test",
        options: [{ name: "option", description: "option" }],
        args: {},
      },
    ],
  });
  await runSpecCheck("assertDescriptionLineLengthUnder69", {
    name: "test",
    description: "a".repeat(68),
  });
  // Help shows an indented block without its indentation, so that isn't counted.
  await runSpecCheck("assertDescriptionLineLengthUnder69", {
    name: "test",
    description: `\n        ${"a".repeat(68)}\n      `,
  });
  await expect(
    runSpecCheck("assertDescriptionLineLengthUnder69", {
      name: "test",
      description: "a".repeat(69),
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertDescriptionLineLengthUnder69", {
      name: "test",
      options: [{ name: "test", description: "a".repeat(69) }],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertDescriptionLineLengthUnder69", {
      name: "test",
      subcommands: [{ name: "test", description: "a".repeat(69) }],
    }),
  ).rejects.toThrow();
});

test("testing: assertNamesReadBack checks options that require a separator", async () => {
  await runSpecCheck("assertNamesReadBack", { name: "test" });
  // Without a required separator, an option can take several values.
  await runSpecCheck("assertNamesReadBack", {
    name: "test",
    options: [{ name: "--option" }, { name: "--o", args: {} }, { name: "--o2", args: [{}, {}] }],
  });
  await runSpecCheck("assertNamesReadBack", {
    name: "test",
    options: [
      { name: "--one", requiresSeparator: true, args: {} },
      { name: "--two", requiresSeparator: "=", args: { isOptional: true } },
      // Without arguments, the separator never comes up.
      { name: "--three", requiresSeparator: true },
    ],
  });
  const options: Option[] = [
    { name: "--o", requiresSeparator: true, args: [{}, {}] },
    { name: "--o", requiresSeparator: "=", args: [{}, {}] },
    { name: "--o", requiresSeparator: "=", args: { isVariadic: true } },
    {
      name: "--o",
      requiresSeparator: "=",
      args: [{}, { isOptional: true }],
    },
  ];
  for (const option of options) {
    await expect(
      runSpecCheck("assertNamesReadBack", {
        name: "test",
        options: [option],
      }),
    ).rejects.toThrow();
  }
});

test("testing: assertCommonOptionsArePersistent", async () => {
  await runSpecCheck("assertCommonOptionsArePersistent", { name: "test" });
  await runSpecCheck("assertCommonOptionsArePersistent", {
    name: "test",
    options: [{ name: "option" }],
  });
  await runSpecCheck("assertCommonOptionsArePersistent", {
    name: "test",
    options: [{ name: "a" }],
    subcommands: [{ name: "subcommand", options: [{ name: "b" }] }],
  });
  await runSpecCheck("assertCommonOptionsArePersistent", {
    name: "test",
    options: [{ name: "a" }],
    subcommands: [
      { name: "subcommand", options: [{ name: "a" }] },
      {
        name: "another",
      },
    ],
  });
  await runSpecCheck("assertCommonOptionsArePersistent", {
    name: "test",
    options: [{ name: "a", isPersistent: true }],
    subcommands: [{ name: "subcommand" }],
  });
  await runSpecCheck("assertCommonOptionsArePersistent", {
    name: "test",
    options: [{ name: "a" }],
    subcommands: [
      {
        name: "subcommand",
        options: [{ name: "a" }],
        subcommands: [{ name: "another" }],
      },
    ],
  });
  await expect(
    runSpecCheck("assertCommonOptionsArePersistent", {
      name: "test",
      options: [{ name: "a" }],
      subcommands: [
        { name: "subcommand", options: [{ name: "a" }] },
        { name: "another", options: [{ name: "a" }] },
      ],
    }),
  ).rejects.toThrow();
  // Options with the same names in another order are the same option.
  await expect(
    runSpecCheck("assertCommonOptionsArePersistent", {
      name: "test",
      options: [{ name: ["a", "b"] }],
      subcommands: [
        { name: "subcommand", options: [{ name: ["b", "a"] }] },
        { name: "another", options: [{ name: ["a", "b"] }] },
      ],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertCommonOptionsArePersistent", {
      name: "test",
      options: [{ name: "a" }],
      subcommands: [
        {
          name: "subcommand",
          options: [{ name: "a" }],
          subcommands: [{ name: "another", options: [{ name: "a" }] }],
        },
      ],
    }),
  ).rejects.toThrow();
});

test("testing: assertOptionNameReferencesExist", async () => {
  await runSpecCheck("assertOptionNameReferencesExist", { name: "test" });
  await runSpecCheck("assertOptionNameReferencesExist", {
    name: "test",
    options: [{ name: "a" }, { name: "b" }],
  });
  await runSpecCheck("assertOptionNameReferencesExist", {
    name: "test",
    options: [
      { name: "a", dependsOn: ["b"] },
      { name: "b", exclusiveOn: ["a"] },
    ],
  });
  await runSpecCheck("assertOptionNameReferencesExist", {
    name: "test",
    options: [{ name: "a", isPersistent: true }],
    subcommands: [
      {
        name: "cmd",
        options: [
          { name: "b", dependsOn: ["a"] },
          { name: "c", exclusiveOn: ["b"] },
        ],
      },
    ],
  });
  await expect(
    runSpecCheck("assertOptionNameReferencesExist", {
      name: "test",
      options: [{ name: "a", dependsOn: ["b"] }],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionNameReferencesExist", {
      name: "test",
      options: [{ name: "a", exclusiveOn: ["b"] }],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionNameReferencesExist", {
      name: "test",
      options: [{ name: "a" }],
      subcommands: [
        {
          name: "cmd",
          options: [{ name: "b", dependsOn: ["a"] }],
        },
      ],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertOptionNameReferencesExist", {
      name: "test",
      options: [{ name: "a" }],
      subcommands: [
        {
          name: "cmd",
          options: [{ name: "b", exclusiveOn: ["a"] }],
        },
      ],
    }),
  ).rejects.toThrow();
});

test("testing: assertOptionNameReferencesExist checks a persistent option where it's used", async () => {
  const spec = (reference: "dependsOn" | "exclusiveOn"): Subcommand => ({
    name: "test",
    options: [{ name: "--a", isPersistent: true, [reference]: ["--b"] }, { name: "--b" }],
    subcommands: [{ name: "sub" }],
  });
  await expect(runSpecCheck("assertOptionNameReferencesExist", spec("dependsOn"))).rejects.toThrow(
    `In \`test sub\`, option \`test --a\` (index 0) depends on an option named "--b", which doesn't exist in its scope`,
  );
  await expect(runSpecCheck("assertOptionNameReferencesExist", spec("exclusiveOn"))).rejects.toThrow(
    `In \`test sub\`, option \`test --a\` (index 0) is exclusive on an option named "--b", which doesn't exist in its scope`,
  );
  // The subcommand has its own '--b'.
  await runSpecCheck("assertOptionNameReferencesExist", {
    ...spec("dependsOn"),
    subcommands: [{ name: "sub", options: [{ name: "--b" }] }],
  });
});

test("testing: subcommand messages name the subcommand once, with its index", async () => {
  const spec: Subcommand = {
    name: "t",
    description: "root",
    subcommands: [
      { name: "a", description: "first" },
      { name: "bad ", description: "second" },
    ],
  };
  await expect(runSpecCheck("assertNamesHaveNoExtraWhitespace", spec)).rejects.toThrow(
    "Subcommand `t bad ` (index 1) has a name with extra whitespace",
  );
  await expect(
    runSpecCheck("assertEverythingHasDescription", { ...spec, subcommands: [{ name: "a" }] }),
  ).rejects.toThrow("Subcommand `t a` (index 0) has no description");
});

test("testing: assertPrefixMatchCommandsHaveNoArguments", async () => {
  await runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", { name: "test" });
  await runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
    name: "test",
    parserDirectives: { subcommandsMatchUniquePrefix: true },
    subcommands: [{ name: "something" }, { name: "another" }],
  });
  await runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
    name: "test",
    parserDirectives: { subcommandsMatchUniquePrefix: true },
    args: {},
  });
  await runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
    name: "test",
    parserDirectives: { subcommandsMatchUniquePrefix: true },
    subcommands: [{ name: "test", args: { name: "args" } }],
  });
  await expect(
    runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
      name: "test",
      parserDirectives: { subcommandsMatchUniquePrefix: true },
      subcommands: [
        {
          name: "test",
          args: { name: "args" },
          subcommands: [{ name: "test" }],
        },
      ],
    }),
  ).rejects.toThrow();
  await expect(
    runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
      name: "test",
      parserDirectives: { subcommandsMatchUniquePrefix: true },
      args: { name: "test" },
      subcommands: [{ name: "test" }],
    }),
  ).rejects.toThrow();
});

test("testing: assertPrefixMatchCommandsHaveNoArguments respects a subcommand turning prefix matching off", async () => {
  await runSpecCheck("assertPrefixMatchCommandsHaveNoArguments", {
    name: "test",
    parserDirectives: { subcommandsMatchUniquePrefix: true },
    subcommands: [
      {
        name: "a",
        args: { name: "args" },
        parserDirectives: { subcommandsMatchUniquePrefix: false },
        subcommands: [{ name: "b" }],
      },
    ],
  });
});

test("testing: testSpec runs all default steps with sentence names", async () => {
  const steps = await collectSteps(validSpec());
  expect(steps).toEqual([
    "A command with a loadSpec sets only what its parent reads, and loads a command that agrees",
    "Required arguments don't follow optional arguments",
    "The parser can use every default",
    "Every default passes its argument's parser",
    "Every number range has a number in it",
    "Repeatable options that are numbers are integers greater than 1",
    "Options have locally unique names",
    "No option below a persistent option has one of its names",
    "An option's optional argument is its last, and only a variadic one follows another",
    "Subcommands have locally unique names",
    "Option names start with a dash, and subcommand names don't",
    "The parser reads every option and subcommand the way it's written",
    "Option arg separators are not an empty string",
    "Names have no extra leading or trailing whitespace",
    "Everything has a description",
    "Each line in descriptions is less than or equal to 68 characters",
    "Common options are not defined on every subcommand",
    "References to other options by name are valid",
    "Commands with `subcommandsMatchUniquePrefix` don't have arguments and subcommands",
    "Versions have text and no NUL characters",
    "Every command that lists the version option has a version",
    "The root has a --help option",
    "The root has a completion subcommand",
  ]);
});

test("testing: testSpec supports function-style step names", async () => {
  // Users see these names in their test output.
  const steps = await collectSteps(validSpec(), { namingStyle: "function" });
  expect(steps).toEqual([
    "assertLoadedCommandsMatch",
    "assertRequiredArgumentsDoNotFollowOptionalArguments",
    "assertDefaultsCanBeUsed",
    "assertDefaultsPassTheirParse",
    "assertRangesAreNotEmpty",
    "assertRepeatableOptionsArePositiveIntegers",
    "assertOptionsHaveLocallyUniqueNames",
    "assertPersistentOptionNamesAreNotReused",
    "assertOptionalOptionArgumentsStandAlone",
    "assertSubcommandsHaveLocallyUniqueNames",
    "assertNamesHaveTheirDashes",
    "assertNamesReadBack",
    "assertOptionArgSeparatorsHaveCharacters",
    "assertNamesHaveNoExtraWhitespace",
    "assertEverythingHasDescription",
    "assertDescriptionLineLengthUnder69",
    "assertCommonOptionsArePersistent",
    "assertOptionNameReferencesExist",
    "assertPrefixMatchCommandsHaveNoArguments",
    "assertVersionsArePrintable",
    "assertVersionOptionsHaveVersions",
    "assertRootHasHelpOption",
    "assertRootHasCompletionCommand",
  ]);
});

test("testing: runSpecCheck rejects a name testSpec has no check for", async () => {
  await expect(runSpecCheck("assertPlusMinusOptionsTakeOneArg", validSpec())).rejects.toThrow(
    "testSpec has no spec check named assertPlusMinusOptionsTakeOneArg",
  );
});

test("testing: testSpec config skips optional checks", async () => {
  await expect(
    collectSteps(
      {
        name: "demo",
        options: [{ name: "--option" }, help],
        subcommands: [completion],
      },
      { allowNoDescription: true },
    ),
  ).resolves.not.toContain("Everything has a description");

  await expect(
    collectSteps(
      {
        ...validSpec(),
        description: "a".repeat(69),
      },
      { allowLongDescriptionLines: true },
    ),
  ).resolves.not.toContain("Each line in descriptions is less than or equal to 68 characters");

  await expect(
    collectSteps(
      {
        ...validSpec(),
        parserDirectives: { subcommandsMatchUniquePrefix: true },
        args: { name: "value" },
        subcommands: [{ name: "run", description: "Run." }, completion],
      },
      { allowMatchingSubcommandPrefixAndArgs: true },
    ),
  ).resolves.not.toContain(
    "Commands with `subcommandsMatchUniquePrefix` don't have arguments and subcommands",
  );

  const bare: Spec = { name: "demo", description: "Demo." };
  await expect(
    collectSteps(bare, { allowNoHelpOption: true, allowNoCompletionCommand: true }),
  ).resolves.not.toEqual(
    expect.arrayContaining(["The root has a --help option", "The root has a completion subcommand"]),
  );
});

test("testing: assertRootHasHelpOption", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertRootHasHelpOption", spec);
  await check({ name: "demo", options: [help] });
  await check({ name: "demo", options: [{ ...help, description: "Show help" }] });
  await check({ name: "demo", options: [{ name: "--help" }] });
  await expect(check({ name: "demo" })).rejects.toThrow("Spec has no --help option");
  await expect(check({ name: "demo", options: [{ name: "-h" }] })).rejects.toThrow("allowNoHelpOption");
  await expect(check({ name: "demo", subcommands: [{ name: "run", options: [help] }] })).rejects.toThrow(
    "Spec has no --help option",
  );
});

test("testing: assertRootHasCompletionCommand", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertRootHasCompletionCommand", spec);
  await check({ name: "demo", subcommands: [completion] });
  await check({ name: "demo", subcommands: [{ ...completion, hidden: true }] });
  await expect(check({ name: "demo" })).rejects.toThrow("Spec has no completion subcommand");
  await expect(
    check({ name: "demo", subcommands: [{ name: "run", subcommands: [completion] }] }),
  ).rejects.toThrow("allowNoCompletionCommand");
});

test("testing: test and testSpec are aliases", async () => {
  expect(Testing.testSpec).toBe(Testing.test);
});

function validSpec(): Spec {
  return {
    name: "demo",
    description: "Demo.",
    options: [{ name: "--option", description: "Option." }, help],
    subcommands: [{ name: "run", description: "Run." }, completion],
  };
}

async function collectSteps(spec: Spec, config: Testing.TestOptions = {}): Promise<string[]> {
  const steps: string[] = [];
  await Testing.testSpec(
    spec,
    config,
  )({
    async step(name, fn) {
      steps.push(name);
      await fn();
    },
  });
  return steps;
}

test("testing: assertNamesReadBack says what the parser reads a name as", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertNamesReadBack", spec);
  const fails = async (spec: Spec) => {
    try {
      await check(spec);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("Expected the check to fail");
  };
  await check({ name: "test", options: [{ name: ["-v", "--verbose"] }] });
  // A name with the separator in it is split there.
  expect(await fails({ name: "test", options: [{ name: "--a=b" }] })).toBe(
    "Option `test --a=b` (index 0) has the name '--a=b', but the parser reads it as an option that doesn't exist",
  );
  expect(await fails({ name: "test", options: [{ name: "--a" }, { name: "--a=b" }] })).toMatch(
    /has the name '--a=b', but the parser reads it as the option `--a`$/,
  );
  // A long name with one dash is a chain of short options.
  expect(await fails({ name: "test", options: [{ name: "-a" }, { name: "-b" }, { name: "-ab" }] })).toMatch(
    /has the name '-ab', but the parser reads it as the options `-a`, `-b`$/,
  );
  expect(await fails({ name: "test", options: [{ name: "build" }] })).toMatch(/reads it as an argument/);
  expect(await fails({ name: "test", options: [{ name: "--" }] })).toMatch(
    /reads it as the end of options, '--'$/,
  );
  // A word that starts with a dash is an option, in every command the option reaches.
  expect(
    await fails({
      name: "test",
      options: [{ name: "--x", isPersistent: true }],
      subcommands: [{ name: "sub", subcommands: [{ name: "--x" }] }],
    }),
  ).toMatch(
    /^Subcommand `test sub --x` \(index 0\) has the name '--x', but the parser reads it as the option `--x`$/,
  );
  expect(await fails({ name: "test", subcommands: [{ name: "a" }, { name: ["b", "a"] }] })).toMatch(
    /^Subcommand `test b\|a` \(index 1\) has the name 'a', but the parser reads it as the subcommand `test a`$/,
  );
});

test("testing: assertNamesReadBack checks that a required separator splits the option", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertNamesReadBack", spec);
  await check({ name: "test", options: [{ name: "--o", args: {}, requiresSeparator: true }] });
  await check({
    name: "test",
    parserDirectives: { optionArgSeparators: ":" },
    options: [{ name: "--o", args: {}, requiresSeparator: ":" }],
  });
  await expect(
    check({
      name: "test",
      parserDirectives: { optionArgSeparators: ":" },
      options: [{ name: "--o", args: {}, requiresSeparator: "=" }],
    }),
  ).rejects.toThrow(
    "Option `test --o` (index 0) is written '--o=<argument>', but '=' isn't one of the option arg separators there (':'). Add it to `parserDirectives.optionArgSeparators`.",
  );
  await expect(
    check({
      name: "test",
      parserDirectives: { optionArgSeparators: [] },
      options: [{ name: "--o", args: {}, requiresSeparator: true }],
    }),
  ).rejects.toThrow(
    "Option `test --o` (index 0) is written '--o=<argument>', but '=' isn't one of the option arg separators there (none). Add it to `parserDirectives.optionArgSeparators`.",
  );
});

test("testing: assertNamesReadBack writes each option with every value it takes", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertNamesReadBack", spec);
  await check({
    name: "test",
    options: [{ name: "--o", args: [{}, { isOptional: true }, { isVariadic: true }] }],
  });
  // The value is one no short option starts with, so it can follow '-o'.
  await check({ name: "test", options: [{ name: "-o", args: {} }, { name: "-0" }, { name: "-1" }] });
  // A value joined to the name is the option's only value.
  await expect(
    check({ name: "test", options: [{ name: "--o", args: [{}, {}], requiresSeparator: true }] }),
  ).rejects.toThrow(
    "Option `test --o` (index 0) is written '--o=<argument> <argument>', but in '--o=0 0' the parser reads '0' as an argument",
  );
});

test("testing: test rejects an option name the parser splits at a separator", async () => {
  const spec: Spec = {
    name: "test",
    description: "Does things.",
    action: () => {},
    options: [{ name: "--a=b", description: "An option." }],
  };
  await expect(parse(["--a=b"], spec)).rejects.toThrow();
  await expect(Testing.test(spec)()).rejects.toThrow("has the name '--a=b'");
});

test("testing: option messages start by naming the option the same way", async () => {
  await expect(
    runSpecCheck("assertRepeatableOptionsArePositiveIntegers", {
      name: "t",
      options: [{ name: "-v", isRepeatable: 1 }],
    }),
  ).rejects.toThrow(/^Option `t -v` \(index 0\) has its `isRepeatable` value set to 1/);
  await expect(
    runSpecCheck("assertPersistentOptionNamesAreNotReused", {
      name: "t",
      options: [{ name: "-v", isPersistent: true }],
      subcommands: [{ name: "sub", options: [{ name: "-q" }, { name: "-v" }] }],
    }),
  ).rejects.toThrow(
    /^Option `t sub -v` \(index 1\) has the name "-v" of a persistent option above it, `t -v`/,
  );
  await expect(
    runSpecCheck("assertOptionNameReferencesExist", {
      name: "t",
      options: [{ name: "-a", dependsOn: ["-b"] }],
    }),
  ).rejects.toThrow(/^Option `t -a` \(index 0\) depends on an option named "-b"/);
});

test("testing: assertNamesReadBack rejects names the parser reads as something else", async () => {
  const check = (spec: Subcommand) => runSpecCheck("assertNamesReadBack", spec);
  const sep = (requiresSeparator: true | string, isPersistent = false): Option => ({
    name: "--o",
    args: {},
    requiresSeparator,
    ...(isPersistent ? { isPersistent: true } : {}),
  });
  const passes: Subcommand[] = [
    { name: "test", options: [{ name: "--one" }, { name: "-o" }] },
    // POSIX-noncompliant options are matched by their whole name.
    { name: "test", parserDirectives: { flagsArePosixNoncompliant: true }, options: [{ name: "-one" }] },
    {
      name: "test",
      parserDirectives: { flagsArePosixNoncompliant: true },
      subcommands: [{ name: "example", options: [{ name: "-one" }] }],
    },
    // An option is only read as a subcommand where that subcommand can be.
    { name: "t", options: [{ name: "--build", isPersistent: true }], subcommands: [{ name: "build" }] },
    { name: "test", options: [sep(true), sep("=")] },
    { name: "test", parserDirectives: { optionArgSeparators: [":", "="] }, options: [sep(":")] },
  ];
  for (const spec of passes) {
    await check(spec);
  }

  const fails: [Subcommand, string | RegExp][] = [
    [
      { name: "test", options: [{ name: "-one" }] },
      /'-one', but the parser reads it as an option that doesn't exist/,
    ],
    [{ name: "test", options: [{ name: "one" }] }, /'one', but the parser reads it as an argument/],
    [{ name: "test", subcommands: [{ name: "--" }] }, /^Subcommand `test --` \(index 0\) has the name '--'/],
    [
      { name: "test", parserDirectives: { flagsArePosixNoncompliant: true }, options: [{ name: "--" }] },
      /reads it as the end of options, '--'$/,
    ],
    [
      { name: "t", options: [{ name: "--foo" }], subcommands: [{ name: "--foo" }] },
      "Subcommand `t --foo` (index 0) has the name '--foo', but the parser reads it as the option `--foo`",
    ],
    // A persistent option has to work with the directives of every command it reaches.
    [
      {
        name: "t",
        parserDirectives: { flagsArePosixNoncompliant: true },
        options: [{ name: "-verbose", isPersistent: true }],
        subcommands: [{ name: "sub", parserDirectives: { flagsArePosixNoncompliant: false } }],
      },
      /^In `t sub`, option `t -verbose` \(index 0\) has the name '-verbose'/,
    ],
    [{ name: "test", options: [sep(":")] }, /^Option `test --o` \(index 0\) is written '--o:<argument>'/],
    [
      { name: "test", parserDirectives: { optionArgSeparators: [] }, options: [sep(true)] },
      /^Option `test --o` \(index 0\) is written '--o=<argument>'/,
    ],
    [
      {
        name: "test",
        options: [sep("=", true)],
        subcommands: [{ name: "sub", parserDirectives: { optionArgSeparators: ":" } }],
      },
      /^In `test sub`, option `test --o` \(index 0\) is written '--o=<argument>'/,
    ],
  ];
  for (const [spec, message] of fails) {
    await expect(check(spec)).rejects.toThrow(message);
  }
});

test("testing: a persistent option listed again by a command that inherits it is reported as that", async () => {
  const verbose: Option = { name: "--verbose", isPersistent: true };
  const spec: Spec = { name: "cli", options: [verbose], subcommands: [{ name: "a", options: [verbose] }] };
  await expect(runSpecCheck("assertPersistentOptionNamesAreNotReused", spec)).rejects.toThrow(
    "Option `cli a --verbose` (index 0) is a persistent option that `cli a` already has from above, `cli --verbose`. Remove it from `cli a`.",
  );
});

test("testing: assertVersionsArePrintable", async () => {
  await runSpecCheck("assertVersionsArePrintable", { name: "test" });
  await runSpecCheck("assertVersionsArePrintable", { name: "test", version: "\n  test 1.0.0\n  node 26\n" });
  await expect(runSpecCheck("assertVersionsArePrintable", { name: "test", version: "" })).rejects.toThrow(
    "Command `test` has a `version` with no text.",
  );
  await expect(
    runSpecCheck("assertVersionsArePrintable", {
      name: "test",
      subcommands: [{ name: "sub", version: "\n  \n" }],
    }),
  ).rejects.toThrow("Subcommand `test sub` (index 0) has a `version` with no text.");
  await expect(runSpecCheck("assertVersionsArePrintable", { name: "test", version: "1\0" })).rejects.toThrow(
    "Command `test` has a NUL character in its `version`.",
  );
});

test("testing: assertVersionOptionsHaveVersions", async () => {
  await runSpecCheck("assertVersionOptionsHaveVersions", {
    name: "test",
    version: "1.0.0",
    options: [version],
  });
  await expect(
    runSpecCheck("assertVersionOptionsHaveVersions", { name: "test", options: [version] }),
  ).rejects.toThrow("Option `test -v|--version` (index 0) prints the version, but `test` has no `version`.");
  // A copy with other names is the same option.
  await expect(
    runSpecCheck("assertVersionOptionsHaveVersions", {
      name: "test",
      version: "1.0.0",
      subcommands: [{ name: "sub", options: [help, { ...version, name: "--version" }] }],
    }),
  ).rejects.toThrow(
    "Option `test sub --version` (index 1) prints the version, but `test sub` has no `version`.",
  );
  // A loaded command's version is its own.
  await runSpecCheck("assertVersionOptionsHaveVersions", {
    name: "test",
    subcommands: [
      { name: "plugin", loadSpec: () => ({ name: "plugin", version: "0.3.0", options: [version] }) },
    ],
  });
  await expect(
    runSpecCheck("assertLoadedCommandsMatch", {
      name: "test",
      subcommands: [
        { name: "plugin", version: "0.3.0", loadSpec: () => ({ name: "plugin", options: [version] }) },
      ],
    }),
  ).rejects.toThrow("has a `loadSpec` and sets `version`");
});
