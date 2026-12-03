import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { powershellScript } from "../src/completion/powershell.js";
import { nushellScript } from "../src/completion/nushell.js";
import { completionName, nuQuote, psQuote } from "../src/completion/shell.js";
import { formatCandidates } from "../src/completion/format.js";
import { complete } from "../src/completion/index.js";
import { completion } from "../src/completion.js";
import { choice } from "../src/schemas.js";
import { optional, seq } from "../src/combinators.js";
import { asArray } from "../src/util.js";
import type { Spec, Subcommand } from "../src/types.js";
import { generator } from "./fuzz/generate.js";
import { buildCompletion } from "./build-completion.js";
import { captureConsole, run } from "./helpers.js";

const dir = mkdtempSync(join(tmpdir(), "cli-native-data-"));
// Without the protocol the tests set, so the scripts have to set it themselves.
const { SHELL_COMPLETION_PROTOCOL: _, ...inherited } = process.env;
const env = { ...inherited, PATH: `${dir}:${process.env.PATH}`, NU_LOG_LEVEL: "error" };
const ps = process.env.POWERSHELL_BIN ?? "pwsh";
const shells = ["powershell", "nushell"] as const;
type Shell = (typeof shells)[number];
type Input = readonly [before: readonly string[], word: string];
const scripts = { powershell: powershellScript, nushell: nushellScript };
const binaries = { powershell: ps, nushell: "nu" };
const available = Object.fromEntries(
  shells.map((shell) => [shell, spawnSync(binaries[shell], ["--version"], { stdio: "ignore" }).status === 0]),
);
let serial = 0;
beforeAll(async () => {
  await buildCompletion(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "package.json"), '{"type":"module"}');
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function invoke<T = unknown>(shell: Shell, code: string, cwd = dir): T {
  const file = join(dir, `run-${serial++}.${shell === "nushell" ? "nu" : "ps1"}`);
  writeFileSync(file, code);
  const flags = shell === "nushell" ? ["--no-config-file", file] : ["-NoLogo", "-NoProfile", "-File", file];
  return JSON.parse(
    execFileSync(binaries[shell], flags, { cwd, env, encoding: "utf8", timeout: 30_000 }),
  ) as T;
}
function forbiddenCommand(name: string, marker: string): void {
  if (process.platform === "win32") {
    writeFileSync(join(dir, `${name}.cmd`), `@echo called>>"${marker}"\r\n`);
  } else {
    writeFileSync(join(dir, name), `#!/bin/sh\nprintf called >> '${marker}'\n`, { mode: 0o755 });
  }
}
function candidates(
  shell: Shell,
  spec: Spec,
  inputs: readonly Input[],
  script = scripts[shell](spec),
): { value: string; description: string; incomplete: boolean }[][] {
  const prefix = completionName(spec.name, shell);
  if (shell === "nushell") {
    return invoke(
      shell,
      `${script}\n${nuQuote(JSON.stringify(inputs.map(([before, word]) => [before.map(nuQuote), nuQuote(word)])))} | from json | each {|entry| ${prefix}_candidates $${prefix}_data ([${nuQuote(spec.name)}] ++ $entry.0 ++ [$entry.1]) } | to json --raw`,
    ) as ReturnType<typeof candidates>;
  }
  const calls = inputs
    .map(
      ([before, word]) =>
        `,@(${prefix}_candidates @(${before.map(psQuote).join(",")}) ${psQuote(word)} ${psQuote(spec.name)})`,
    )
    .join("\n");
  return invoke(
    shell,
    `${script}\n$ErrorActionPreference='Stop'\n$results=@(\n${calls}\n)\nConvertTo-Json -InputObject @($results) -Depth 30 -Compress`,
  ) as ReturnType<typeof candidates>;
}
async function parity(shell: Shell, spec: Spec, inputs: readonly Input[]) {
  const actual = candidates(shell, spec, inputs);
  for (let index = 0; index < inputs.length; index++) {
    const [before, word] = inputs[index];
    const expected = formatCandidates(
      await complete(spec, before, word, { optionsNeedDash: true }),
      shell,
      word,
      true,
    ).map((line) => {
      const [value, description, incomplete] = line.split("\t");
      return { value, description, incomplete: incomplete === "1" };
    });
    const unique = [...new Map(expected.map((value) => [value.value, value])).values()];
    const sort = (values: typeof expected) => values.sort((a, b) => a.value.localeCompare(b.value));
    expect(sort(actual[index]), `${shell} ${JSON.stringify(inputs[index])}`).toEqual(sort(unique));
  }
}

for (const shell of shells) {
  const native = test.skipIf(!available[shell]);
  native.each([false, true])(
    `${shell} options with optional values are offered bare (variadic: %s)`,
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
      await parity(shell, spec, [
        [[], "--"],
        [["--items"], "v"],
        [[], "--items=v"],
      ]);
    },
  );
  native.each([false, true])(
    `${shell} short option values consume the rest of a cluster (optional: %s)`,
    async (isOptional) => {
      const spec: Spec = {
        name: "short-values",
        options: [
          { name: "-a", args: { isOptional: isOptional || undefined, suggestions: ["before", "beyond"] } },
          { name: "-b" },
        ],
      };
      await parity(shell, spec, [
        [["-ab"], "-"],
        [["-a=b"], "-"],
        [["-ba"], "-"],
        [["-a"], "b"],
        [[], "-ab"],
        [[], "-a=b"],
      ]);
    },
  );
  native(`${shell} native scanner preserves command scopes, argument slots and directives`, async () => {
    const spec: Spec = {
      name: "native-data",
      options: [
        { name: ["-v", "--verbose"], isRepeatable: 2, isPersistent: true },
        {
          name: "--pair",
          args: [{ suggestions: ["first", "-5"] }, { suggestions: ["second"], isOptional: true }],
        },
        { name: "--items", args: { suggestions: ["item"], isVariadic: true } },
        { name: "--joined", requiresSeparator: true, args: { suggestions: ["joined"] } },
        { name: "--quiet", exclusiveOn: ["--verbose"] },
        { name: "--required", isRequired: true, dependsOn: ["--pair"] },
        { name: "--hidden", hidden: true, args: { suggestions: ["hidden-value"] } },
      ],
      args: [{ suggestions: ["position", "help", "ghost"] }, { suggestions: ["rest"], isVariadic: true }],
      parserDirectives: { optionArgSeparators: ["::", ":", "="], subcommandsMatchUniquePrefix: true },
      subcommands: [
        { name: ["help", "h"], args: { suggestions: ["topic"] } },
        {
          name: "build",
          options: [{ name: "--verbose" }],
          subcommands: [{ name: "child" }],
          args: { suggestions: ["build-value"] },
        },
        { name: "ghost", hidden: true },
        {
          name: "literal",
          parserDirectives: { flagsArePosixNoncompliant: true, optionArgSeparators: ":" },
          options: [{ name: "-mode", args: { suggestions: ["auto"] } }, { name: "--literal" }],
        },
        {
          name: "ordered",
          parserDirectives: { optionsMustPrecedeArguments: true },
          options: [{ name: "--local" }],
          args: { suggestions: ["arg"], isVariadic: true },
        },
        {
          name: "plain",
          parserDirectives: {
            optionArgSeparators: [],
            subcommandsMatchUniquePrefix: false,
            flagsArePosixNoncompliant: false,
          },
        },
      ],
    };
    const inputs: Input[] = [
      [[], ""],
      [[], "--"],
      [["-v"], "--"],
      [["-vv"], "--"],
      [["--quiet"], "--"],
      [["--pair"], ""],
      [["--pair", "one"], ""],
      [["--pair", "one", "two"], ""],
      [["--items", "one"], ""],
      [[], "--joined="],
      [[], "--pair::f"],
      [["--hidden"], ""],
      [["bu"], ""],
      [["build", "child"], "--"],
      [["build"], "h"],
      [["build", "help"], ""],
      [["--", "build"], ""],
      [["literal"], ""],
      [["literal"], "-mode:a"],
      [["ordered", "argument"], "--"],
      [["plain"], "--pair="],
    ];
    const marker = join(dir, `${shell}-static-calls`);
    forbiddenCommand(spec.name, marker);
    await parity(shell, spec, inputs);
    expect(existsSync(marker)).toBe(false);
  });
  native(
    `${shell} generated static specs match in-process completion`,
    async () => {
      for (let seed = 1; seed <= Number(process.env.DATA_SHELL_CASES ?? 50); seed++) {
        const generated = generator(seed, {
          hiddenSubcommands: true,
          help: true,
          shared8: true,
        });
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
        for (let index = 0; index < 8; index++) {
          const words = generated.input(spec);
          inputs.push([words, ""], [words, "--"]);
          if (words.length) {
            inputs.push([words.slice(0, -1), words.at(-1)!]);
          }
        }
        try {
          await parity(shell, spec, inputs);
        } catch (error) {
          throw Error(`${shell} parity seed ${seed}: ${JSON.stringify(spec)}`, { cause: error });
        }
      }
    },
    120_000,
  );
  native(`${shell} finite parsers compile statically with incremental completion`, async () => {
    const spec: Spec = {
      name: "native-parser",
      options: [
        {
          name: "--mode",
          args: {
            parse: seq(optional("v"), choice("debug", "release"), "@", choice("us", "uk")).map(
              (value) => value,
            ),
          },
        },
      ],
      args: { parse: choice("auto", "manual") },
    };
    await parity(shell, spec, [
      [[], ""],
      [["--mode"], ""],
      [["--mode"], "vdebug"],
      [["--mode"], "vdebug@u"],
      [[], "--mode=vdebug"],
      [[], "--mode=vdebug@u"],
      [[], "--mode=oops"],
    ]);
  });
  native(`${shell} generation leaves application loaders unloaded`, async () => {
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
    const result = await captureConsole(() => run(spec, ["completion", shell]));
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(loaded).toBe(0);
    expect(result.stdout).toContain(`Native ${shell === "nushell" ? "Nushell" : "PowerShell"} completions`);
  });
}

