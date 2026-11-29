import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { rolldown } from "rolldown";
import { afterAll, beforeAll, expect, test } from "vitest";

import { buildCompletion, completionModules } from "./build-completion.js";
import * as CLI from "../src/index.js";

// The index bundle as it's published: built with the package's own config.
const dir = mkdtempSync(join(tmpdir(), "cli-dist-"));
const files = () =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".js"))
    .map((file) => file.replaceAll("\\", "/"));

beforeAll(async () => {
  await buildCompletion(dir);
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }');
}, 30_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const scriptMarkers = {
  bash: "Native Bash completions",
  fish: "Native Fish completions",
  zsh: "Native Zsh completions",
  powershell: "Register-ArgumentCompleter -Native",
  nushell: "completions.external.completer",
};

function withoutModules(modules: readonly string[], action: () => void): void {
  for (const name of modules) {
    const path = join(dir, "completion", `${name}.js`);
    renameSync(path, `${path}.held`);
  }
  try {
    action();
  } finally {
    for (const name of modules) {
      const path = join(dir, "completion", `${name}.js`);
      renameSync(`${path}.held`, path);
    }
  }
}

function runCLI(argv: readonly string[], before = ""): string {
  const code = `import {run,completion,complete} from ${JSON.stringify(pathToFileURL(join(dir, "index.js")).href)};
${before}
await run({name:'demo',subcommands:[completion],args:{isOptional:true,suggestions:['value']},action(){console.log('ordinary run')}},{argv:${JSON.stringify(argv)}});`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
}

test("all completion implementations are separate self-contained modules", () => {
  expect(files().sort()).toEqual(
    [...completionModules.map((name) => `completion/${name}.js`), "index.js"].sort(),
  );
  for (const file of files()) {
    const code = readFileSync(join(dir, file), "utf8");
    expect(code).not.toMatch(/^import[^(]/m);
    if (file === "index.js" || file === "completion/runtime.js") {
      for (const marker of Object.values(scriptMarkers)) {
        expect(code).not.toContain(marker);
      }
    }
  }
});

test("the eager command can be inspected, listed and used without any implementation modules", () => {
  withoutModules(completionModules, () => {
    expect(runCLI([])).toBe("ordinary run\n");
    expect(
      runCLI(
        ["completion"],
        `
if(completion.loadSpec)throw Error('parent must be eager');
const shells=completion.subcommands.filter(command=>!command.hidden);
if(shells.length!==5||shells.some(command=>typeof command.loadSpec!=='function'))throw Error('missing lazy shell descriptors');
console.log(shells.map(command=>command.name).sort().join(','));
if((await complete({name:'x',args:{suggestions:['value']}},[],'')).length!==1)throw Error('public complete API failed');
`,
      ),
    ).toBe("bash,fish,nushell,powershell,zsh\nSupported shells: bash, zsh, fish, powershell, nushell\n");
  });
});

test.each(Object.entries(scriptMarkers))(
  "%s generation needs only the selected shell module",
  (shell, marker) => {
    withoutModules(
      completionModules.filter((name) => name !== shell),
      () => {
        expect(runCLI(["completion", shell])).toContain(marker);
      },
    );
  },
);

test("runtime completion works without importing any shell generator", () => {
  withoutModules(
    completionModules.filter((name) => name !== "runtime"),
    () => {
      expect(runCLI(["completion", "complete", "--shell", "fish", "--", "--", "v"])).toBe("value\n");
      expect(runCLI(["completion", "complete", "--shell", "bash", "--raw", "--", "--", "v"])).toBe(
        "value\t\t0\n",
      );
    },
  );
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

test("a consumer's bundled CLI keeps all completion implementations lazy without shared runtime imports", async () => {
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
    expect(main.dynamicImports).toHaveLength(6);
    for (const marker of Object.values(scriptMarkers)) {
      expect(main.code).not.toContain(marker);
    }
  }
  for (const marker of Object.values(scriptMarkers)) {
    expect(output.some((chunk) => chunk.type === "chunk" && chunk.code.includes(marker))).toBe(true);
  }
});
