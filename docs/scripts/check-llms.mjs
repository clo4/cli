// Check the generated routes, including aliases used by release redirects.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const content = join(root, "content/docs");
const output = join(root, "dist/cli");
const versions = readdirSync(content).filter((name) => /^(?:next|v\d+)$/.test(name));
const latest = versions
  .filter((name) => name !== "next")
  .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0];
const read = (path) => readFileSync(join(output, path), "utf8");
const versionOf = (path) => {
  const first = path.slice("/cli/docs".length).split("/")[1];
  return versions.includes(first) ? first : latest;
};

for (const version of versions) {
  const count = readdirSync(join(content, version), { recursive: true }).filter((file) =>
    file.endsWith(".mdx"),
  ).length;
  const index = read(`docs/${version}/llms.txt`);
  const full = read(`docs/${version}/llms-full.txt`);
  const headings = [...full.matchAll(/^# [^\n]+ \((\/cli\/docs[^)\n]*)\)$/gm)];
  assert.equal(headings.length, count, `${version}: full document must include every page exactly once`);
  assert.equal(
    new Set(headings.map(([, path]) => path)).size,
    count,
    `${version}: full document repeats a page`,
  );
  for (const [, path] of headings) {
    assert.equal(versionOf(path), version, `${version}: full document includes a page from another version`);
  }
  const links = [...index.matchAll(/\]\((https:\/\/clo4\.net\/cli\/docs[^)]+)\)/g)];
  // Older versions have pages deliberately omitted from their navigation.
  assert.ok(links.length > 0, `${version}: index must link to Markdown pages`);
  assert.equal(new Set(links.map(([, href]) => href)).size, links.length, `${version}: index repeats a link`);
  for (const [, href] of links) {
    const { pathname } = new URL(href);
    assert.ok(pathname.endsWith(".md"), `${version}: index should link directly to Markdown`);
    const page = pathname.slice(0, -3);
    assert.equal(versionOf(page), version, `${version}: index includes a page from another version`);
    assert.ok(existsSync(join(output, pathname.slice("/cli/".length))), `Missing Markdown route: ${href}`);
  }
}

for (const name of ["llms.txt", "llms-full.txt"]) {
  assert.equal(read(name), read(`docs/${latest}/${name}`), `${name} must describe the latest release`);
  assert.equal(read(`docs/${name}`), read(name), `/docs/${name} must preserve the latest-version redirect`);
}
console.log(`LLM documentation passed: ${versions.join(", ")}, Markdown links and latest-release aliases`);
