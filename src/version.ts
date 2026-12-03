/**
 * The built-in `--version` option.
 *
 * @module
 */
import type { ActionInit, Option } from "./types.js";
import { shownVersion } from "./help.js";
import { print } from "./util.js";

/**
 * Print the version of the command that lists the option. A command's own
 * option can come before one of its subcommands, as in `demo -v deploy`, so
 * that's the nearest command on the path whose options include this action,
 * not always the last. The spec checks make sure that command has a version.
 */
function printVersion({ path }: ActionInit): number {
  for (let i = path.length - 1; i >= 0; i--) {
    const options = path[i].options;
    if (options === undefined) {
      continue;
    }
    for (let j = 0; j < options.length; j++) {
      if (options[j].action === printVersion) {
        print(shownVersion(path[i].version ?? ""));
        return 0;
      }
    }
  }
  return 0;
}

/**
 * `-v` and `--version`: print the version of the command it's listed on.
 * Add it to the root's `options`, beside a `version` on the root.
 *
 * It isn't persistent, so subcommands are free to use `-v` for something
 * else. To list it under other names, copy it with new ones:
 * `{ ...CLI.version, name: "--version" }`. The spec checks recognize it by its
 * action, so a copy still counts as this option.
 */
export const version: Option & { readonly name: readonly ["-v", "--version"] } = {
  name: ["-v", "--version"],
  description: "Print the version",
  action: printVersion,
};
