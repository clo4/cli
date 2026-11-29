import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { rolldown } from "rolldown";
import { build } from "tsdown";
import { afterAll, beforeAll, expect, test } from "vitest";

import config from "../tsdown.config.js";
import * as CLI from "../src/index.js";

// The index bundle as it's published: built with the package's own config.
const dir = mkdtempSync(join(tmpdir(), "clo4-cli-dist-"));
const files = () => readdirSync(dir).filter((file) => file.endsWith(".js"));

beforeAll(async () => {
  for (const entry of (Array.isArray(config) ? config : [config]).filter((entry) =>
    [entry.entry].flat().some((name) => /^src\/(index|completion-(bash|fish|zsh))\.ts$/.test(String(name))),
  )) {
    await build({ ...entry, config: false, outDir: dir, dts: false, sourcemap: false, logLevel: "silent" });
  }
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }');
}, 30_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the native shell generators are separate and the main bundle has no static imports", () => {
  expect(files().sort()).toEqual([
    "completion-bash.js",
    "completion-fish.js",
    "completion-zsh.js",
    "index.js",
  ]);
  expect(readFileSync(join(dir, "index.js"), "utf8")).not.toContain("Native Bash completions");
  expect(readFileSync(join(dir, "index.js"), "utf8")).not.toContain("Native Fish completions");
  expect(readFileSync(join(dir, "index.js"), "utf8")).not.toContain("Native Zsh completions");
  expect(readFileSync(join(dir, "index.js"), "utf8")).not.toMatch(/^import[^(]/m);
});

test.each(["bash", "fish", "zsh"])("ordinary execution succeeds without the native %s module", (shell) => {
  const module = join(dir, `completion-${shell}.js`);
  renameSync(module, `${module}.held`);
  try {
    const code = `import {run,completion} from ${JSON.stringify(pathToFileURL(join(dir, "index.js")).href)};
await run({name:'demo',subcommands:[completion],action(){console.log('ordinary run')}});`;
    expect(execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" })).toBe(
      "ordinary run\n",
    );
  } finally {
    renameSync(`${module}.held`, module);
  }
});

test("index.js exports the public names and nothing else", async () => {
  const built = (await import(pathToFileURL(join(dir, "index.js")).href)) as Record<string, unknown>;
  expect(Object.keys(built).sort()).toEqual(Object.keys(CLI).sort());
});

test("a CLI without parsers or completion bundles without their code", async () => {
  // What a bundler keeps of index.js for a spec that uses neither: anything
  // that runs when the module loads stays, whether the spec uses it or not.
  const entry = join(dir, "cli.js");
  writeFileSync(
    entry,
    `import * as CLI from "./index.js";
CLI.run(CLI.spec({ name: "x", options: [CLI.help], subcommands: [CLI.helpCommand], action() {} }));`,
  );
  const result = await rolldown({ input: entry, platform: "node", logLevel: "silent" });
  const { output } = await result.generate({ format: "esm", codeSplitting: false, minify: true });
  const code = output[0].code;
  // The vendor of a built-in parser, and the shells completion writes scripts for.
  expect(code).not.toContain("@clo4/cli");
  expect(code).not.toContain("nushell");
});

test("a consumer's bundled CLI keeps native generation lazy without shared runtime imports", async () => {
  const entry = join(dir, "with-completion.js");
  writeFileSync(
    entry,
    `import {run, completion} from './index.js'; run({name:'demo',subcommands:[completion]});`,
  );
  const result = await rolldown({ input: entry, platform: "node", logLevel: "silent" });
  const { output } = await result.generate({ format: "esm" });
  const main = output.find((chunk) => chunk.type === "chunk" && chunk.isEntry);
  expect(main?.type).toBe("chunk");
  if (main?.type === "chunk") {
    expect(main.imports).toEqual([]);
    expect(main.dynamicImports).toHaveLength(3);
    expect(main.code).not.toContain("Native Bash completions");
    expect(main.code).not.toContain("Native Zsh completions");
    expect(main.code).not.toContain("Native Fish completions");
  }
  expect(
    output.some((chunk) => chunk.type === "chunk" && chunk.code.includes("Native Bash completions")),
  ).toBe(true);
  expect(
    output.some((chunk) => chunk.type === "chunk" && chunk.code.includes("Native Fish completions")),
  ).toBe(true);
  expect(
    output.some((chunk) => chunk.type === "chunk" && chunk.code.includes("Native Zsh completions")),
  ).toBe(true);
});
