import { expect, test } from "vitest";

import { getHelp, helpNames } from "../src/help.js";
import type { Spec, Subcommand } from "../src/types.js";
import { expectIncludes, expectNotIncludes } from "./helpers.js";

test("help: no path, no subcommands", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    description: "019283",
    options: [
      { name: ["-o", "--option"], description: "112233" },
      {
        name: ["--long-first", "--shorter", "-s"],
        description: "998877",
      },
    ],
  };
  const msg = getHelp([spec]);
  expect(msg.startsWith("019283")).toBe(true);
  expectIncludes(msg, "TEST_NAME [flags]\n");
  expectIncludes(msg, "-o, --option");
  expectIncludes(msg, "112233");
  expectIncludes(msg, "-s, --shorter, --long-first");
  expectIncludes(msg, "998877");
});

test("help: hidden options and subcommands are excluded", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [
      { name: "--shown", description: "VISIBLE_FLAG" },
      { name: "--secret", description: "HIDDEN_FLAG", hidden: true },
    ],
    subcommands: [
      { name: "shown-cmd", description: "VISIBLE_CMD" },
      { name: "secret-cmd", description: "HIDDEN_CMD", hidden: true },
    ],
  };
  const msg = getHelp([spec]);
  expectIncludes(msg, "shown-cmd");
  expectIncludes(msg, "VISIBLE_CMD");
  expectIncludes(msg, "--shown");
  expectIncludes(msg, "VISIBLE_FLAG");
  expectNotIncludes(msg, "secret-cmd");
  expectNotIncludes(msg, "HIDDEN_CMD");
  expectNotIncludes(msg, "--secret");
  expectNotIncludes(msg, "HIDDEN_FLAG");
});

test("help: no path, with subcommands", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [{ name: ["-o", "--option"], description: "112233" }],
    subcommands: [
      { name: "unique-name", description: "98765" },
      { name: "very-good", description: "12345" },
    ],
  };
  const msg = getHelp([spec]);
  expect(msg.startsWith("Usage:\n")).toBe(true);
  expectIncludes(msg, "\n  TEST_NAME [flags]\n");
  expectIncludes(msg, "\nCommands:\n");
  expectIncludes(msg, "unique-name");
  expectIncludes(msg, "98765");
  expectIncludes(msg, "very-good");
  expectIncludes(msg, "12345");
});

test("help: path with persistent options", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    action: () => {},
    options: [
      {
        name: ["-o", "--option"],
        description: "112233",
        isPersistent: true,
      },
    ],
    subcommands: [
      {
        name: "unique-name",
        description: "98765",
        options: [{ name: "--silent", description: "888888" }],
      },
      {
        name: "very-good",
        description: "12345",
        options: [{ name: "--not-here", description: "DO NOT INCLUDE" }],
      },
    ],
  };
  const msg = getHelp([spec, spec.subcommands![0]]);
  expectIncludes(msg, "TEST_NAME unique-name");
  expectIncludes(msg, "\nFlags:\n");
  expectIncludes(msg, "\nGlobal flags:\n");
  expectIncludes(msg, "-o, --option");
  expectIncludes(msg, "112233");
  expectIncludes(msg, "--silent");
  expectIncludes(msg, "888888");
  expectNotIncludes(msg, "--not-here");
  expectNotIncludes(msg, "DO NOT INCLUDE");
});

test("help: path with persistent options and no option on command", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    action: () => {},
    options: [
      {
        name: ["-o", "--option"],
        description: "112233",
        isPersistent: true,
      },
    ],
    subcommands: [{ name: "unique-name", description: "98765" }],
  };
  const msg = getHelp([spec, spec.subcommands![0]]);
  expectIncludes(msg, "TEST_NAME unique-name");
  expectNotIncludes(msg, "\nFlags:\n");
  expectIncludes(msg, "\nGlobal flags:\n");
  expectIncludes(msg, "-o, --option");
  expectIncludes(msg, "112233");
  expect(msg.indexOf("\nGlobal flags:\n")).toBeLessThan(msg.indexOf("-o, --option"));
});

