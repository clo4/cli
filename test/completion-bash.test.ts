import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildCompletion } from "./build-completion.js";
import { bashScript } from "../src/completion/bash.js";
import { complete } from "../src/completion/index.js";
import { completion } from "../src/completion.js";
import { formatCandidates } from "../src/completion/format.js";
import type { Spec, Subcommand } from "../src/types.js";
import type { Suggestion } from "../src/completion/types.js";
import { asArray } from "../src/util.js";
import { generator } from "./fuzz/generate.js";
import { captureConsole, run } from "./helpers.js";

const hasBash = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
const hasZsh = spawnSync("zsh", ["--version"], { stdio: "ignore" }).status === 0;
const bash = test.skipIf(!hasBash || process.platform === "win32");
const interactive = test.skipIf(!hasBash || !hasZsh || process.platform === "win32");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const dir = mkdtempSync(join(tmpdir(), "cli-native-bash-"));
// Without the protocol the tests set, so the scripts have to set it themselves.
const { SHELL_COMPLETION_PROTOCOL: _, ...inherited } = process.env;
const env = { ...inherited, PATH: `${dir}:${process.env.PATH}`, INPUTRC: "/dev/null" };
let serial = 0;

beforeAll(async () => {
  await buildCompletion(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "package.json"), '{"type":"module"}');
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
type Input = readonly [before: readonly string[], word: string];

/** Compare scanning and insertion independently of Readline's word splitting. */
function candidates(script: string, name: string, inputs: readonly Input[]): string[][] {
  const fn = script.match(/complete -o nospace -F (\w+) /)![1];
  const source = [
    "complete() { :; }",
    script,
    ...inputs.flatMap(([before, word]) => {
      return [
        `${fn.replace(/_complete$/, "_words")}() { _cli_before=( ${before.map(quote).join(" ")} ); _cli_word=${quote(word)}; _cli_bin=${quote(name)}; _cli_quote=''; _cli_replace=''; }`,
        fn,
        'for value in "${COMPREPLY[@]}"; do printf "%s\\n" "$value"; done',
        "printf '%s\\n' ---",
      ];
    }),
  ].join("\n");
  const file = join(dir, `candidates-${serial++}.bash`);
  writeFileSync(file, source);
  return execFileSync("bash", ["--norc", "--noprofile", file], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 30_000,
  })
    .split("---\n")
    .slice(0, -1)
    .map((block) => block.split("\n").filter(Boolean).sort());
}
async function parity(spec: Spec, inputs: readonly Input[]) {
  const actual = candidates(bashScript(spec), spec.name, inputs);
  for (let index = 0; index < inputs.length; index++) {
    const [before, word] = inputs[index];
    const matches: Suggestion[] = (await complete(spec, before, word, { optionsNeedDash: true })).flatMap(
      (suggestion) =>
        asArray(suggestion.name)
          .filter((name) => name.startsWith(word))
          .map((name) => ({ ...suggestion, name })),
    );
    const expected = [...new Set(formatCandidates(matches, "bash", ""))].sort();
    expect(actual[index], JSON.stringify(inputs[index])).toEqual(expected);
  }
}

