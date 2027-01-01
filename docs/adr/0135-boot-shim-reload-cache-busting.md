# ADR-0135 — Boot shim cache-busts the bundle import URL

## Background

ADR-0133 made `boot.mjs` rebuild `dist/pi-bundle.js` whenever `src/**/*.ts` is newer than the bundle, then import the bundle. That freshness check runs inside the exported factory, so a `/reload` in the same process does re-run it and does rebuild the file. The import, however, used the bare `pathToFileURL(bundlePath).href`, and Node caches ESM modules by URL for the life of the process: the reload imported the module cached before the rebuild and kept running old code until a fresh `pi` process started.

## Decision

- Append the bundle's mtime as a `?v=<mtimeMs>` query string to the bundle import URL, so a rebuilt bundle gets a new URL and Node imports the new module.
- A rebuild changes the mtime and therefore the URL, so `/reload` imports the new module. An unchanged bundle keeps the same URL and returns the cached module without re-running it.
- This amends ADR-0133's "dynamically imports the bundle" bullet; its freshness check, plugin and build flags stay unchanged.

## Rejected options

- **Rely on a restart after every source edit**: defeats the source-first workflow ADR-0133 set out to keep.
- **Delete the bundle file before re-importing**: the URL stays the same per Node's module cache; deleting a file does not evict a loaded module record.
- **Cache-bust with a random or counter value**: re-imports the bundle on every load even when nothing was rebuilt, paying the ~0.6s module load each time.

## Consequences

- `/reload` picks up `src/**/*.ts` edits in a running session, matching the pre-shim jiti behaviour.
- Every rebuilt URL stays in Node's module cache for the process lifetime (one bundle graph per reload that followed a rebuild), acceptable for a reload-per-edit workflow.
- The query is dropped by relative URL resolution, so the `import.meta.url` rewrites from ADR-0133 still resolve to `src/` files.
