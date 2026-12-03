/**
 * What TypeScript says about the words in the scenarios' source, which the
 * page works out as it's built.
 */

import { resolve } from "node:path";
import ts from "typescript";
import { createTwoslasher } from "twoslash";

/** A word, where it is in its file, and what TypeScript says about it. */
export interface TypeAt {
  /** Its line, from 0. */
  line: number;
  /** Its first character in the line, from 0. */
  character: number;
  length: number;
  /** Like `const times: number`. */
  text: string;
  /** The first paragraph of its documentation, if it has any. */
  docs?: string;
}

/** Longer than this, the inside of a bracket is left out. */
const MAX_INSIDE = 60;

// The site is built from its own folder.
const docs = process.cwd();
const twoslasher = createTwoslasher({
  tsModule: ts,
  vfsRoot: docs,
  compilerOptions: {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    strict: true,
    noEmit: true,
    paths: { "@clo4/cli": [resolve(docs, "../src/index.ts")] },
  },
});

const OPEN = "({[<";
const CLOSE = ")}]>";

/** Where the bracket that opens at `from` in `text` closes, or -1. Strings and arrows don't count. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i = text.indexOf('"', i + 1);
      if (i < 0) {
        return -1;
      }
    } else if (OPEN.includes(c)) {
      depth++;
    } else if (CLOSE.includes(c) && !(c === ">" && text[i - 1] === "=")) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** `text` with the inside of each bracket longer than `MAX_INSIDE` left out. */
function collapse(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const end = OPEN.includes(c) ? closing(text, i) : -1;
    if (c === '"') {
      const close = text.indexOf('"', i + 1);
      out += text.slice(i, close + 1);
      i = close;
    } else if (end > 0) {
      const inside = text.slice(i + 1, end);
      out += c + (inside.length > MAX_INSIDE ? "…" : collapse(inside)) + text[end];
      i = end;
    } else {
      out += c;
    }
  }
  return out;
}

/** What TypeScript says about `word`, shortened to what's worth reading. */
function shorten(text: string, word: string): string {
  return collapse(
    text
      // An alias says where it's exported, which is where it's imported from.
      .replace(/\nexport .*$/s, "")
      // A method's receiver is the thing before the dot, which the code shows.
      .replace(new RegExp(`^\\(method\\) .*?\\.(?=${word}[<(])`, "s"), "(method) ")
      // A parser's label is rarely set.
      .replaceAll(", string | undefined>", ">"),
  ).replace(/<…>(?=\()/g, "");
}

/** The first paragraph of `text`, with links as code. */
function firstParagraph(text: string): string {
  return text
    .split(/\n\s*\n/)[0]
    .replace(/\{@link\s+([^}\s]+)\s*\}/g, "`$1`")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What TypeScript says about each word in `source` it knows about. `siblings`
 * are the files beside it that it can import, by their names.
 */
export function sourceTypes(source: string, siblings: Record<string, string> = {}): TypeAt[] {
  const { nodes } = twoslasher(source, "ts", { extraFiles: siblings });
  const lines = source.split("\n");
  const types: TypeAt[] = [];
  for (const node of nodes) {
    if (node.type !== "hover") {
      continue;
    }
    const word = lines[node.line].slice(node.character, node.character + node.length);
    types.push({
      line: node.line,
      character: node.character,
      length: node.length,
      text: shorten(node.text, word),
      docs: node.docs ? firstParagraph(node.docs) : undefined,
    });
  }
  return types;
}
