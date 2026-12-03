// Ship the working docs alongside the code built from the same checkout.
// The release workflow snapshots these pages for the website separately.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "docs/content/docs/next");
const output = join(root, "dist/docs");
const { name, version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const meta = JSON.parse(await readFile(join(source, "meta.json"), "utf8"));
const pages = new Map();

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const file of (await readdir(source, { recursive: true }))
  .filter((file) => file.endsWith(".mdx"))
  .sort()) {
  const text = await readFile(join(source, file), "utf8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  const title = frontmatter?.[1].match(/^title: (.+)$/m)?.[1];
  if (!title) {
    throw new Error(`Missing documentation title: ${file}`);
  }
  const description = frontmatter[1].match(/^description: (.+)$/m)?.[1];
  let fence;
  const body = text
    .slice(frontmatter[0].length)
    .split("\n")
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) {
          fence = marker;
        } else if (marker[0] === fence[0] && marker.length >= fence.length) {
          fence = undefined;
        }
        return line;
      }
      if (fence) {
        return line;
      }
      return line
        .replace(/^(#{1,6} .+?) \[#([^\]]+)\]$/, '<a id="$2"></a>\n\n$1')
        .replace(/(\]\([^\s)]*)\.mdx(?=[#)])/g, "$1.md");
    })
    .join("\n");
  const target = file.replace(/\.mdx$/, ".md");
  await mkdir(dirname(join(output, target)), { recursive: true });
  await writeFile(
    join(output, target),
    `# ${title}\n\n${description ? `${description}\n\n` : ""}${body.trim()}\n`,
  );
  pages.set(file.replaceAll("\\", "/").replace(/\.mdx$/, ""), {
    title,
    target: target.replaceAll("\\", "/"),
  });
}

const index = [
  `# ${name} ${version} documentation`,
  "",
  "These pages are generated from the same checkout as the installed library. They describe this package version.",
  "",
  "Start with [Set up a CLI project](./guides/setting-up-a-project.md) and the [introduction](./index.md). The [TypeScript source](../../src/index.ts) is included in the package.",
];
for (const entry of meta.pages) {
  if (entry.startsWith("---")) {
    index.push("", `## ${entry.slice(3, -3)}`, "");
  } else {
    const page = pages.get(entry);
    if (!page) {
      throw new Error(`Missing documentation page: ${entry}`);
    }
    index.push(`- [${page.title}](./${page.target})`);
  }
}
await writeFile(join(output, "README.md"), `${index.join("\n")}\n`);
console.log(`Bundled ${pages.size} documentation pages for ${name}@${version}`);
