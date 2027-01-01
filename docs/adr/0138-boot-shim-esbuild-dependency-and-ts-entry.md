# ADR-0138 — Boot shim ships esbuild as a dependency, loads as boot.ts and stamps the bundle file name

## Background

ADR-0133 put the boot shim in `boot.mjs` and kept `esbuild` in devDependencies. Both choices hold only in a checkout that ran a full `npm install`; a clean install breaks twice, and the fix for the second break costs ADR-0135's cache busting.

- pi installs git and npm packages with `npm install --omit=dev --legacy-peer-deps`, so devDependencies never land. `dist/pi-bundle.js` is gitignored and no `prepack` script builds it, so the first load of the shim fails with `Cannot find module 'esbuild'`.
- Even with esbuild present, pi loads extension entries through jiti and configures aliases for the peer packages (`@earendil-works/pi-coding-agent`, `pi-tui`, `typebox`). jiti native-imports a `.mjs` entry, which skips those aliases, so the bundle's `packages: "external"` peer imports fail with `Cannot find package '@earendil-works/pi-coding-agent' imported from .../dist/pi-bundle.js`.
- Switching the entry to `.ts` broke ADR-0135's cache-busting query. jiti transforms the dynamic `import()` and normalizes the specifier to a file path, dropping the query string, so `dist/pi-bundle.js?v=<mtime>` resolves to the same module the process already cached and `/reload` keeps running the previous bundle. Probed with jiti 2.7.0 (`moduleCache: false`): a changed query string returned the old module, a changed file name returned the new one.

## Decision

- Move `esbuild` from devDependencies to dependencies, version `0.28.2` unchanged.
- Rename the entry to `boot.ts` and set `pi.extensions` to `["./boot.ts"]`. jiti transforms `.ts` and intercepts its dynamic `import()`, so the bundle's peer imports resolve through pi's aliases. The bundling logic, freshness check and `import.meta.url` rewrite from ADR-0133 stay unchanged.
- Replace ADR-0135's `?v=<mtime>` query with a stamped file name: a rebuild writes `dist/pi-bundle.<Date.now()>.js`, imports that path, and removes the older `pi-bundle*.js` files. The freshness check takes the newest matching file, so a process that never reloads still reuses the bundle on the next start.
- Type the shim (`ExtensionAPI` from `@earendil-works/pi-coding-agent`, `typeof import("esbuild")` for the build call) and add `boot.ts` to `tsconfig.dev.json`'s `include`, so `npm run check` type-checks it; biome's `*.ts` include now lints it too.
- The package declares no `files` array, so `boot.ts` is packed by default.

## Rejected options

- **Keep `.mjs` and bundle the peer packages too**: pi hands its own API instance to the extension; a second bundled copy of `@earendil-works/pi-coding-agent` and `typebox` would break type identity and duplicate the host package in every install.
- **Keep the `.mjs` entry and its query cache-busting**: the query only works when Node itself imports the bundle; the `.ts` entry jiti needs for peer aliases drops it.
- **Keep `.mjs` and prebuild the bundle into the tarball**: needs a `prepack` build, still misses git installs that build from source, and gives up the edit-source-then-start workflow ADR-0133 kept.
- **Leave esbuild in devDependencies**: pi's install command never installs devDependencies, so a clean machine has no esbuild at first load.

## Consequences

- Every install carries esbuild, about 10 MB more than before.
- `boot.ts` sits inside biome's includes and tsc's dev project, so `npm run lint` and `npm run check` gate it.
- A clean install (npm tarball or git clone installed with `--omit=dev --legacy-peer-deps`) builds the bundle on first load and resolves the bundle's peer imports through pi's jiti aliases.
- Everything else from ADR-0133 still holds: editing `src/` applies on the next start, and `/reload` imports the rebuilt bundle through its new file name.
- `dist/` keeps one bundle file; each rebuild deletes the previous stamped file. A process that imported the old file keeps it in memory, which is the same cache cost ADR-0135 accepted.
