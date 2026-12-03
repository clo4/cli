import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildCompletion } from "./build-completion.js";
import { fishScript } from "../src/completion/fish.js";
import { complete } from "../src/completion/index.js";
import { completion } from "../src/completion.js";
import { formatCandidates } from "../src/completion/format.js";
import { readNext } from "../src/completion/resolve.js";
import type { Spec, Subcommand } from "../src/types.js";
import { generator } from "./fuzz/generate.js";
import { asArray } from "../src/util.js";
import { captureConsole, run } from "./helpers.js";

const hasFish = spawnSync("fish", ["--version"], { stdio: "ignore" }).status === 0;
const fish = test.skipIf(!hasFish || process.platform === "win32");
const quote = (value: string) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
const dir = mkdtempSync(join(tmpdir(), "cli-native-fish-"));
// Without the protocol the tests set, so the scripts have to set it themselves.
const { SHELL_COMPLETION_PROTOCOL: _, ...inherited } = process.env;
const shellEnv = { ...inherited, PATH: `${dir}:${process.env.PATH}`, XDG_CONFIG_HOME: dir };
let serial = 0;

beforeAll(async () => {
  await buildCompletion(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "package.json"), '{"type":"module"}');
}, 30_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function drive(script: string, lines: readonly string[], cwd = dir): string[][] {
  const file = join(dir, `script-${serial++}.fish`);
  writeFileSync(file, script);
  const code = [
    `source ${quote(file)}`,
    ...lines.flatMap((line) => [`complete -C ${quote(line)}`, "echo ---"]),
  ].join("\n");
  return execFileSync("fish", ["--no-config", "-c", code], {
    cwd,
    env: shellEnv,
    encoding: "utf8",
    timeout: 30_000,
  })
    .split("---\n")
    .slice(0, -1)
    .map((block) => block.split("\n").filter(Boolean).sort());
}

/** Let Fish apply exactly the same matching to the reference candidates. */
async function parity(spec: Spec, cases: readonly [readonly string[], string][]) {
  const actual = drive(
    fishScript(spec),
    cases.map(
      ([before, word]) => `${spec.name} ${before.map(quote).join(" ")}${before.length ? " " : ""}${word}`,
    ),
  );
  const scripts = await Promise.all(
    cases.map(async ([before, word], index) => {
      const lines = formatCandidates(
        await complete(spec, before, word, { optionsNeedDash: true }),
        "fish",
        word,
      );
      const commands = new Set(
        (await readNext(spec, before, word)).subcommands().flatMap(({ names }) => names),
      );
      // Native command rules keep descriptions separate; values and options
      // use Fish's tab-described output and its corresponding matching rules.
      const dynamic = lines.filter((line) => !commands.has(line.split("\t")[0]));
      return [
        `complete -c reference${index} -f -a ${quote(`(printf '%s\\n' ${dynamic.map(quote).join(" ")})`)}`,
        ...lines
          .filter((line) => commands.has(line.split("\t")[0]))
          .map((line) => {
            const [name, description] = line.split("\t");
            return `complete -c reference${index} -f -a ${quote(quote(name))}${description ? ` -d ${quote(description)}` : ""}`;
          }),
      ].join("\n");
    }),
  );
  const reference = drive(
    scripts.join("\n"),
    cases.map(([, word], index) => `reference${index} ${word}`),
  );
  for (let i = 0; i < cases.length; i++) {
    expect(actual[i], JSON.stringify(cases[i])).toEqual(reference[i]);
  }
}

