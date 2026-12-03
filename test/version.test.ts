import { expect, test } from "vitest";

import { version } from "../src/index.js";
import type { Spec, Subcommand } from "../src/types.js";
import { captureConsole, run } from "./helpers.js";

const deploy: Subcommand = { name: "deploy", action: () => {} };

test("version: prints the root's version under either name", async () => {
  const spec: Spec = { name: "demo", version: "1.4.2", options: [version], subcommands: [deploy] };
  for (const name of ["-v", "--version"]) {
    const result = await captureConsole(() => run(spec, [name]));
    expect(result).toMatchObject({ code: 0, stdout: "1.4.2\n", stderr: "" });
  }
});

test("version: prints a version on several lines dedented", async () => {
  const spec: Spec = {
    name: "demo",
    version: `
      demo 1.4.2
      node v26.13.1
    `,
    options: [version],
  };
  const result = await captureConsole(() => run(spec, ["--version"]));
  expect(result.stdout).toBe("demo 1.4.2\nnode v26.13.1\n");
});

test("version: before a subcommand, prints the version of the command that lists it", async () => {
  const spec: Spec = { name: "demo", version: "1.4.2", options: [version], subcommands: [deploy] };
  const before = await captureConsole(() => run(spec, ["-v", "deploy"]));
  expect(before).toMatchObject({ code: 0, stdout: "1.4.2\n" });

  // It isn't persistent.
  const after = await captureConsole(() => run(spec, ["deploy", "-v"]));
  expect(after.code).toBe(1);
  expect(after.stderr).toMatch(/"-v" looks like a flag, but is unknown/);
});

test("version: a subcommand's own copy prints the subcommand's version", async () => {
  const plugin: Subcommand = {
    name: "plugin",
    version: "0.3.0",
    options: [{ ...version, name: "--version" }],
    action: () => {},
  };
  const spec: Spec = { name: "demo", version: "1.4.2", options: [version], subcommands: [plugin] };
  const result = await captureConsole(() => run(spec, ["plugin", "--version"]));
  expect(result).toMatchObject({ code: 0, stdout: "0.3.0\n" });
});

test("version: a loaded command's version is its own", async () => {
  const spec: Spec = {
    name: "demo",
    version: "1.4.2",
    subcommands: [
      {
        name: "plugin",
        loadSpec: async () => ({ name: "plugin", version: "0.3.0", options: [version] }),
      },
    ],
  };
  const result = await captureConsole(() => run(spec, ["plugin", "-v"]));
  expect(result).toMatchObject({ code: 0, stdout: "0.3.0\n" });
});

test("version: doesn't need the command's required inputs", async () => {
  const spec: Spec = {
    name: "demo",
    version: "1.4.2",
    args: { name: "target" },
    options: [version, { name: "--token", args: { name: "token" }, isRequired: true }],
    action: () => {},
  };
  const result = await captureConsole(() => run(spec, ["--version"]));
  expect(result).toMatchObject({ code: 0, stdout: "1.4.2\n", stderr: "" });
});
