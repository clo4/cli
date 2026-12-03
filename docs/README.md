# Site

## Package documentation

`pnpm build` at the repository root generates `dist/docs/` from `content/docs/next`. The npm package ships those Markdown pages with the source built from the same checkout. Local links and explicit heading anchors are preserved. Edit the MDX pages rather than the generated files.

`pnpm check:package` packs the built library, installs it in an isolated project without registry access, and checks local documentation links, starter types, spec validation, help and completion. It also checks that the removed `print` export is unavailable.

The site's `/cli/llms.txt` and `/cli/llms-full.txt` describe only the latest released version. Version-specific endpoints live at `/cli/docs/next/llms.txt`, `/cli/docs/next/llms-full.txt`, and the equivalent paths for `v<major>`.

The docs build checks that each full LLM document contains every page from exactly one version and that each index links directly to generated Markdown routes. Indexes follow the navigation, including intentional omissions in older versions.

## Releasing

`pnpm version` releases the docs with the package. Run it from the repository root:

```sh
pnpm version minor
```

Before it changes the version, it runs `pnpm verify`. After, `pnpm --filter docs release`:

- replaces `content/docs/v<major>` with the pages in `next`,
- renames `content/changelog/unreleased.mdx` to the new version with today's date, and starts an empty one,
- writes `_redirects` for the majors there are.

Write the notes for the next release in `unreleased.mdx` as changes land. The changelog shows them while there are any.

Pushing the branch deploys the site, and pushing the tag publishes to npm.

The README in the repository links to the working docs. When the package is packed for npm, `scripts/readme-links.mjs` points those links at the released version, and puts them back afterwards.
