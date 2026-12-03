import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildCompletion } from "./build-completion.js";
import { zshScript } from "../src/completion/zsh.js";
import { fishScript } from "../src/completion/fish.js";
import { complete } from "../src/completion/index.js";
import { completion } from "../src/completion.js";
import { formatCandidates } from "../src/completion/format.js";
import { choice } from "../src/schemas.js";
import { seq, optional } from "../src/combinators.js";
import type { Spec, Subcommand } from "../src/types.js";
import { asArray } from "../src/util.js";
import { generator } from "./fuzz/generate.js";
import { captureConsole, run } from "./helpers.js";
import { zshInstalls, zshSetup, zshDriver } from "./zsh-helpers.js";

const hasZsh = spawnSync("zsh", ["--version"], { stdio: "ignore" }).status === 0;
const zsh = test.skipIf(!hasZsh || process.platform === "win32");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const dir = mkdtempSync(join(tmpdir(), "cli-native-zsh-"));
// Without the protocol the tests set, so the scripts have to set it themselves.
const { SHELL_COMPLETION_PROTOCOL: _, ...inherited } = process.env;
const env = { ...inherited, PATH: `${dir}:${process.env.PATH}` };
let serial = 0;

beforeAll(async () => {
  await buildCompletion(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "package.json"), '{"type":"module"}');
}, 30_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Input = readonly [before: readonly string[], word: string];

/** Run the shell's scanner and collect its _describe arguments without filtering. */
function candidates(script: string, name: string, inputs: readonly Input[]): string[][] {
  const source = [
    "compdef() { __test_complete=$1; }",
    '_message() { print -r -- "MESSAGE $*"; }',
    '_describe() { local array=$4 line; for line in "${(@P)array}"; do print -r -- "$line"; done; array=$6; for line in "${(@P)array}"; do print -r -- "$line"$\'\\t\'; done; }',
    script,
    ...inputs.flatMap(([before, word]) => [
      `words=( ${quote(name)} ${before.map((value) => quote(quote(value))).join(" ")} ${quote(word)} )`,
      `CURRENT=${before.length + 2}; PREFIX=${quote(word)}; SUFFIX=''`,
      '"$__test_complete"',
      "print -r -- ---",
    ]),
  ].join("\n");
  const file = join(dir, `candidates-${serial++}.zsh`);
  writeFileSync(file, source);
  return execFileSync("zsh", ["-f", file], { cwd: dir, env, encoding: "utf8", timeout: 30_000 })
    .split("---\n")
    .slice(0, -1)
    .map((block) => block.split("\n").filter(Boolean).sort());
}

async function parity(spec: Spec, inputs: readonly Input[]) {
  const actual = candidates(zshScript(spec), spec.name, inputs);
  for (let index = 0; index < inputs.length; index++) {
    const [before, word] = inputs[index];
    const expected = [...new Set(formatCandidates(await complete(spec, before, word), "zsh", word))].sort();
    expect(actual[index], JSON.stringify(inputs[index])).toEqual(expected);
  }
}

zsh.each([false, true])(
  "options with optional values are offered bare (variadic: %s)",
  async (isVariadic) => {
    const spec: Spec = {
      name: "optional-values",
      options: [
        {
          name: "--items",
          args: { isOptional: true, isVariadic: isVariadic || undefined, suggestions: ["value"] },
          requiresSeparator: true,
        },
      ],
    };
    await parity(spec, [
      [[], "--"],
      [["--items"], "v"],
      [[], "--items=v"],
    ]);
  },
);

zsh.each([false, true])(
  "short option values consume the rest of a cluster (optional: %s)",
  async (isOptional) => {
    const spec: Spec = {
      name: "short-values",
      options: [
        { name: "-a", args: { isOptional: isOptional || undefined, suggestions: ["before", "beyond"] } },
        { name: "-b" },
      ],
    };
    await parity(spec, [
      [["-ab"], "-"],
      [["-a=b"], "-"],
      [["-ba"], "-"],
      [["-a"], "b"],
      [[], "-ab"],
      [[], "-a=b"],
    ]);
  },
);

