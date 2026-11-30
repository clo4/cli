import { expect, test } from "vitest";
import { choice, number } from "../src/schemas.js";
import { int, uint, seq, optional, many, sepBy, text } from "../src/combinators.js";
import { staticParser } from "../src/completion/parser.js";
import { parserCompletions } from "../src/completion/parser.js";
import type { Arg } from "../src/types.js";
import { random } from "./fuzz/generate.js";

const finite = [
  choice("a", "abc", choice("def", "d")),
  choice("auto", int),
  choice(seq("v", choice("a", "b")), number()),
  optional(uint),
  seq(optional("v"), choice("a", "ab"), "@", choice("uk", "us")),
  seq(optional("a"), "a"),
  seq(choice("a", "ab"), "b"),
  choice(seq("a", optional("b")), seq("a", "b", "c")),
  seq(optional("a"), optional("b"), optional("c")),
  choice("", "a", seq("b", optional("c"))),
  seq(choice("a", "b").as("mode"), "@", optional("c").as("suffix")).asObject(),
  choice("a", "b")
    .map((value) => value.toUpperCase())
    .as("upper"),
  choice("a", "b").map((value) => {
    if (value === "a") {
      throw Error("rejected by map");
    }
    return value;
  }),
];

test.each(finite)("finite parser tables preserve greedy and incremental completion for %s", (parse) => {
  const arg: Arg = { parse };
  const compiled = staticParser(arg);
  expect(compiled?.inputs).toBeDefined();
  const inputs = new Map(compiled!.inputs!.map((input) => [input.word, input.suggestions]));
  const r = random(7);
  const words = new Set([
    "",
    "a",
    "abc",
    "ab",
    "a@u",
    "va@us",
    "aabb",
    "aaaaa",
    "😀",
    "abc?",
    "b@c",
    "auto",
    "aut",
    "1",
    "007",
    "-12",
    "1abc",
  ]);
  for (let i = 0; i < 300; i++) {
    words.add(
      Array.from({ length: r.int(9) }, () => r.pick(["a", "b", "c", "v", "@", "u", "s", "k"])).join(""),
    );
  }
  for (const word of words) {
    expect(inputs.get(word) ?? [], word).toEqual(parserCompletions(arg, word));
  }
});

test("unbounded grammars and large finite products retain the runtime completion path", () => {
  for (const parse of [
    seq(uint, "x", uint),
    seq(int, choice("s", "ms")),
    many(choice("a", "b")),
    sepBy(choice("read", "write"), ","),
    seq(text("="), "=", text()),
  ]) {
    expect(staticParser({ parse })).toBeUndefined();
  }
  const choices = choice("start", ...Array.from({ length: 30 }, (_, i) => `value${i}`));
  expect(staticParser({ parse: seq(choices, "/", choices) })).toBeUndefined();
});

test("simple numeric and text parsers have a static empty completion", () => {
  for (const parse of [int, uint, number({ min: 1, max: 10, int: true }), text(), text(",")]) {
    expect(staticParser({ parse })).toEqual({ suggestions: [] });
    for (const word of ["", "1", "-12", "abc"]) {
      expect(parserCompletions({ parse }, word)).toEqual([]);
    }
  }
});

test("Standard Schema enums compile without executing validation", () => {
  let validations = 0;
  const arg: Arg = {
    parse: {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => {
          validations++;
          return { value };
        },
        jsonSchema: { input: () => ({ enum: ["Alpha", "Beta", 7, true] }) },
      },
    },
  };
  const compiled = staticParser(arg);
  expect(compiled?.suggestions).toEqual(parserCompletions(arg, "does not match"));
  expect(validations).toBe(0);
});