test("help: option arguments are summarized", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [
      { name: "--opt", args: { name: "v", isOptional: true }, requiresSeparator: true },
      { name: "--colon", args: { name: "v" }, requiresSeparator: ":" },
      {
        name: "--many",
        args: [
          { name: "x" },
          { name: "y", isOptional: true },
          { name: "z", isVariadic: true, isOptional: true },
        ],
      },
      { name: "--unnamed", args: {} },
    ],
  };
  const msg = getHelp([spec]);
  expectIncludes(msg, "  --opt[=v]  ");
  expectIncludes(msg, "  --colon:<v>  ");
  expectIncludes(msg, "  --many <x> [y] [z]...  ");
  expectIncludes(msg, "  --unnamed <argument>  ");
});

test("help: a multi-line option description stays aligned", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [{ name: "--long-name", description: "line one\nline two" }, { name: "-s" }],
  };
  expectIncludes(
    getHelp([spec]),
    "  --long-name  line one\n               line two\n  -s           No description\n",
  );
});

test("help: a subcommand row shows its aliases and its description's first paragraph", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    subcommands: [{ name: ["longer", "s"], description: "first\nstill first\n\nsecond paragraph" }],
  };
  const msg = getHelp([spec]);
  expectIncludes(msg, "Commands:\n  s, longer  first\n             still first\n");
  expectNotIncludes(msg, "second paragraph");
});

test("help: usage names the longest alias and lists required options", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [{ name: "--token", isPersistent: true, isRequired: true, args: { name: "t" } }],
    subcommands: [{ name: ["s", "longer"], options: [{ name: "--need", isRequired: true }] }],
  };
  const msg = getHelp([spec, spec.subcommands![0]]);
  expectIncludes(msg, "Usage:\n  TEST_NAME longer --need --token <t> [flags]\n");
});

test("help: a description's common indentation is removed", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    description: `
      First line.
        Indented line.
    `,
  };
  expect(getHelp([spec]).startsWith("First line.\n  Indented line.\n\nUsage:")).toBe(true);
});

test("help: every description after a leading newline is shown without its indentation", () => {
  const block = (text: string) => `\n      ${text.split("\n").join("\n      ")}\n    `;
  const spec: Spec = {
    name: "cli",
    options: [{ name: "--force", description: block("Overwrite.\nEven if newer.") }],
    args: { name: "file", description: block("What to copy.") },
    subcommands: [{ name: "sync", description: block("Sync files.\nBoth ways.\n\nMore detail.") }],
  };
  const help = getHelp([spec]);
  expectIncludes(help, "  sync  Sync files.\n        Both ways.\n");
  expectIncludes(help, "  --force  Overwrite.\n           Even if newer.\n");
  expectIncludes(help, "  file  What to copy.\n");
});

test("help: a description after a leading newline loses only its indentation", () => {
  const shown = (description: string) => getHelp([{ name: "cli", description }]).split("\n\nUsage:")[0];
  // The least indented line sets the margin, so no line loses text.
  expect(shown("\n    Indented more.\n  Less.\n")).toBe("  Indented more.\nLess.");
  // A last line with text is kept.
  expect(shown("\nNo trailing newline")).toBe("No trailing newline");
  expect(shown("\n  One.\n  Two.")).toBe("One.\nTwo.");
  // A line of only spaces and tabs is left empty.
  expect(shown("\n  First.\n      \n  Second.\n  ")).toBe("First.\n\nSecond.");
  expect(shown("\n\tTabbed.\n\t\tMore.\n")).toBe("Tabbed.\n\tMore.");
  // A description with nothing in it shows nothing.
  expect(getHelp([{ name: "cli", description: "\n" }]).startsWith("Usage:")).toBe(true);
  expect(getHelp([{ name: "cli", description: "\n   \n  " }]).startsWith("Usage:")).toBe(true);
  // Without a leading newline, a description is shown as written.
  expect(shown("  Kept as written.\n    So is this.")).toBe("  Kept as written.\n    So is this.");
});

