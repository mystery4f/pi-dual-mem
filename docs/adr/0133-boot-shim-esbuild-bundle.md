# ADR-0133 — Boot shim bundles the extension with esbuild instead of loading src through jiti

## Background

pi loads each extension entry through jiti and transforms every TypeScript file separately (jiti 2.7.0 has no disk cache), and the extension loader awaits entries one at a time. This package has 105 `.ts` files under `src/`, so loading `./src/index.ts` cost ~7.2s on every start and dominated pi's startup time (pi `--no-extensions` starts in ~0.5s; full start measured 14–22s).

The obvious alternative — point `package.json` `pi.extensions` at `./dist/index.js` and build with tsc — brought startup to ~9s but broke the source-first workflow: editing `src/` no longer took effect until a manual build. That trade was rejected. Node 24 native type stripping is not an option either: the source uses NodeNext `./x.js` specifiers that resolve to `.ts` files, and importing `src/index.ts` directly fails with `Cannot find module ...x.js`.

## Decision

- Add `boot.mjs` at the package root and set `pi.extensions` to `["./boot.mjs"]`. Keep `esbuild` as a devDependency.
- On every load `boot.mjs` walks `src/**/*.ts`, takes the newest mtime, and compares it with `dist/pi-bundle.js`: when the bundle is missing or older, it rebuilds with esbuild (`bundle: true`, `format: "esm"`, `platform: "node"`, `target: "node22"`, `packages: "external"`, `logLevel: "warning"`), otherwise it skips the build (~30ms when it runs). It then dynamically imports the bundle and calls its default export with `pi`.
- An esbuild `onLoad` plugin rewrites `import.meta.url` in every `src/**/*.ts` file to `new URL(<posix path from dist to that source file>, import.meta.url).href`, so relative asset paths inside source resolve to the on-disk source file exactly as when loading source directly.
- `dist/pi-bundle.js` stays in gitignored `dist/`; the tsc output `dist/index.js` (`npm run build`) is untouched, and deleting `dist/` makes the next start rebuild.
- The default export name stays `piDualMemExtension`; `boot.mjs` exports an async default function with that same contract.

## Rejected options

- **Point `pi.extensions` at `./dist/index.js`**: requires a manual tsc build after every source edit; breaks edit-source-then-start.
- **Rely on Node native TypeScript type stripping**: fails on the NodeNext `./x.js` specifiers pointing at `.ts` files.
- **Bundle as CJS and `require()` it**: some dependencies expose only ESM entry points; `require` dies with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- **Always rebuild in the shim without an mtime check**: pays esbuild startup on every launch for nothing.
- **Watch every file in the package**: only `src/**/*.ts` is bundled; edits to json, skills or `package.json` do not need a rebuild and are left out of the freshness check.

## Consequences

- This extension's load drops from ~7.2s to ~1.0s (a single-file ESM bundle still costs ~0.6s to import in Node), and pi's full startup measured 9.2s across three runs.
- Editing `src/` still applies on the next start with no manual build; touching a source file makes the next start rebuild the bundle (verified by mtime).
- A source file's `import.meta.url` is replaced at bundle time; any new use must keep the same expression so the plugin rewrites it.
- `boot.mjs` sits outside biome's includes (`src/**`, `test/**`, `*.ts`, `*.json`, `scripts/**/*.mjs`); syntax is checked by running the extension rather than lint.