bash.each([false, true])(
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

bash.each([false, true])(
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

bash(
  "static Bash completion preserves command scope, option uses, argument slots and directives",
  async () => {
    const help: Subcommand = { name: ["help", "h"], args: { suggestions: ["topic"] } };
    const spec: Spec = {
      name: "native-bash",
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
  },
);

bash(
  "generated specs match in-process completion for all static candidates",
  async () => {
    for (let seed = 1; seed <= Number(process.env.BASH_CASES ?? 100); seed++) {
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
        throw new Error(`Bash parity seed ${seed}: ${JSON.stringify(spec)}`, { cause: error });
      }
    }
  },
  Math.max(30_000, Number(process.env.BASH_CASES ?? 100) * 100),
);

/** Drive Bash's actual Readline completion through a local pseudo-terminal. */
function drive(script: string, lines: readonly string[], cwd = dir): Map<string, string> {
  const root = join(dir, `interactive-${serial++}`);
  mkdirSync(root);
  writeFileSync(join(root, "completion.bash"), script);
  writeFileSync(
    join(root, "setup.bash"),
    [
      "PS1= PS2=",
      `source ${quote(join(root, "completion.bash"))}`,
      `__test_line() { printf '\\nLINE<%s>\\nDONE\\n' "$READLINE_LINE"; }`,
      `bind -x '"\\C-x\\C-p":__test_line'`,
      `printf 'REA''DY\\n'`,
    ].join("\n"),
  );
  const driver = join(root, "driver.zsh");
  writeFileSync(
    driver,
    [
      "zmodload zsh/zpty || exit 2",
      "zpty b bash --norc --noprofile -i",
      `zpty -w b ${quote(`source ${quote(join(root, "setup.bash"))}`)}`,
      "zpty -r b out '*READY*'",
      'for line in "$@"; do',
      `  zpty -w -n b $'\\x15'"$line"$'\\t\\x18\\x10'`,
      "  zpty -r b out '*DONE*'",
      '  print -r -- "--- $line"',
      '  print -r -- "$out"',
      "done",
      "zpty -d b",
    ].join("\n"),
  );
  const output = execFileSync("zsh", ["-f", driver, ...lines], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return new Map(
    output
      .replaceAll("\r", "")
      .split("--- ")
      .filter(Boolean)
      .map((part) => {
        const [line] = part.split("\n");
        return [line, part.match(/LINE<(.*)>/)?.[1] ?? part];
      }),
  );
}

interactive("Readline inserts literal values safely, including quotes and split words", () => {
  const spec: Spec = {
    name: "native-quoted",
    args: {
      suggestions: [
        "my file.txt",
        "http://example.com",
        "a:b",
        "back\\slash",
        "$(touch PWNED)",
        "it's quoted",
        { name: "user@", incomplete: true },
      ],
    },
    options: [{ name: "--url", args: { suggestions: ["http://example.com", "my file.txt"] } }],
  };
  const lines = [
    "native-quoted my\\ f",
    "native-quoted 'my f",
    'native-quoted "my f',
    "native-quoted back",
    "native-quoted \\$\\(",
    "native-quoted 'it",
    "native-quoted user",
    "native-quoted a:",
    "native-quoted http://ex",
    "native-quoted --url=ht",
    'native-quoted --url="my f',
    'native-quoted "--url=my f',
  ];
  const output = drive(bashScript(spec), lines);
  expect(output.get(lines[0])).toBe("native-quoted my\\ file.txt ");
  expect(output.get(lines[1])).toBe("native-quoted 'my file.txt' ");
  expect(output.get(lines[2])).toBe('native-quoted "my file.txt" ');
  expect(output.get(lines[3])).toBe("native-quoted back\\\\slash ");
  expect(output.get(lines[4])).toBe("native-quoted \\$\\(touch\\ PWNED\\) ");
  expect(output.get(lines[5])).toBe("native-quoted 'it'\\''s quoted' ");
  expect(output.get(lines[6])).toBe("native-quoted user@");
  expect(output.get(lines[7])).toBe("native-quoted a:b ");
  expect(output.get(lines[8])).toBe("native-quoted http://example.com ");
  expect(output.get(lines[9])).toBe("native-quoted --url=http://example.com ");
  expect(output.get(lines[10])).toBe('native-quoted --url="my file.txt" ');
  expect(output.get(lines[11])).toBe('native-quoted "--url=my file.txt" ');
  expect(existsSync(join(dir, "PWNED"))).toBe(false);
});

interactive("filesystem templates use Bash path completion and preserve directory suffixes", () => {
  const cwd = join(dir, "paths");
  mkdirSync(cwd);
  mkdirSync(join(cwd, "a folder"));
  writeFileSync(join(cwd, "a file"), "");
  const spec: Spec = {
    name: "native-paths",
    args: { template: "folders" },
    options: [{ name: "--file", args: { template: "filepaths" } }],
  };
  const lines = [
    "native-paths a",
    "native-paths --file a\\ fi",
    "native-paths --file=a\\ fi",
    "native-paths 'a",
  ];
  const output = drive(bashScript(spec), lines, cwd);
  expect(output.get(lines[0])).toBe("native-paths a\\ folder/");
  expect(output.get(lines[1])).toBe("native-paths --file a\\ file ");
  expect(output.get(lines[2])).toBe("native-paths --file=a\\ file ");
  expect(output.get(lines[3])).toBe("native-paths 'a folder/'");
});

bash("completion bash loads only its generator and never enters application loaders", async () => {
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
  const output = await captureConsole(() => run(spec, ["completion", "bash"]));
  expect(output.code).toBe(0);
  expect(output.stderr).toBe("");
  expect(loaded).toBe(0);
  expect(output.stdout).toContain("Native Bash completions");
  execFileSync("bash", ["-n"], { input: output.stdout });
});

bash("runtime suggesters preserve context, shell environment and lazily loaded scopes", () => {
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
  const script = execFileSync(join(dir, name), ["completion", "bash"], { encoding: "utf8" });
  const result = candidates(script, name, [
    [["--tag", "two words", "deploy"], ""],
    [["deploy"], "--target=prod"],
    [["deploy", "--size"], "12x"],
    [["remote"], ""],
    [["remote"], "--"],
    [["--tag", "custom", "deploy", "--", "first value"], "d"],
  ]);
  expect(result[0]).toEqual(["dynamic ", "fixed ", "second "]);
  expect(result[1]).toEqual(["--target=prod-target "]);
  expect(result[2]).toEqual(["12xlarge ", "12xsmall "]);
  expect(result[3]).toEqual(["remote-value "]);
  expect(result[4]).toEqual(["--loaded ", "--tag "]);
  expect(result[5]).toEqual(["dynamic "]);
  const calls = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(calls).toEqual([
    { word: "", args: [], separator: -1, path: [name, "deploy"], tag: "two words", shell: "bash" },
    { word: "d", args: ["first value"], separator: 0, path: [name, "deploy"], tag: "custom", shell: "bash" },
  ]);
  if (hasZsh) {
    const lines = [
      `${name} --tag "live value" deploy d`,
      `${name} --tag escaped\\ value deploy -- 'earlier arg' d`,
      `${name} deploy --target="prod value`,
    ];
    const live = drive(script, lines);
    expect(live.get(lines[0])).toBe(`${name} --tag "live value" deploy dynamic `);
    expect(live.get(lines[1])).toBe(`${name} --tag escaped\\ value deploy -- 'earlier arg' dynamic `);
    expect(live.get(lines[2])).toBe(`${name} deploy --target="prod value-target" `);
    const refreshed = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(refreshed.slice(2)).toEqual([
      { word: "d", args: [], separator: -1, path: [name, "deploy"], tag: "live value", shell: "bash" },
      {
        word: "d",
        args: ["earlier arg"],
        separator: 0,
        path: [name, "deploy"],
        tag: "escaped value",
        shell: "bash",
      },
    ]);
  }
});

bash("a script that's out of date shows the CLI's message where Readline lists completions", () => {
  const name = "native-outdated";
  const app = join(dir, "outdated-app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  writeFileSync(
    app,
    `import {run,completion} from ${JSON.stringify(index)};
run({name:${JSON.stringify(name)},version:process.env.APP_VERSION??'1.0.0\\nnode',subcommands:[completion,{name:'deploy',args:{suggest:()=>['dynamic','other']}}]});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const generate = (version?: string) =>
    execFileSync(join(dir, name), ["completion", "bash"], {
      encoding: "utf8",
      env: { ...env, ...(version === undefined ? {} : { APP_VERSION: version }) },
    });
  /** Complete `deploy <word>` as the Tab with this COMP_TYPE would, giving COMPREPLY and what's printed. */
  const tab = (script: string, type: string, word = "") => {
    const fn = script.match(/complete -o nospace -F (\w+) /)![1];
    const file = join(dir, `outdated-${serial++}.bash`);
    writeFileSync(
      file,
      [
        "complete() { :; }",
        script,
        `${fn.replace(/_complete$/, "_words")}() { _cli_before=( deploy ); _cli_word=${quote(word)}; _cli_bin=${quote(name)}; _cli_quote=''; _cli_replace=''; }`,
        `PS1='$ '; COMP_LINE=${quote(`${name} deploy ${word}`)}; COMP_TYPE=${type}`,
        fn,
        'printf "%s\\n" "${COMPREPLY[@]}"',
      ].join("\n"),
    );
    const result = spawnSync("bash", ["--norc", "--noprofile", file], { cwd: dir, env, encoding: "utf8" });
    return { completions: result.stdout.split("\n").filter(Boolean), printed: result.stderr };
  };
  const message = `The completion script for ${name} is out of date. Load the output of \`${name} completion bash\` again.`;
  const current = generate();
  expect(tab(current, "63")).toEqual({ completions: ["dynamic ", "other "], printed: "" });
  // Another version still completes, and Bash shows nothing beside it.
  expect(tab(generate("0.9.0"), "63")).toEqual({ completions: ["dynamic ", "other "], printed: "" });
  const otherProtocol = current.replace("SHELL_COMPLETION_PROTOCOL=1", "SHELL_COMPLETION_PROTOCOL=0");
  expect(otherProtocol).not.toBe(current);
  // The second Tab lists, so the message goes there, with the prompt again.
  expect(tab(otherProtocol, "63")).toEqual({ completions: [], printed: `\n${message}\n$ ${name} deploy ` });
  expect(tab(otherProtocol, "9")).toEqual({ completions: [], printed: "" });
  // Bash before 4 doesn't say which Tab it is.
  expect(tab(otherProtocol, "''").printed).toBe(`\n${message}\n$ ${name} deploy `);
});

bash("bundled finite parsers complete statically and larger grammars use runtime", () => {
  const name = "native-parser";
  const app = join(dir, "parser-app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  const marker = join(dir, "parser-calls");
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
  const script = execFileSync(join(dir, name), ["completion", "bash"], { encoding: "utf8" });
  expect(candidates(script, name, [[[], "--mode=vdebug@u"]])).toEqual([
    ["--mode=vdebug@uk ", "--mode=vdebug@us "],
  ]);
  expect(candidates(script, name, [[[], "--mode=vdebug"]])).toEqual([["--mode=vdebug@"]]);
  expect(existsSync(marker)).toBe(false);
  if (hasZsh) {
    const line = `${name} --mode=vdebug`;
    expect(drive(script, [line]).get(line)).toBe(`${name} --mode=vdebug@`);
    expect(existsSync(marker)).toBe(false);
  }
  expect(candidates(script, name, [[["--large"], "value29/va"]])[0]).toHaveLength(30);
  expect(readFileSync(marker, "utf8")).toBe("called\n");
});

interactive("command-derived helper names stay distinct when completions are initialized together", () => {
  const names = ["namespace-a-b", "namespace-a_b", "namespace_2d_a_2d_b"];
  const scripts = names.map((name, index) => bashScript({ name, args: { suggestions: [`value${index}`] } }));
  const lines = names.map((name) => `${name} v`);
  const result = drive(scripts.join("\n") + scripts[0], lines);
  lines.forEach((line, index) => expect(result.get(line)).toBe(`${names[index]} value${index} `));
});