/** Exercise the installed completion API, rather than only the native scanner. */
function engine(
  shell: Shell,
  script: string,
  lines: readonly string[],
  cwd = dir,
): { value: string; text: string; description: string; append_whitespace?: boolean }[][] {
  if (shell === "nushell") {
    return invoke(
      shell,
      `${script}\n${nuQuote(JSON.stringify(lines))} | from json | each {|line| $line | commandline complete --detailed | each {|match| {value: ($match | get -o display_override | default $match.value), text: $match.value, description: ($match | get -o description | default ''), append_whitespace: ($match | get -o append_whitespace | default false)} } } | to json --raw`,
      cwd,
    ) as ReturnType<typeof engine>;
  }
  return invoke(
    shell,
    `${script}\n$ErrorActionPreference='Stop'\n$lines=@(${lines.map(psQuote).join(",")})\n$results=@(foreach($line in $lines){$result=TabExpansion2 $line $line.Length; ,@($result.CompletionMatches | ForEach-Object { @{value=$_.ListItemText;text=$_.CompletionText;description=$_.ToolTip} })})\nConvertTo-Json -InputObject @($results) -Depth 30 -Compress`,
    cwd,
  ) as ReturnType<typeof engine>;
}

for (const shell of shells) {
  const native = test.skipIf(!available[shell]);
  native(
    `${shell} shell completion preserves quoting, descriptions, incomplete values and data literals`,
    () => {
      const spec: Spec = {
        name: "native-quotes",
        args: {
          suggestions: [
            { name: ["my file", "other file"], description: "First line\nSecond line" },
            "it's quoted",
            "$(touch PWNED)",
            "back\\slash",
            { name: "user@", incomplete: true },
            "@P@",
            "@DATA@",
            "@NAME@",
            "@NAMES@",
            "emoji-😀",
          ],
        },
        options: [{ name: "--target", args: { suggestions: ["prod value"] } }],
      };
      const script = scripts[shell](spec);
      const lines = [
        "native-quotes my",
        "native-quotes 'my f",
        'native-quotes --target="prod v',
        "native-quotes user",
        "native-quotes @",
        "native-quotes emoji",
      ];
      const output = engine(shell, script, lines);
      expect(output[0].map((m) => m.value)).toEqual(["my file"]);
      expect(output[0][0].description).toBe("First line");
      expect(output[1].map((m) => m.value)).toEqual(["my file"]);
      expect(output[2].map((m) => m.value)).toEqual(["--target=prod value"]);
      expect(output[3].map((m) => m.value)).toEqual(["user@"]);
      expect(output[4].map((m) => m.value).sort()).toEqual(["@P@", "@DATA@", "@NAME@", "@NAMES@"].sort());
      expect(output[5].map((m) => m.value)).toEqual(["emoji-😀"]);
      const all = engine(shell, script, ["native-quotes "])[0];
      expect(all.find((m) => m.value === "$(touch PWNED)")?.text).toBe("'$(touch PWNED)'");
      expect(existsSync(join(dir, "PWNED"))).toBe(false);
      if (shell === "nushell") {
        expect(output[3][0].append_whitespace).toBe(false);
      }
    },
  );
  native(`${shell} filesystem templates use shell paths without application callbacks`, () => {
    const cwd = join(dir, `paths-${shell}`);
    mkdirSync(cwd);
    mkdirSync(join(cwd, "a folder"));
    writeFileSync(join(cwd, "a file"), "");
    const spec: Spec = {
      name: "native-paths",
      args: { template: "folders" },
      options: [{ name: "--file", args: { template: "filepaths" } }],
    };
    const marker = join(dir, `paths-${shell}-calls`);
    forbiddenCommand(spec.name, marker);
    const result = engine(
      shell,
      scripts[shell](spec),
      ["native-paths a", "native-paths --file a", "native-paths --file=a"],
      cwd,
    );
    expect(existsSync(marker)).toBe(false);
    expect(result[0]).toHaveLength(1);
    expect(result[0][0].value.replaceAll("\\", "/")).toContain("a folder/");
    for (const matches of result.slice(1)) {
      expect(matches).toHaveLength(2);
      expect(matches.some((m) => m.value.includes("a file"))).toBe(true);
      expect(matches.some((m) => m.value.replaceAll("\\", "/").includes("a folder/"))).toBe(true);
    }
  });
  test.skipIf(!available[shell] || process.platform === "win32")(
    `${shell} bundled parsers stay static and runtime callbacks preserve complete context`,
    () => {
      const name = `native-runtime-${shell}`;
      const app = join(dir, `${name}.mjs`);
      const index = pathToFileURL(join(dir, "dist", "index.js")).href;
      const marker = join(dir, `${name}-calls`);
      const context = join(dir, `${name}-context`);
      writeFileSync(
        app,
        `import {run,completion,seq,uint,choice,optional} from ${JSON.stringify(index)};
import {appendFileSync} from 'node:fs';
if(process.argv[3]==='complete')appendFileSync(${JSON.stringify(marker)},'called\\n');
const large=choice('start',...Array.from({length:30},(_,i)=>'value'+i));
run({name:${JSON.stringify(name)},options:[{name:'--tag',isPersistent:true,args:{default:'default'}}],subcommands:[completion,
{name:'deploy',args:{suggestions:['fixed'],isVariadic:true,suggest:[async init=>{appendFileSync(${JSON.stringify(context)},JSON.stringify({word:init.word,args:init.args,separator:init.argSeparatorIndex,path:init.path.map(c=>c.name),tag:init.options.get('--tag'),shell:process.env.SHELL_COMPLETION_GENERATOR})+'\\n');return [{name:'dynamic',description:'From app'}]},()=>['second']]},options:[{name:'--mode',args:{parse:seq(optional('v'),choice('debug','release'),'@',choice('us','uk')).map(x=>x)}},{name:'--large',args:{parse:seq(large,'/',large)}},{name:'--size',args:{parse:seq(uint,'x',choice('small','large'))}},{name:'--target',args:{suggest:({word})=>[word+'-target']}}]},
{name:'remote',loadSpec:async()=>({name:'remote',options:[{name:'--loaded'}],args:{suggestions:['remote-value']}})}],action(){throw Error('action ran')}});`,
      );
      writeFileSync(join(dir, name), `#!/bin/sh\nexec '${process.execPath}' '${app}' "$@"\n`, {
        mode: 0o755,
      });
      const script = execFileSync(join(dir, name), ["completion", shell], { env, encoding: "utf8" });
      const spec: Spec = { name };
      expect(candidates(shell, spec, [[["deploy"], "--mode=vdebug"]], script)[0]).toEqual([
        { value: "--mode=vdebug@", description: "", incomplete: true },
      ]);
      const parsed = engine(shell, script, [`${name} deploy --mode=vdebug@u`])[0];
      expect(parsed.map((m) => m.value).sort()).toEqual(["--mode=vdebug@uk", "--mode=vdebug@us"]);
      expect(existsSync(marker)).toBe(false);
      const input: Input[] = [
        [["--tag", "two words", "deploy"], ""],
        [["deploy"], "--target=prod"],
        [["deploy", "--size"], "12x"],
        [["remote"], ""],
        [["remote"], "--"],
        [["--tag", "custom", "deploy", "--", "first value"], "d"],
        [["deploy", "--large"], "value29/va"],
      ];
      const output = candidates(shell, spec, input, script);
      expect(output[0].map((m) => m.value)).toEqual(["fixed", "dynamic", "second"]);
      expect(output[1].map((m) => m.value)).toEqual(["--target=prod-target"]);
      expect(output[2].map((m) => m.value)).toEqual(["12xsmall", "12xlarge"]);
      expect(output[3].map((m) => m.value)).toEqual(["remote-value"]);
      expect(output[4].map((m) => m.value)).toEqual(["--loaded", "--tag"]);
      expect(output[5].map((m) => m.value)).toEqual(["fixed", "dynamic", "second"]);
      expect(output[6]).toHaveLength(30);
      const calls = readFileSync(context, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls).toEqual([
        { word: "", args: [], separator: -1, path: [name, "deploy"], tag: "two words", shell },
        { word: "d", args: ["first value"], separator: 0, path: [name, "deploy"], tag: "custom", shell },
      ]);
      const live = engine(shell, script, [
        `${name} --tag 'live value' deploy d`,
        `${name} deploy --target="prod value`,
      ]);
      expect(live[0].map((m) => m.value)).toEqual(["dynamic"]);
      expect(live[1].map((m) => m.value)).toEqual(["--target=prod value-target"]);
    },
  );
}

