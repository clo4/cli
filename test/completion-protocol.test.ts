import { afterEach, expect, test } from "vitest";

import { completion } from "../src/completion.js";
import { completionProtocol, outdatedExitCode, versionMismatchExitCode } from "../src/completion/shell.js";
import { help } from "../src/help.js";
import { testSpec } from "../src/testing.js";
import type { Spec } from "../src/types.js";
import { captureConsole, run } from "./helpers.js";

const variables = ["SHELL_COMPLETION_PROTOCOL", "SHELL_COMPLETION_CLI_VERSION", "SHELL_COMPLETION_GENERATOR"];
const saved = Object.fromEntries(variables.map((name) => [name, process.env[name]]));

/** Set the variables a script sets for its callback. Undefined takes one away. */
function environment(values: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

afterEach(() => environment(saved));

const spec: Spec = {
  name: "demo",
  description: "Demo",
  version: "\n  demo 1.4.2\n  node v26\n",
  options: [help],
  subcommands: [completion, { name: "deploy", description: "Deploy a service", action: () => {} }],
};

const callback = (...flags: string[]) =>
  captureConsole(() => run(spec, ["completion", "complete", "--shell", "fish", ...flags, "--", "de"]));

const message =
  "The completion script for demo is out of date. Load the output of `demo completion zsh` again.";

test("protocol: a script of this protocol and version gets its completions", async () => {
  environment({ SHELL_COMPLETION_CLI_VERSION: "demo 1.4.2\nnode v26", SHELL_COMPLETION_GENERATOR: "fish" });
  const result = await callback();
  expect(result).toMatchObject({ code: 0, stderr: "" });
  expect(result.stdout).toMatch(/^completion\t.*\ndeploy\tDeploy a service\n/);
});

test("protocol: a script for another version gets a message, then its completions", async () => {
  environment({ SHELL_COMPLETION_CLI_VERSION: "demo 1.4.1", SHELL_COMPLETION_GENERATOR: "zsh" });
  const result = await callback();
  expect(result.code).toBe(versionMismatchExitCode);
  expect(result.stdout).toMatch(/^(.*)\ncompletion\t.*\ndeploy\tDeploy a service\n/);
  expect(result.stdout.split("\n")[0]).toBe(message);
  // A script without a version is for another version of a CLI that has one.
  environment({ SHELL_COMPLETION_CLI_VERSION: undefined });
  expect((await callback()).code).toBe(versionMismatchExitCode);
});

test("protocol: a script without a version matches a CLI without one", async () => {
  const unversioned: Spec = { ...spec, version: undefined };
  environment({ SHELL_COMPLETION_CLI_VERSION: undefined });
  const result = await captureConsole(() =>
    run(unversioned, ["completion", "complete", "--shell", "fish", "--", "de"]),
  );
  expect(result.code).toBe(0);
  // PowerShell can't set a variable to "", so "" is no version too.
  environment({ SHELL_COMPLETION_CLI_VERSION: "" });
  expect(
    (await captureConsole(() => run(unversioned, ["completion", "complete", "--shell", "fish", "--", "de"])))
      .code,
  ).toBe(0);
});

test("protocol: a script of another protocol gets only a message", async () => {
  environment({
    SHELL_COMPLETION_PROTOCOL: String(completionProtocol + 1),
    SHELL_COMPLETION_GENERATOR: "zsh",
  });
  expect(await callback()).toMatchObject({ code: outdatedExitCode, stdout: `${message}\n`, stderr: "" });
});

test("protocol: a script of another protocol gets its message whatever flags it passes", async () => {
  environment({ SHELL_COMPLETION_PROTOCOL: "0", SHELL_COMPLETION_GENERATOR: "bash" });
  const result = await captureConsole(() =>
    run(spec, ["completion", "complete", "--format", "--shell=bash", "-x", "--help", "--", "de"]),
  );
  expect(result).toMatchObject({
    code: outdatedExitCode,
    stdout:
      "The completion script for demo is out of date. Load the output of `demo completion bash` again.\n",
    stderr: "",
  });
});

test("protocol: a script from before the protocol gets nothing to show", async () => {
  // It would offer every line as a completion.
  environment({ SHELL_COMPLETION_PROTOCOL: undefined, SHELL_COMPLETION_GENERATOR: "zsh" });
  expect(await callback()).toMatchObject({ code: outdatedExitCode, stdout: "", stderr: "" });
});

test("protocol: the message names a placeholder for a shell it doesn't know", async () => {
  environment({ SHELL_COMPLETION_PROTOCOL: "0", SHELL_COMPLETION_GENERATOR: undefined });
  expect((await callback()).stdout).toContain("`demo completion <shell>`");
});

test("protocol: the spec checks pass whichever callback the completion command loads", async () => {
  for (const protocol of [String(completionProtocol), "0", undefined]) {
    environment({ SHELL_COMPLETION_PROTOCOL: protocol });
    await expect(testSpec(spec)()).resolves.toBeUndefined();
  }
});
