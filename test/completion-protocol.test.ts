import { createHash } from "node:crypto";

import { afterEach, expect, test } from "vitest";

import { completion } from "../src/completion.js";
import { bashScript } from "../src/completion/bash.js";
import { fishScript } from "../src/completion/fish.js";
import { formatCandidates } from "../src/completion/format.js";
import { nushellScript } from "../src/completion/nushell.js";
import { powershellScript } from "../src/completion/powershell.js";
import { completeCommand } from "../src/completion/runtime.js";
import {
  completionName,
  completionProtocol,
  outdatedExitCode,
  versionMismatchExitCode,
} from "../src/completion/shell.js";
import type { Shell, Suggestion } from "../src/completion/types.js";
import { zshScript } from "../src/completion/zsh.js";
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

/**
 * The hash of what crosses between the scripts and the callback, for each
 * protocol: see `surface` below.
 */
const surfaces: Record<number, string> = {
  1: "94bd5d172a52fce9",
};

test("protocol: what crosses between the scripts and the callback changes only with a new protocol", () => {
  const spec: Spec = { name: "forge", version: "1.0.0", subcommands: [completion] };
  const scripts = {
    bash: bashScript,
    zsh: zshScript,
    fish: fishScript,
    powershell: powershellScript,
    nushell: nushellScript,
  };
  // Each script's callback function: the flags and environment it gives the
  // callback, and how it reads the exit code and the first line.
  const ends = {
    bash: (prefix: string) => [`function ${prefix}_callback {`, "\n}\n"],
    zsh: (prefix: string) => [`function ${prefix}_callback {`, "\n}\n"],
    fish: (prefix: string) => [`function ${prefix}_callback`, "\nend\n"],
    powershell: () => ["  function __callback($values) {", "\n  }\n"],
    nushell: (prefix: string) => [`def ${prefix}_callback [`, "\n}\n"],
  };
  const callbacks: Record<string, string> = {};
  for (const shell of Object.keys(scripts) as Shell[]) {
    const script = scripts[shell](spec);
    const [start, end] = ends[shell](completionName(spec.name, shell));
    const from = script.indexOf(start);
    expect(from, shell).toBeGreaterThanOrEqual(0);
    callbacks[shell] = script.slice(from, script.indexOf(end, from) + end.length);
  }
  // The lines the callback gives back for each shell.
  const suggestions: Suggestion[] = [
    { name: "plain", description: "A description" },
    { name: ["alias", "other"], description: "Two\nlines", incomplete: true },
    { name: "it's: $quoted", description: "" },
  ];
  const formats: Record<string, string[]> = {};
  for (const shell of Object.keys(scripts) as Shell[]) {
    formats[shell] = formatCandidates(suggestions, shell, "");
    formats[`${shell} --raw`] = formatCandidates(suggestions, shell, "", true);
  }
  const surface = {
    callbacks,
    formats,
    flags: (completeCommand.options ?? []).map((option) => option.name),
    exitCodes: { outdated: outdatedExitCode, versionMismatch: versionMismatchExitCode },
  };
  expect(surface).toMatchSnapshot();
  // A saved script keeps the protocol it was generated with, so a change to
  // any of this is a new protocol. Bump `completionProtocol` in
  // src/completion/shell.ts and give the new protocol this hash.
  const hash = createHash("sha256").update(JSON.stringify(surface)).digest("hex").slice(0, 16);
  expect(
    hash,
    `The callback protocol changed. Bump completionProtocol, and add ${completionProtocol + 1}: "<hash>" to \`surfaces\`.`,
  ).toBe(surfaces[completionProtocol]);
});