for (const shell of shells) {
  test.skipIf(!available[shell] || process.platform === "win32")(
    `${shell} shows the CLI's message for a script that's out of date beside other completions`,
    () => {
      const name = `native-outdated-${shell}`;
      const app = join(dir, `${name}.mjs`);
      const index = pathToFileURL(join(dir, "dist", "index.js")).href;
      writeFileSync(
        app,
        `import {run,completion} from ${JSON.stringify(index)};
run({name:${JSON.stringify(name)},version:process.env.APP_VERSION??'1.0.0\\nnode',subcommands:[completion,{name:'deploy',args:{suggest:()=>['kale','kart']}},{name:'remote',loadSpec:()=>({name:'remote',args:{suggestions:['yak','yam']}})}]});`,
      );
      writeFileSync(join(dir, name), `#!/bin/sh\nexec '${process.execPath}' '${app}' "$@"\n`, {
        mode: 0o755,
      });
      const generate = (version?: string) =>
        execFileSync(join(dir, name), ["completion", shell], {
          env: { ...env, ...(version === undefined ? {} : { APP_VERSION: version }) },
          encoding: "utf8",
        });
      // PowerShell completes file names when a completer gives nothing, so
      // no file in the test's directory starts with these words.
      const lines = [`${name} deploy k`, `${name} remote y`, `${name} deploy x`];
      const message = `The completion script for ${name} is out of date. Load the output of \`${name} completion ${shell}\` again.`;
      const shown = (script: string) =>
        engine(shell, script, lines).map((matches) =>
          matches.map(({ value, text, description }) => ({ value, text, description })),
        );
      const values = [
        [
          { value: "kale", text: "kale", description: "kale" },
          { value: "kart", text: "kart", description: "kart" },
        ],
        [
          { value: "yak", text: "yak", description: "yak" },
          { value: "yam", text: "yam", description: "yam" },
        ],
        [],
      ];
      if (shell === "nushell") {
        // Nu shows no description for a value that has none.
        for (const matches of values) {
          for (const match of matches) {
            match.description = "";
          }
        }
      }
      const current = generate();
      expect(shown(current)).toEqual(values);
      // Choosing the note gives back the word as it was. With nothing else to
      // show, there's no note either.
      // PowerShell's list shows no tooltips, so the note is the message itself.
      const note = (word: string) => ({
        value: shell === "nushell" ? "out of date" : message,
        text: word,
        description: message,
      });
      expect(shown(generate("0.9.0"))).toEqual([[...values[0], note("k")], [...values[1], note("y")], []]);
      const otherProtocol = current.replace(/(SHELL_COMPLETION_PROTOCOL\W+)1/, "$10");
      expect(otherProtocol).not.toBe(current);
      expect(shown(otherProtocol)).toEqual([[], [], []]);
    },
  );
}