/** Drive an actual completion widget in an interactive Zsh through a PTY. */
function drive(
  script: string,
  name: string,
  lines: readonly string[],
  install: keyof typeof zshInstalls = "eval",
  cwd = dir,
  styles = "",
): Map<string, string[]> {
  const root = join(dir, `interactive-${serial++}`);
  mkdirSync(root);
  mkdirSync(join(root, "fpath"));
  writeFileSync(join(root, "forge.zsh"), script);
  if (install === "fpath") {
    writeFileSync(join(root, "fpath", `_${name}`), script);
  }
  const installation =
    install === "functions"
      ? `functions[_${name}]="$(<$DIR/forge.zsh)"; compdef _${name} ${quote(name)}`
      : zshInstalls[install];
  writeFileSync(
    join(root, "setup.zsh"),
    zshSetup(installation).replace('print -r -- "REA""DY"', `${styles}\nprint -r -- "REA""DY"`),
  );
  writeFileSync(join(root, "drive.zsh"), zshDriver);
  const output = execFileSync("zsh", ["-f", join(root, "drive.zsh"), root, ...lines], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return new Map(
    output
      .split("--- ")
      .filter(Boolean)
      .map((part) => {
        const [line, ...rest] = part.split("\n");
        return [line, rest.filter(Boolean)];
      }),
  );
}

zsh("static Zsh completion preserves command scope, option uses, argument slots and directives", async () => {
  const help: Subcommand = { name: ["help", "h"], args: { suggestions: ["topic"] } };
  const spec: Spec = {
    name: "native-zsh",
    options: [
      { name: ["-v", "--verbose"], isRepeatable: 2, isPersistent: true },
      {
        name: ["-m", "--mode"],
        args: [{ suggestions: ["fast", "slow", "-5"] }, { suggestions: ["optional"], isOptional: true }],
      },
      { name: "--items", args: { suggestions: ["item"], isVariadic: true } },
      { name: "--joined", requiresSeparator: true, args: { suggestions: ["prod", "dev"] } },
      { name: "--secret", hidden: true, args: { suggestions: ["hidden-value"] } },
      { name: "--quiet", exclusiveOn: ["--verbose"] },
      { name: "--required", isRequired: true, dependsOn: ["--mode"] },
    ],
    args: [{ suggestions: ["first", "help", "ghost"] }, { suggestions: ["rest"], isVariadic: true }],
    subcommands: [
      help,
      {
        name: ["build", "b"],
        options: [{ name: "--local" }],
        args: { suggestions: ["input"], isVariadic: true },
        subcommands: [{ name: "help", args: { suggestions: ["local"] } }],
      },
      { name: "ghost", hidden: true, args: { suggestions: ["boo"] } },
      {
        name: "literal",
        parserDirectives: { flagsArePosixNoncompliant: true, optionArgSeparators: ":" },
        options: [{ name: ["-mode", "-long"], args: { suggestions: ["auto"] } }, { name: "-flag" }],
        args: { suggestions: ["argument"] },
      },
      {
        name: "ordered",
        parserDirectives: { optionsMustPrecedeArguments: true },
        options: [{ name: "--local" }],
        args: { suggestions: ["argument"], isVariadic: true },
      },
    ],
  };
  const marker = join(dir, "static-calls");
  writeFileSync(join(dir, spec.name), `#!/bin/sh\nprintf called >> ${quote(marker)}\n`, { mode: 0o755 });
  await parity(spec, [
    [[], ""],
    [[], "--"],
    [[], "bu"],
    [["--mode"], ""],
    [["--mode"], "-"],
    [["--mode", "fast"], ""],
    [["--mode", "fast", "optional"], ""],
    [["--items"], ""],
    [["--items", "build"], ""],
    [["--items", "item", "--quiet"], ""],
    [[], "--mode=f"],
    [[], "-vmf"],
    [["-vmfast"], ""],
    [["-vv"], ""],
    [["--quiet"], ""],
    [["--secret"], ""],
    [["ghost"], ""],
    [["b"], ""],
    [["b", "help"], ""],
    [["b", "h"], ""],
    [["first", "rest"], ""],
    [["--"], ""],
    [["--", "build"], ""],
    [[], "--joined=p"],
    [["literal"], ""],
    [["literal", "-mode"], ""],
    [["literal"], "-mode:a"],
    [["ordered", "argument"], "--"],
  ]);
  expect(existsSync(marker)).toBe(false);
});

zsh(
  "generated specs match in-process completion for all static candidates",
  async () => {
    for (let seed = 1; seed <= Number(process.env.ZSH_CASES ?? 100); seed++) {
      const generated = generator(seed, { hiddenSubcommands: true, help: true, shared8: true });
      const spec = generated.spec();
      let argNumber = 0;
      const enrich = (command: Subcommand) => {
        for (const arg of [
          ...asArray(command.args),
          ...(command.options ?? []).flatMap((option) => asArray(option.args)),
        ]) {
          arg.suggestions = [`value${++argNumber}`, "other", "build", "-5"];
        }
        for (const child of command.subcommands ?? []) {
          enrich(child);
        }
      };
      enrich(spec);
      const inputs: Input[] = [
        [[], ""],
        [[], "-"],
        [[], "--"],
      ];
      for (let i = 0; i < 8; i++) {
        const words = generated.input(spec);
        inputs.push([words, ""], [words, "--"]);
        if (words.length) {
          inputs.push([words.slice(0, -1), words.at(-1)!]);
        }
      }
      try {
        await parity(spec, inputs);
      } catch (error) {
        throw new Error(`Zsh parity seed ${seed}: ${JSON.stringify(spec)}`, { cause: error });
      }
    }
  },
  30_000,
);

zsh.each(Object.keys(zshInstalls) as (keyof typeof zshInstalls)[])(
  "native Zsh completion quotes values and respects incomplete suffixes via %s",
  (install) => {
    const spec: Spec = {
      name: "native-quoted",
      args: {
        suggestions: [
          { name: ["my file.txt", "other file.txt"], description: "\n A file\n another line" },
          "http://example.com",
          "a:b",
          "back\\slash",
          "$(touch PWNED)",
          "it's quoted",
          { name: "user@", incomplete: true },
          { name: "bad\nvalue" },
          "",
        ],
      },
    };
    const lines = [
      "native-quoted ",
      "native-quoted a:",
      "native-quoted ht",
      "native-quoted 'my f",
      "native-quoted back",
      "native-quoted \\$(",
      "native-quoted user",
    ];
    const output = drive(zshScript(spec), spec.name, lines, install);
    expect(output.get(lines[1])).toContain("LINE<native-quoted a:b >");
    expect(output.get(lines[2])).toContain("LINE<native-quoted http://example.com >");
    expect(output.get(lines[3])).toContain("LINE<native-quoted 'my file.txt' >");
    expect(output.get(lines[4])).toContain("LINE<native-quoted back\\\\slash >");
    expect(output.get(lines[5])).toContain("LINE<native-quoted \\$\\(touch\\ PWNED\\) >");
    expect(output.get(lines[6])).toContain("LINE<native-quoted user@>");
    expect(output.get(lines[0])).toContain("MATCH<my file.txt>");
    expect(output.get(lines[0])).toContainEqual(expect.stringMatching(/^DISPLAY<-- A file +>$/));
    expect(existsSync(join(dir, "PWNED"))).toBe(false);
  },
);

zsh("native Zsh completion honors the user's matcher-list", () => {
  const spec: Spec = { name: "native-matcher", args: { suggestions: ["Upper"] } };
  expect(
    drive(
      zshScript(spec),
      spec.name,
      ["native-matcher up"],
      "eval",
      dir,
      `zstyle ':completion:*' matcher-list 'm:{a-z}={A-Z}'`,
    ).get("native-matcher up"),
  ).toContain("LINE<native-matcher Upper >");
});

zsh("finite parser grammars compile to static incremental completions in Zsh and Fish", async () => {
  const parser = seq(optional("v"), choice("debug", choice("release", "rel")), "@", choice("us", "uk")).map(
    (parts) => parts,
  );
  const enumSchema = {
    "~standard": {
      version: 1 as const,
      vendor: "test",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => ({ enum: ["Alpha", "Beta", 7] }) },
    },
  };
  const spec: Spec = {
    name: "native-parser",
    options: [
      { name: "--mode", args: { parse: parser } },
      { name: "--enum", args: { parse: enumSchema } },
    ],
    args: { parse: choice("a", "abc", choice("def", "d")) },
  };
  const marker = join(dir, "parser-calls");
  writeFileSync(join(dir, spec.name), `#!/bin/sh\nprintf called >> ${quote(marker)}\n`, { mode: 0o755 });
  await parity(spec, [
    [[], ""],
    [[], "a"],
    [[], "abc"],
    [[], "D"],
    [["--mode"], ""],
    [["--mode"], "v"],
    [["--mode"], "vdebug"],
    [["--mode"], "vdebug@"],
    [["--mode"], "vdebug@u"],
    [["--mode"], "vdebug@us"],
    [[], "--mode=rel"],
    [[], "--mode=rel@u"],
    [["--enum"], ""],
    [["--enum"], "alpha"],
  ]);
  expect(existsSync(marker)).toBe(false);
  if (spawnSync("fish", ["--version"], { stdio: "ignore" }).status === 0) {
    const file = join(dir, "parser.fish");
    writeFileSync(file, fishScript(spec));
    const result = execFileSync(
      "fish",
      ["--no-config", "-c", `source ${quote(file)}; complete -C 'native-parser --mode=vdebug@u'`],
      { cwd: dir, env, encoding: "utf8" },
    );
    expect(result.trim().split("\n").sort()).toEqual(["--mode=vdebug@uk", "--mode=vdebug@us"]);
    expect(existsSync(marker)).toBe(false);
  }
});