fish.each([false, true])(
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

fish.each([false, true])(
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

fish("command descriptions do not participate in name matching", async () => {
  const spec: Spec = {
    name: "description-matching",
    subcommands: [{ name: "run", description: "m" }],
  };
  expect(drive(fishScript(spec), ["description-matching m", "description-matching rn"])).toEqual([
    [],
    ["run\tm"],
  ]);
  await parity(spec, [
    [[], "m"],
    [[], "rn"],
  ]);
});

fish(
  "native static rules match the in-process parser across scopes, arguments, and relationships",
  async () => {
    const persistent: Subcommand = {
      name: ["help", "h"],
      args: { suggestions: ["topic"] },
    };
    const spec: Spec = {
      name: "native-static",
      args: [{ suggestions: ["first", "help", "ghost"] }, { suggestions: ["rest"], isVariadic: true }],
      options: [
        { name: ["-v", "--verbose"], isPersistent: true, isRepeatable: 2 },
        {
          name: "--mode",
          args: [{ suggestions: ["fast", "slow", "-5"] }, { suggestions: ["optional"], isOptional: true }],
        },
        { name: "--items", args: { suggestions: ["item"], isVariadic: true } },
        { name: "--optional", args: { suggestions: ["maybe"], isOptional: true } },
        { name: "--quiet", exclusiveOn: ["--verbose"] },
        {
          name: "--required",
          isRequired: true,
          dependsOn: ["--mode"],
          description: "\n  Needed.\n  Another line",
        },
        { name: "--secret", hidden: true, args: { suggestions: ["hidden-value"] } },
      ],
      subcommands: [
        persistent,
        { name: "ghost", hidden: true, args: { suggestions: ["boo"] } },
        {
          name: ["build", "b"],
          args: { suggestions: ["input"], isVariadic: true },
          options: [{ name: "--local" }],
          subcommands: [{ name: "help", args: { suggestions: ["local-topic"] } }],
        },
        { name: "remote", subcommands: [{ name: ["remove", "rm"] }] },
      ],
    };
    // Any unintended process call leaves authoritative evidence.
    writeFileSync(join(dir, spec.name), '#!/bin/sh\nprintf called >> "' + join(dir, "calls") + '"\n', {
      mode: 0o755,
    });
    const cases: [string[], string][] = [
      [[], ""],
      [[], "--"],
      [[], "-"],
      [[], "bu"],
      [[], "BU"],
      [["--mode"], ""],
      [["--mode"], "-"],
      [["--mode", "fast"], ""],
      [["--mode", "fast"], "--"],
      [["--mode", "fast", "optional"], ""],
      [["--mode", "-5"], ""],
      [["--optional"], ""],
      [["--optional"], "bu"],
      [["--optional", "build"], ""],
      [["--items"], ""],
      [["--items", "item"], ""],
      [["--items", "build"], ""],
      [["--items", "item", "--quiet"], "--"],
      [[], "--mode=f"],
      [["--verbose"], "--"],
      [["-vv"], "--"],
      [["--quiet"], "--"],
      [["--verbose"], "--q"],
      [["--secret"], ""],
      [["ghost"], ""],
      [["b"], ""],
      [["b"], "--"],
      [["b", "help"], ""],
      [["remote", "h"], ""],
      [["first"], ""],
      [["first", "rest"], ""],
      [["--"], ""],
      [["--", "build"], ""],
      [["--mode=fast"], ""],
      [["--unknown"], ""],
    ];
    await parity(spec, cases);
    expect(existsSync(join(dir, "calls"))).toBe(false);
  },
);

fish(
  "native option forms support short chains, separators, literal options, and inherited directives",
  async () => {
    const spec: Spec = {
      name: "native-forms",
      parserDirectives: { optionArgSeparators: ["::", ":", "="], subcommandsMatchUniquePrefix: true },
      options: [
        { name: "-a" },
        { name: "-b" },
        { name: ["-m", "--mode"], args: { suggestions: ["fast", "slow"] } },
        {
          name: "--joined",
          requiresSeparator: true,
          args: { suggestions: ["prod", "dev"] },
          isPersistent: true,
        },
        { name: "--equals", requiresSeparator: "=", args: { suggestions: ["yes"] } },
      ],
      subcommands: [
        { name: ["build", "b"], options: [{ name: "--local" }], subcommands: [{ name: "nested" }] },
        {
          name: "literal",
          parserDirectives: { flagsArePosixNoncompliant: true, optionArgSeparators: "=" },
          options: [{ name: ["-mode", "-long"], args: { suggestions: ["auto"] } }, { name: "-flag" }],
          args: { suggestions: ["arg"] },
        },
        {
          name: "ordered",
          parserDirectives: { optionsMustPrecedeArguments: true },
          options: [{ name: "--flag" }],
          args: { suggestions: ["arg"], isVariadic: true },
        },
        {
          name: "disabled",
          parserDirectives: { optionArgSeparators: [] },
          options: [{ name: "-m", args: { suggestions: ["fast"] } }],
        },
      ],
    };
    await parity(spec, [
      [[], "--"],
      [[], "--joined"],
      [[], "--joined::p"],
      [[], "--joined=p"],
      [[], "--equals:y"],
      [[], "--equals=y"],
      [[], "-m"],
      [[], "-mf"],
      [[], "-amf"],
      [[], "-abm:f"],
      [[], "-"],
      [["-ab"], "-"],
      [["-amfast"], ""],
      [["--mode::fast"], ""],
      [["bu"], "--"],
      [["bu", "nes"], "--"],
      [["literal"], ""],
      [["literal"], "m"],
      [["literal", "-mode"], ""],
      [["literal"], "mode=a"],
      [["literal"], "-mode=a"],
      [["literal", "something"], ""],
      [["ordered", "arg"], "--"],
      [["ordered", "arg", "--"], ""],
      [["disabled"], "-mf"],
      [["disabled"], "-m=f"],
    ]);
  },
);

fish(
  "static suggestions keep spaces, quotes, descriptions, incomplete values, and shell syntax literal",
  async () => {
    const spec: Spec = {
      name: "native-quoted",
      args: {
        suggestions: [
          { name: ["my file", "other file"], description: "\n  A file\n  second line" },
          "$(touch PWNED)",
          "(touch PWNED)",
          "back\\slash",
          "it's quoted",
          "Upper",
          "a:b",
          { name: "user@", incomplete: true },
          { name: "bad\nname" },
          { name: "tab\tname" },
          "",
        ],
      },
    };
    await parity(spec, [
      [[], ""],
      [[], "MY"],
      [[], "user"],
      [[], "a:"],
      [[], "\\$("],
      [[], "'my f"],
    ]);
    expect(existsSync(join(dir, "PWNED"))).toBe(false);
  },
);

fish("filesystem templates use Fish path completion without starting the application", () => {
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
    fishScript(spec),
    ["native-paths a", "native-paths --file a", "native-paths --file=a"],
    cwd,
  );
  expect(output[0].map((s) => s.split("\t")[0])).toEqual(["a folder/"]);
  expect(output[1].map((s) => s.split("\t")[0])).toEqual(["a file", "a folder/"]);
  expect(output[2].map((s) => s.split("\t")[0])).toEqual(["--file=a file", "--file=a folder/"]);
});

fish(
  "completion fish is a lazy subcommand and doesn't enter application loaders to generate the script",
  async () => {
    let loaded = 0;
    const spec: Spec = {
      name: "native-lazy",
      subcommands: [
        completion,
        {
          name: "remote",
          loadSpec() {
            loaded++;
            throw new Error("should stay lazy");
          },
        },
      ],
    };
    const output = await captureConsole(() => run(spec, ["completion", "fish"]));
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    expect(output.stdout).toContain("Native Fish completions");
    expect(loaded).toBe(0);
    execFileSync("fish", ["--no-config", "-n"], { input: output.stdout });
  },
);

fish("runtime callbacks preserve suggester context, parser continuations, and lazy commands", () => {
  const name = "native-runtime";
  const app = join(dir, "app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  writeFileSync(
    app,
    `import {run, completion, choice, seq, uint} from ${JSON.stringify(index)};
import {appendFileSync} from 'node:fs';
const log = ${JSON.stringify(join(dir, "runtime-calls"))};
run({name:${JSON.stringify(name)},options:[{name:'--tag',isPersistent:true,args:{default:'default'}}],subcommands:[completion,
{name:'deploy',args:{suggestions:['fixed'],suggest:[async init => {appendFileSync(log,JSON.stringify({word:init.word,args:init.args,path:init.path.map(c=>c.name),separator:init.argSeparatorIndex,tag:init.options.get('--tag'),shell:process.env.SHELL_COMPLETION_GENERATOR})+'\\n');return [{name:'dynamic',description:'From app'}]},()=>['second']]},options:[{name:'--size',args:{parse:seq(uint, 'x', choice('small','large'))}},{name:'--target',args:{suggest:({word})=>[word+'-target']}}]},
{name:'remote',loadSpec:async()=>({name:'remote',options:[{name:'--loaded'}],args:{suggestions:['remote-value']}})}],action(){throw Error('action ran')}});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const script = execFileSync(join(dir, name), ["completion", "fish"], { encoding: "utf8" });
  const output = drive(script, [
    `${name} --tag custom deploy `,
    `${name} deploy --target=prod`,
    `${name} deploy --size 12x`,
    `${name} remote `,
    `${name} remote --`,
    `${name} --tag custom deploy -- first `,
  ]);
  expect(output[0]).toEqual(["dynamic\tFrom app", "fixed", "second"]);
  expect(output[1]).toEqual(["--target=prod-target"]);
  expect(output[2]).toEqual(["12xlarge", "12xsmall"]);
  expect(output[3]).toEqual(["remote-value"]);
  expect(output[4]).toEqual(["--loaded", "--tag"]);
  expect(output[5]).toEqual([]); // non-variadic positional has already been filled
  expect(
    readFileSync(join(dir, "runtime-calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([{ word: "", args: [], path: [name, "deploy"], separator: -1, tag: "custom", shell: "fish" }]);
});

fish(
  "generated specs and partial lines agree with the in-process completer",
  async () => {
    for (let seed = 1; seed <= Number(process.env.FISH_CASES ?? 60); seed++) {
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
      const cases: [string[], string][] = [
        [[], ""],
        [[], "-"],
        [[], "--"],
      ];
      for (let input = 0; input < 8; input++) {
        const words = generated.input(spec);
        cases.push([words, ""], [words, "--"]);
        if (words.length) {
          cases.push([words.slice(0, -1), words.at(-1)!]);
        }
      }
      try {
        await parity(spec, cases);
      } catch (error) {
        throw new Error(`Fish parity seed ${seed}: ${JSON.stringify(spec)}`, { cause: error });
      }
    }
  },
  30_000,
);

fish("a script that's out of date shows the CLI's message above the prompt", () => {
  const name = "native-outdated";
  const app = join(dir, "outdated-app.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  writeFileSync(
    app,
    `import {run,completion} from ${JSON.stringify(index)};
run({name:${JSON.stringify(name)},version:process.env.APP_VERSION??'1.0.0\\nnode',subcommands:[completion,{name:'deploy',args:{suggest:()=>['dynamic']}},{name:'remote',loadSpec:()=>({name:'remote',args:{suggestions:['loaded']}})}]});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const generate = (version?: string) =>
    execFileSync(join(dir, name), ["completion", "fish"], {
      encoding: "utf8",
      env: { ...shellEnv, ...(version === undefined ? {} : { APP_VERSION: version }) },
    });
  /** What Fish completes for each line, and what the script prints besides. */
  const tab = (script: string) => {
    const file = join(dir, `outdated-${serial++}.fish`);
    writeFileSync(file, script);
    const code = [`source ${quote(file)}`, `complete -C '${name} deploy '`, `complete -C '${name} remote '`];
    const result = spawnSync("fish", ["--no-config", "-c", code.join("\n")], {
      cwd: dir,
      env: shellEnv,
      encoding: "utf8",
    });
    return { completions: result.stdout.split("\n").filter(Boolean), printed: result.stderr };
  };
  const message = `The completion script for ${name} is out of date. Load the output of \`${name} completion fish\` again.`;
  const current = generate();
  expect(tab(current)).toEqual({ completions: ["dynamic", "loaded"], printed: "" });
  // Another version still completes, and Fish shows nothing beside it.
  expect(tab(generate("0.9.0"))).toEqual({ completions: ["dynamic", "loaded"], printed: "" });
  const otherProtocol = current.replace("SHELL_COMPLETION_PROTOCOL 1", "SHELL_COMPLETION_PROTOCOL 0");
  expect(otherProtocol).not.toBe(current);
  expect(tab(otherProtocol)).toEqual({ completions: [], printed: `\n${message}\n`.repeat(2) });
});

fish("reused specs, partial alias shadowing, and exclusions keep the parser's option identity", async () => {
  const parent = {
    name: ["-s", "--scope"] as const,
    isPersistent: true as const,
    args: { suggestions: ["parent-value"] },
  };
  const shared = { name: ["-v", "--verbose"] as const, isRepeatable: 2 };
  const help: Subcommand = { name: ["help", "h"], args: { suggestions: ["topic"] } };
  const child: Subcommand = {
    name: "child",
    args: { suggestions: ["argument"] },
    options: [
      { name: "--scope", args: { suggestions: ["child-value"] } },
      { ...shared, name: ["--verbose", "-v"] },
    ],
    subcommands: [help],
  };
  const spec: Spec = {
    name: "native-sharing",
    options: [parent, shared, { name: "--exclude", exclusiveOn: ["--scope"], isPersistent: true }],
    subcommands: [help, child, { name: "other", subcommands: [child] }],
  };
  await parity(spec, [
    [["-v", "child"], "--"],
    [["-vv", "child"], "--"],
    [["child"], "--"],
    [["child", "-s"], ""],
    [["child", "--scope"], ""],
    [["--exclude", "child"], "--"],
    [["child", "--scope", "value"], "--"],
    [["other", "child", "h"], ""],
    [["other", "child", "help", "help"], ""],
  ]);
});

fish("Fish refreshes dynamic values on repeated Tab and keeps parser context for quoted tokens", () => {
  const name = "native-context";
  const app = join(dir, "context.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  const log = join(dir, "context-calls");
  writeFileSync(
    app,
    `import {run, completion, choice} from ${JSON.stringify(index)};
import {appendFileSync,readFileSync} from 'node:fs';
run({name:${JSON.stringify(name)},subcommands:[completion],options:[{name:'--tag',args:{default:'default'}},{name:'--parsed',args:{parse:choice('one','two')}},{name:'--schema',args:{parse:{'~standard':{version:1,vendor:'test',validate:value=>({value}),jsonSchema:{input:()=>({enum:['enum-one','enum-two']})}}}}}],args:[{suggestions:['first']},{isVariadic:true,suggest:init=>{
appendFileSync(${JSON.stringify(log)},JSON.stringify({word:init.word,args:init.args,separator:init.argSeparatorIndex,tag:init.options.get('--tag')})+String.fromCharCode(10));
return [{name:'user@',incomplete:true},readFileSync(${JSON.stringify(join(dir, "changing"))},'utf8')];}}]});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const script = execFileSync(join(dir, name), ["completion", "fish"], { encoding: "utf8" });
  writeFileSync(join(dir, "changing"), "before");
  const file = join(dir, "context.fish");
  writeFileSync(file, script);
  const commandline = `${name} --tag 'two words' -- 'first value' `;
  const output = execFileSync(
    "fish",
    [
      "--no-config",
      "-c",
      [
        `source ${quote(file)}`,
        `complete -C ${quote(commandline)}`,
        `printf after > ${quote(join(dir, "changing"))}`,
        `complete -C ${quote(commandline)}`,
      ].join("\n"),
    ],
    { cwd: dir, env: shellEnv, encoding: "utf8" },
  );
  expect(output).toContain("before\n");
  expect(output).toContain("after\n");
  expect(
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([
    { word: "", args: ["first value"], separator: 0, tag: "two words" },
    { word: "", args: ["first value"], separator: 0, tag: "two words" },
  ]);
  const matches = drive(script, [`${name} --parsed o`, `${name} --schema enum-`, `${name} first user`]);
  expect(matches).toEqual([["one"], ["enum-one", "enum-two"], ["user@", "user@."]]);
});

fish("native templates combine with suggesters and static values, preserving first descriptions", () => {
  const name = "native-mixed";
  const app = join(dir, "mixed.mjs");
  const index = pathToFileURL(join(dir, "dist", "index.js")).href;
  const cwd = join(dir, "mixed-paths");
  mkdirSync(cwd);
  mkdirSync(join(cwd, "folder"));
  writeFileSync(join(cwd, "file"), "");
  writeFileSync(
    app,
    `import {run,completion} from ${JSON.stringify(index)};run({name:${JSON.stringify(name)},subcommands:[completion],args:{suggestions:[{name:'folder/',description:'From spec'}],suggest:()=>['dynamic'],template:'folders'}});`,
  );
  writeFileSync(join(dir, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(app)} "$@"\n`, {
    mode: 0o755,
  });
  const script = execFileSync(join(dir, name), ["completion", "fish"], { encoding: "utf8" });
  expect(drive(script, [`${name} `], cwd)).toEqual([
    ["completion\tPrint a shell completion script", "dynamic", "folder/\tFrom spec"],
  ]);
});

fish("scripts can be sourced repeatedly and namespaces do not collide", () => {
  const first: Spec = { name: "native-a-b", args: { suggestions: ["first"] } };
  const second: Spec = { name: "native-a_b", args: { suggestions: ["second"] } };
  const third: Spec = { name: "native_2d_a_2d_b", args: { suggestions: ["third"] } };
  const script = fishScript(first) + fishScript(second) + fishScript(third) + fishScript(first);
  expect(
    drive(script, [
      "native-a-b ",
      "native-a_b ",
      "command native-a-b ",
      "echo hi | native-a_b ",
      "native_2d_a_2d_b ",
    ]),
  ).toEqual([["first"], ["second"], ["first"], ["second"], ["third"]]);
});

fish("native files cannot expose hidden command names or replace command descriptions", () => {
  const cwd = join(dir, "shadowed-paths");
  mkdirSync(cwd);
  for (const name of ["visible", "hidden", "file"]) {
    writeFileSync(join(cwd, name), "");
  }
  const spec: Spec = {
    name: "native-file-shadow",
    args: { template: "filepaths", isVariadic: true },
    subcommands: [
      { name: "visible", description: "Command description" },
      { name: "hidden", hidden: true },
    ],
  };
  const output = drive(
    fishScript(spec),
    ["native-file-shadow ", "native-file-shadow -- ", "native-file-shadow file "],
    cwd,
  );
  expect(output[0]).toEqual(["file", "visible\tCommand description"]);
  expect(output[1]).toEqual(["file", "hidden", "visible"]);
  expect(output[2]).toEqual(["file", "hidden", "visible"]);
});
