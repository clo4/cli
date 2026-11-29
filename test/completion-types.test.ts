import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsdown";
import { expect, test } from "vitest";
import config from "../tsdown.config.js";

test("published completion types work with specs from the main entrypoint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-completion-types-"));
  try {
    const declarations = (Array.isArray(config) ? config : [config]).find(
      (entry) => typeof entry.dts === "object" && entry.dts.emitDtsOnly,
    );
    expect(declarations).toBeDefined();
    await build({
      ...declarations,
      config: false,
      outDir: join(dir, "dist"),
      sourcemap: false,
      logLevel: "silent",
    });
    writeFileSync(join(dir, "package.json"), readFileSync(new URL("../package.json", import.meta.url)));
    writeFileSync(
      join(dir, "consumer.mts"),
      `
import CLI, { type Spec } from '@clo4/cli';
import { complete, type CompleteOptions, type SuggestInit, type Suggestion, type Suggester, type Shell, type Template } from '@clo4/cli/completion';
// @ts-expect-error Programmatic completion is not in the main entrypoint.
import { complete as previous } from '@clo4/cli';
// @ts-expect-error Completion types come from the completion entrypoint.
import type { SuggestInit as PreviousSuggestInit } from '@clo4/cli';
const shell: Shell = 'fish';
const template: Template = 'folders';
const suggest: Suggester = (init: SuggestInit) => [init.word];
const spec = CLI.spec({ name: 'demo', subcommands: [CLI.completion], args: { template, suggest } });
const input: Spec = spec;
const options: CompleteOptions = { optionsNeedDash: true };
const suggestions: Suggestion[] = await complete(input, [], '', options);
// @ts-expect-error The default export is trimmed as well.
CLI.complete(spec, [], '');
console.log(shell, suggestions);
`,
    );
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../node_modules/typescript/lib/tsc.js", import.meta.url)),
        "--noEmit",
        "--strict",
        "--module",
        "NodeNext",
        "--target",
        "ES2022",
        "consumer.mts",
      ],
      { cwd: dir, encoding: "utf8", timeout: 30_000 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
