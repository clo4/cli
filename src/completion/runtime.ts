/** Runtime callback for shell scripts; never imported by ordinary execution. */
import type { ActionInit } from "../types.js";
import type { Shell } from "../completion.js";
import { complete, completeArgument } from "../complete.js";
import { print } from "../util.js";
import { formatCandidates } from "./format.js";

export async function completeAction({ path, args, options }: ActionInit): Promise<void> {
  // Windows PowerShell drops an empty argument, so its script says the word
  // is empty with --empty-word instead of passing "".
  const emptyWord = options.has("--empty-word");
  const word = emptyWord || args.length === 0 ? "" : args[args.length - 1];
  const before = emptyWord ? args : args.slice(0, -1);
  const completions = options.has("--values-only")
    ? await completeArgument(path[0], before, word, options.has("--gate-options"))
    : await complete(path[0], before, word, {
        optionsNeedDash: options.has("--gate-options"),
      });
  const lines = formatCandidates(
    completions,
    options.get("--shell") as Shell,
    word,
    options.has("--values-only") || options.has("--raw"),
  );
  if (lines.length > 0) {
    print(lines.join("\n"));
  }
}
