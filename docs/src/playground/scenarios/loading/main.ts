import * as CLI from "@clo4/cli";

export const spec = CLI.spec({
  name: "demo",
  description: "Keep track of remotes and settings",
  options: [CLI.help],
  subcommands: [
    {
      name: "remote",
      description: "Manage remotes",
      loadSpec: async () => (await import("./remote.ts")).default,
    },
    {
      name: "config",
      description: "Read and change settings",
      loadSpec: async () => (await import("./config.ts")).default,
    },
    CLI.helpCommand,
    CLI.completion,
  ],
});
