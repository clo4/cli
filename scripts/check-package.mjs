// Exercise the actual tarball in an isolated consumer, without registry access.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "cli-package-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const env = {
  ...process.env,
  npm_config_cache: join(temporary, "cache"),
  npm_config_offline: "true",
  npm_config_update_notifier: "false",
};
const read = (path) => readFileSync(path, "utf8");
const example = (text) => {
  const code = /```ts\n([\s\S]*?)\n```/.exec(text)?.[1];
  assert.ok(code, "A complete TypeScript starter example is required");
  return code;
};

try {
  const [packed] = JSON.parse(
    execFileSync(npm, ["pack", "--ignore-scripts", "--json", "--pack-destination", temporary], {
      cwd: root,
      env,
      encoding: "utf8",
    }),
  );
  const files = new Set(packed.files.map((file) => file.path));
  for (const path of [
    "src/index.ts",
    "src/spec.ts",
    "dist/index.d.ts",
    "dist/docs/README.md",
    "dist/docs/index.md",
    "dist/docs/guides/setting-up-a-project.md",
  ]) {
    assert.ok(files.has(path), `Package is missing ${path}`);
  }
  assert.ok(!files.has("AGENTS.md") && !files.has("CLAUDE.md"), "Local agent instructions must not ship");
  assert.ok(
    ![...files].some((path) => path.startsWith("docs/")),
    "Ship generated docs, rather than the website project",
  );

  const consumer = join(temporary, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
  execFileSync(
    npm,
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      join(temporary, packed.filename),
    ],
    {
      cwd: consumer,
      env,
      stdio: "pipe",
    },
  );
  const installed = join(consumer, "node_modules/@clo4/cli");
  const docs = join(installed, "dist/docs");
  const { version } = JSON.parse(read(join(installed, "package.json")));
  assert.ok(read(join(docs, "README.md")).includes(`@clo4/cli ${version}`));

  const markdown = [join(installed, "README.md")];
  markdown.push(
    ...readdirSync(docs, { recursive: true })
      .filter((file) => file.endsWith(".md"))
      .map((file) => join(docs, file)),
  );
  for (const file of markdown) {
    const text = read(file);
    assert.doesNotMatch(text, /\bCLI\.print\b/, `${file} recommends a removed export`);
    const prose = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\s*$/gm, "");
    for (const [, target] of prose.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z]+:|\/|#)/i.test(target)) {
        continue;
      }
      const path = resolve(dirname(file), decodeURIComponent(target.split("#")[0]));
      assert.ok(existsSync(path), `Broken package documentation link: ${file} -> ${target}`);
    }
  }

  writeFileSync(join(consumer, "spec.ts"), example(read(join(docs, "guides/setting-up-a-project.md"))));
  writeFileSync(join(consumer, "readme.ts"), example(read(join(installed, "README.md"))));
  writeFileSync(join(consumer, "introduction.ts"), example(read(join(docs, "index.md"))));
  writeFileSync(
    join(consumer, "check.ts"),
    `import * as CLI from "@clo4/cli";
import DefaultCLI from "@clo4/cli";
import { testSpec } from "@clo4/cli/testing";
import { spec } from "./spec.ts";
// @ts-expect-error Application output uses console.log or process.stdout.write.
CLI.print;
// @ts-expect-error The default export has the same public interface.
DefaultCLI.print;
if ("print" in CLI || "print" in DefaultCLI) throw new Error("Unexpected public print export");
await testSpec(spec)();
console.log("Spec is valid");
`,
  );
  writeFileSync(
    join(consumer, "main.ts"),
    `import * as CLI from "@clo4/cli";
import { spec } from "./spec.ts";
CLI.run(spec);
`,
  );
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: [],
      },
      include: ["*.ts"],
    }),
  );
  execFileSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", join(consumer, "tsconfig.json")],
    { encoding: "utf8", stdio: "pipe" },
  );
  const run = (...args) => execFileSync(process.execPath, args, { cwd: consumer, encoding: "utf8" });
  assert.equal(run("check.ts"), "Spec is valid\n");
  assert.equal(run("main.ts"), "Hello\n");
  assert.match(run("main.ts", "--help"), /-h, --help/);
  assert.match(run("main.ts", "completion", "zsh"), /Native Zsh completions/);
  console.log(
    `Packed consumer passed: ${packed.entryCount} files, linked documentation, typed starters, spec validation, help and completion`,
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