zsh("native filesystem templates keep Zsh directory handling and attached prefixes", () => {
  const cwd = join(dir, "paths");
  mkdirSync(cwd);
  mkdirSync(join(cwd, "a folder"));
  writeFileSync(join(cwd, "a file"), "");
  const spec: Spec = {
    name: "native-paths",
    args: { template: "folders" },
    options: [{ name: "--file", args: { template: "filepaths" } }],
  };
  const output = drive(
    zshScript(spec),
    spec.name,
    ["native-paths a", "native-paths --file a\\ fi", "native-paths --file=a\\ fi"],
    "eval",
    cwd,
  );
  expect(output.get("native-paths a")).toContain("LINE<native-paths a\\ folder/>");
  expect(output.get("native-paths --file a\\ fi")).toContain("LINE<native-paths --file a\\ file >");
  expect(output.get("native-paths --file=a\\ fi")).toContain("LINE<native-paths --file=a\\ file >");
});

zsh("completion zsh is a lazy subcommand and leaves application loaders unloaded", async () => {
  let loaded = 0;
  const spec: Spec = {
    name: "native-lazy",
    subcommands: [
      completion,
      {
        name: "remote",
        loadSpec() {
          loaded++;
          throw Error("must stay unloaded");
        },
      },
    ],
  };
  const output = await captureConsole(() => run(spec, ["completion", "zsh"]));
  expect(output.code).toBe(0);
  expect(output.stderr).toBe("");
  expect(loaded).toBe(0);
  expect(output.stdout).toContain("Native Zsh completions");
  execFileSync("zsh", ["-n"], { input: output.stdout });
});

