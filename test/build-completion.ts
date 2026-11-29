/** Build the published entry and all lazy completion implementations for shell tests. */
import { build } from "tsdown";
import config from "../tsdown.config.js";

export const completionModules = [
  "index",
  "bash",
  "fish",
  "zsh",
  "powershell",
  "nushell",
  "runtime",
] as const;

export async function buildCompletion(outDir: string): Promise<void> {
  for (const entry of Array.isArray(config) ? config : [config]) {
    if (typeof entry.dts === "object" && entry.dts.emitDtsOnly) {
      continue;
    }
    const sources =
      typeof entry.entry === "object" && !Array.isArray(entry.entry)
        ? Object.values(entry.entry)
        : [entry.entry].flat();
    if (sources.some((name) => name === "src/index.ts" || String(name).startsWith("src/completion/"))) {
      await build({ ...entry, config: false, outDir, dts: false, sourcemap: false, logLevel: "silent" });
    }
  }
}
