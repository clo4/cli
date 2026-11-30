import { defineConfig } from "tsdown";
import type { UserConfig } from "tsdown";

// The package publicly exports four entries (see package.json "exports"):
// "." (index), "./completion", "./testing" and "./analyze". Their JavaScript
// is built as separate single-entry bundles on purpose:
//
//   * Listing the internal modules (parse, help, completion and the rest) as
//     entries — or even just bundling index + testing together — makes rolldown
//     emit shared chunks that index.js imports at runtime. That transitive
//     module-loading dominated cold-start cost.
//   * One entry per build means each output is fully self-contained (no shared
//     chunk to load), which roughly halves index's import→finish time.
//
// Shell implementations and the callback body load only when invoked. Keep
// their imports external in index and build each as a self-contained module,
// so an ordinary run loads index.js without shared chunks.
//
// The package has no runtime dependencies, and the source has no static
// imports of node builtins (the `process` and `node:fs` uses are guarded), so each
// bundle is the library's own code only. The package is only ever consumed
// from Node, so it targets "node".
const shared = {
  format: ["esm"],
  dts: false,
  sourcemap: true,
  platform: "node",
  target: "es2022",
  // platform "node" defaults fixedExtension to true (.mjs); keep .js so the
  // package.json "exports" paths, like ./dist/index.js, resolve.
  fixedExtension: false,
} satisfies UserConfig;

// The index bundle is minified because V8 scans every byte of it on each
// import, and a CLI imports it on every run. Minifying it cut a run by 0.1 to
// 0.4 ms. Stack traces show minified names unless Node runs with
// --enable-source-maps. The other bundles aren't minified, so spec check
// failures stay readable, and nothing imports them on every run.
export default defineConfig([
  {
    ...shared,
    entry: ["src/index.ts"],
    clean: true,
    minify: true,
    deps: {
      neverBundle: [
        "./completion/bash.js",
        "./completion/fish.js",
        "./completion/zsh.js",
        "./completion/powershell.js",
        "./completion/nushell.js",
        "./completion/runtime.js",
      ],
    },
  },
  { ...shared, entry: { "completion/index": "src/completion/index.ts" }, clean: false },
  { ...shared, entry: { "completion/bash": "src/completion/bash.ts" }, clean: false },
  { ...shared, entry: { "completion/fish": "src/completion/fish.ts" }, clean: false },
  { ...shared, entry: { "completion/zsh": "src/completion/zsh.ts" }, clean: false },
  { ...shared, entry: { "completion/powershell": "src/completion/powershell.ts" }, clean: false },
  { ...shared, entry: { "completion/nushell": "src/completion/nushell.ts" }, clean: false },
  { ...shared, entry: { "completion/runtime": "src/completion/runtime.ts" }, clean: false },
  { ...shared, entry: ["src/testing.ts"], clean: false },
  { ...shared, entry: ["src/analyze.ts"], clean: false },
  {
    ...shared,
    // Bundle declarations together so every public entrypoint refers to the
    // same spec and suggestion types. Their shared chunks contain no JS.
    entry: {
      index: "src/index.ts",
      "completion/index": "src/completion/index.ts",
      testing: "src/testing.ts",
      analyze: "src/analyze.ts",
    },
    dts: { emitDtsOnly: true },
    clean: false,
  },
]);