test.skipIf(!available.nushell)("Nushell preserves previous legacy and named-input completers", () => {
  const scriptsTogether =
    nushellScript({ name: "first-native", args: { suggestions: ["first"] } }) +
    nushellScript({ name: "second-native", args: { suggestions: ["second"] } });
  const code = `$env.config.completions.external.completer = {|spans| [{value: ($spans | last | str uppercase), description: 'Legacy'}]}\n${scriptsTogether}\n['first-native f' 'second-native s' 'another hello'] | each {|line| $line | commandline complete --detailed | get value} | to json --raw`;
  expect(invoke("nushell", code)).toEqual([["first"], ["second"], ["HELLO"]]);
  const named = `$env.config.completions.external.completer = {|token, place| [{value: ($token.text + '-named'), description: $place.kind}]}\n${scriptsTogether}\n'another hello' | commandline complete --detailed | select value description | to json --raw`;
  expect(invoke("nushell", named)).toEqual([{ value: "hello-named", description: "external-arg" }]);
});

test.skipIf(!available.nushell)(
  "Nushell honors matcher settings and keeps argument contexts distinct",
  () => {
    const spec: Spec = {
      name: "native-matcher",
      args: { suggestions: ["production", "Upper"] },
      options: [
        { name: "--one", args: { suggestions: ["prod-one"] } },
        { name: "--two", args: { suggestions: ["prod-two"] } },
      ],
    };
    const script = nushellScript(spec);
    const result = engine("nushell", script, [
      "native-matcher --one p",
      "native-matcher --two p",
      "native-matcher up",
    ]);
    expect(result.map((matches) => matches.map((match) => match.value))).toEqual([
      ["prod-one"],
      ["prod-two"],
      ["Upper"],
    ]);
    expect(
      engine("nushell", script + "\n$env.config.completions.algorithm = 'substring'", [
        "native-matcher duct",
      ])[0].map((match) => match.value),
    ).toEqual(["production"]);
  },
);