zsh("runtime suggesters and complex parsers preserve context and loaded command specs", () => {
  const name = "native-runtime";
  const app = join(dir, "app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  const log = join(dir, "runtime-calls");
  writeFileSync(
    app,
    `import {run,completion,seq,uint,choice} from ${JSON.stringify(index)};
import {appendFileSync} from 'node:fs';
run({name:${JSON.stringify(name)},options:[{name:'--tag',isPersistent:true,args:{default:'default'}}],subcommands:[completion,
{name:'deploy',args:{suggestions:['fixed'],isVariadic:true,suggest:[async init=>{appendFileSync(${JSON.stringify(log)},JSON.stringify({word:init.word,args:init.args,separator:init.argSeparatorIndex,path:init.path.map(c=>c.name),tag:init.options.get('--tag'),shell:process.env.SHELL_COMPLETION_GENERATOR})+String.fromCharCode(10));return [{name:'dynamic',description:'From app'}]},()=>['second']]},options:[{name:'--size',args:{parse:seq(uint,'x',choice('small','large'))}},{name:'--target',args:{suggest:({word})=>[word+'-target']}}]},
{name:'remote',loadSpec:async()=>({name:'remote',options:[{name:'--loaded'}],args:{suggestions:['remote-value']}})}],action(){throw Error('action ran')}});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const script = execFileSync(join(dir, name), ["completion", "zsh"], { encoding: "utf8" });
  const result = candidates(script, name, [
    [["--tag", "two words", "deploy"], ""],
    [["deploy"], "--target=prod"],
    [["deploy", "--size"], "12x"],
    [["remote"], ""],
    [["remote"], "--"],
    [["--tag", "custom", "deploy", "--", "first value"], "d"],
  ]);
  expect(result[0]).toEqual(["--size", "--target", "dynamic:From app", "fixed", "second"].sort());
  expect(result[1]).toEqual(["--target=prod-target"]);
  expect(result[2]).toEqual(["12xlarge", "12xsmall"]);
  expect(result[3]).toEqual(["--loaded", "--tag", "remote-value"]);
  expect(result[5]).toEqual(["dynamic:From app", "fixed", "second"]);
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(calls).toEqual([
    { word: "", args: [], separator: -1, path: [name, "deploy"], tag: "two words", shell: "zsh" },
    { word: "d", args: ["first value"], separator: 0, path: [name, "deploy"], tag: "custom", shell: "zsh" },
  ]);
});

zsh("a script that's out of date shows the CLI's message", () => {
  const name = "native-outdated";
  const app = join(dir, "outdated-app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  writeFileSync(
    app,
    `import {run,completion} from ${JSON.stringify(index)};
run({name:${JSON.stringify(name)},version:process.env.APP_VERSION??'1.0.0\\nnode',subcommands:[completion,{name:'deploy',args:{suggest:()=>['dynamic']}}]});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const generate = (version?: string) =>
    execFileSync(join(dir, name), ["completion", "zsh"], {
      encoding: "utf8",
      env: { ...env, ...(version === undefined ? {} : { APP_VERSION: version }) },
    });
  const current = generate();
  const message = `MESSAGE -r The completion script for ${name} is out of date. Load the output of \`${name} completion zsh\` again.`;
  const inputs: Input[] = [[["deploy"], ""]];
  expect(candidates(current, name, inputs)).toEqual([["dynamic"]]);
  expect(candidates(generate("0.9.0"), name, inputs)).toEqual([[message, "dynamic"]]);
  const otherProtocol = current.replace("SHELL_COMPLETION_PROTOCOL=1", "SHELL_COMPLETION_PROTOCOL=0");
  expect(otherProtocol).not.toBe(current);
  expect(candidates(otherProtocol, name, inputs)).toEqual([[message]]);
});

zsh("bundled parsers complete statically and larger grammars still call the runtime", () => {
  const name = "native-bundled-parser";
  const app = join(dir, "parser-app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  const marker = join(dir, "bundled-parser-calls");
  writeFileSync(
    app,
    `import {run,completion,choice,optional,seq} from ${JSON.stringify(index)};
import {appendFileSync} from 'node:fs';
if(process.argv[3]==='complete')appendFileSync(${JSON.stringify(marker)},'called\\n');
const large=choice('start',...Array.from({length:30},(_,i)=>'value'+i));
run({name:${JSON.stringify(name)},subcommands:[completion],options:[{name:'--mode',args:{parse:seq(optional('v'),choice('debug','release'),'@',choice('us','uk')).map(x=>x)}},{name:'--large',args:{parse:seq(large,'/',large)}}]});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const script = execFileSync(join(dir, name), ["completion", "zsh"], { encoding: "utf8" });
  const output = candidates(script, name, [[[], "--mode=vdebug@u"]]);
  expect(output).toEqual([["--mode=vdebug@uk", "--mode=vdebug@us"]]);
  expect(existsSync(marker)).toBe(false);
  expect(candidates(script, name, [[["--large"], "value29/va"]])[0]).toHaveLength(30);
  expect(readFileSync(marker, "utf8")).toBe("called\n");
  rmSync(marker);
  if (spawnSync("fish", ["--version"], { stdio: "ignore" }).status === 0) {
    const fish = execFileSync(join(dir, name), ["completion", "fish"], { encoding: "utf8" });
    const file = join(dir, "bundled-parser.fish");
    writeFileSync(file, fish);
    const result = execFileSync(
      "fish",
      ["--no-config", "-c", `source ${quote(file)}; complete -C '${name} --mode=vdebug@u'`],
      { cwd: dir, env, encoding: "utf8" },
    );
    expect(result.trim().split("\n").sort()).toEqual(["--mode=vdebug@uk", "--mode=vdebug@us"]);
    expect(existsSync(marker)).toBe(false);
  }
});

zsh("command-derived helper names stay distinct when completions are initialized together", () => {
  const names = ["namespace-a-b", "namespace-a_b", "namespace_2d_a_2d_b"];
  const scripts = names.map((name, index) => zshScript({ name, args: { suggestions: [`value${index}`] } }));
  const lines = names.map((name) => `${name} v`);
  const result = drive(scripts.join("\n") + scripts[0], names[0], lines);
  lines.forEach((line, index) => expect(result.get(line)).toContain(`LINE<${names[index]} value${index} >`));
});