test("help: an option that requires a separator shows the separator in effect", () => {
  const sub: Spec = { name: "sub", parserDirectives: { optionArgSeparators: "=" } };
  const spec: Spec = {
    name: "TEST_NAME",
    parserDirectives: { optionArgSeparators: [":", "="] },
    options: [{ name: "--o", args: { name: "v" }, requiresSeparator: true, isPersistent: true }],
    subcommands: [sub],
  };
  expectIncludes(getHelp([spec]), "  --o:<v>  ");
  expectIncludes(getHelp([spec, sub]), "  --o=<v>  ");
});

test("help: an option that another option shadows isn't listed", () => {
  const sub: Spec = {
    name: "sub",
    options: [
      { name: "--g", isPersistent: true, description: "child global" },
      { name: "--l", description: "child local" },
    ],
  };
  const spec: Spec = {
    name: "TEST_NAME",
    options: [
      { name: "--g", isPersistent: true, description: "parent global" },
      { name: "--l", isPersistent: true, description: "parent local" },
      { name: ["-k", "--keep"], isPersistent: true, description: "still reachable" },
    ],
    subcommands: [{ ...sub, options: [...sub.options!, { name: "--keep", isPersistent: true }] }],
  };
  const msg = getHelp([spec, spec.subcommands![0]]);
  expectIncludes(msg, "child global");
  expectIncludes(msg, "child local");
  expectIncludes(msg, "still reachable");
  expectNotIncludes(msg, "parent global");
  expectNotIncludes(msg, "parent local");
});

test("help: an option lists only the names that still refer to it", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    options: [
      { name: ["-a", "--all"], description: "first" },
      { name: "--all", description: "second" },
    ],
  };
  const msg = getHelp([spec]);
  expectIncludes(msg, "  -a     first");
  expectIncludes(msg, "  --all  second");
  expectNotIncludes(msg, "-a, --all");
});

test("help: a version is the last section", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    description: "019283",
    version: "1.4.2",
    options: [{ name: "--verbose", description: "112233" }],
  };
  expect(getHelp([spec])).toBe(
    "019283\n\nUsage:\n  TEST_NAME [flags]\n\nFlags:\n  --verbose  112233\n\nVersion:\n  1.4.2\n",
  );
});

test("help: a version on several lines is dedented and indented under its title", () => {
  const spec: Spec = {
    name: "TEST_NAME",
    version: `
      demo 1.4.2

      node v26.13.1
    `,
  };
  expect(getHelp([spec])).toBe("Usage:\n  TEST_NAME\n\nVersion:\n  demo 1.4.2\n\n  node v26.13.1\n");
});

test("help: a command shows only its own version", () => {
  const sub: Subcommand = { name: "sub" };
  const versioned: Subcommand = { name: "versioned", version: "2.0.0" };
  const spec: Spec = { name: "TEST_NAME", version: "1.4.2", subcommands: [sub, versioned] };
  expectNotIncludes(getHelp([spec, sub]), "Version:");
  expectIncludes(getHelp([spec, versioned]), "Version:\n  2.0.0\n");
});

test("help: the version goes with the description", () => {
  const spec: Spec = { name: "TEST_NAME", description: "019283", version: "1.4.2" };
  expectNotIncludes(getHelp([spec], { description: false }), "Version:");
});

test("helpNames: reads the names after help in place of help", async () => {
  const add: Subcommand = { name: "add" };
  const remote: Subcommand = { name: "remote", subcommands: [add] };
  const help: Subcommand = { name: "help", args: { isVariadic: true, isOptional: true } };
  const spec: Spec = { name: "test", subcommands: [remote, help] };
  const at = [spec, help] as const;

  expect(await helpNames(at, ["remote", "add"])).toMatchObject({ path: [spec, remote, add], error: null });
  expect((await helpNames(at, ["remote", "ad"])).error).toMatchObject({ message: "Unknown command 'ad'" });
  expect((await helpNames(at, ["remote"])).subcommands).toEqual([add]);
  // Help is a subcommand like any other, so its name leads to help.
  expect((await helpNames(at, ["help"])).path).toEqual([spec, help]);
  // With no names, help is for the command it follows.
  expect((await helpNames(at, [])).path).toEqual([spec]);
});