test.skipIf(!available.nushell)("Nushell keeps native path component matching", () => {
  const cwd = join(dir, "nu-native-path-matching");
  mkdirSync(join(cwd, "alphaDir", "BetaFolder"), { recursive: true });
  const script = nushellScript({ name: "native-native-path", args: { template: "folders" } });
  expect(engine("nushell", script, ["native-native-path a/B"], cwd)[0].map((match) => match.value)).toEqual([
    "alphaDir/BetaFolder/",
  ]);
});

test.skipIf(!available.powershell)(
  "PowerShell keeps native wildcard matching for directory templates",
  () => {
    const cwd = join(dir, "ps-native-path-matching");
    mkdirSync(cwd);
    mkdirSync(join(cwd, "a folder"));
    writeFileSync(join(cwd, "a file"), "");
    const script = powershellScript({ name: "native-native-path", args: { template: "folders" } });
    expect(
      engine("powershell", script, ["native-native-path a*"], cwd)[0].map((match) =>
        match.value.replaceAll("\\", "/"),
      ),
    ).toEqual(["a folder/"]);
  },
);

test.skipIf(!available.powershell)(
  "PowerShell completion preserves strict-mode profiles and smart quotes",
  () => {
    const spec: Spec = {
      name: "native-profile",
      args: { suggestions: ["left‘right", "left’right", "left‚right", "left‛right"] },
    };
    const code = `Set-StrictMode -Version Latest\n${powershellScript(spec)}
$line='native-profile '
$matches=@((TabExpansion2 $line $line.Length).CompletionMatches)
$values=@(foreach($match in $matches){
  $tokens=$null;$errors=$null
  $ast=[Management.Automation.Language.Parser]::ParseInput($match.CompletionText,[ref]$tokens,[ref]$errors)
  $ast.EndBlock.Statements[0].PipelineElements[0].Expression.Value
})
$keptStrict=$false
try { $MissingCallerVariableCompletionTest } catch { $keptStrict=$true }
@{values=$values;keptStrict=$keptStrict} | ConvertTo-Json -Compress`;
    expect(invoke("powershell", code)).toEqual({
      values: ["left‘right", "left’right", "left‚right", "left‛right"],
      keptStrict: true,
    });
  },
);
