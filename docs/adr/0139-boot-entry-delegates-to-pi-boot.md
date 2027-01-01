# ADR-0139 — Boot entry delegates bundling to @mystery4f/pi-boot

## Background

ADR-0133, ADR-0135 and ADR-0138 evolved a local `boot.ts` shim that compared source mtimes, invoked esbuild, rewrote `import.meta.url`, and kept one stamped bundle. That logic is now shared by multiple Pi plugins as `@mystery4f/pi-boot` (0.1.0), so keeping a second copy here means two freshness, cleanup and cache-busting implementations can drift.

## Decision

- Replace the body of `boot.ts` with a thin entry that imports `prepareBundle` from `@mystery4f/pi-boot`, calls `prepareBundle({ root, keep: 1 })`, dynamically imports the returned `bundleUrl`, and calls the default export with `pi`.
- Derive `root` with `dirname(fileURLToPath(import.meta.url))` so resolution under jiti matches the previous shim.
- Declare `@mystery4f/pi-boot` at exact version `0.1.0` in `dependencies`; remove the direct `esbuild` dependency because the shared package owns it.
- Keep `boot.ts` as a `.ts` entry so jiti still applies pi's peer aliases to the bundle's external imports.
- Bundle names become content-addressed (`dist/pi-bundle.<32 hex chars>.js`); unchanged source reuses the bundle, changed source rebuilds it. `keep: 1` preserves the one-bundle behavior.
- This ADR supersedes the local shim implementation in ADR-0133, ADR-0135 and ADR-0138; their history remains as background.

## Rejected options

- **Keep the local shim**: duplicates freshness, esbuild and cleanup logic that `@mystery4f/pi-boot` now owns.
- **Install `@mystery4f/pi-boot` as a `file:` link**: works only in this checkout and breaks a clean install from npm or git.
- **Switch to a `.mjs` entry**: jiti native-imports it and skips peer aliases, so bundled external peer imports fail in a clean install.
- **Keep `esbuild` as a direct dependency**: installs a second copy of the same binary and leaves ownership split between this package and `pi-boot`.

## Consequences

- `boot.ts` is a small dynamic-import entry; freshness, bundling, atomic writes and cleanup live in `@mystery4f/pi-boot`.
- A clean production install includes `@mystery4f/pi-boot` and its esbuild runtime dependency; the plugin no longer depends on root `esbuild`.
- `test/integration/boot-cache.test.ts` verifies rebuild after a source change and reuse on an unchanged second load.
- Panel, commands and all other user-visible behavior stay unchanged.

## Addendum 2027-01-02

- The shared package is maintained in `mystery4f/m4f-pi-libs` under `packages/pi-boot`; see the repository handoff at `m4f-pi-libs/docs/handoff-2027-01-02.md`.
- `@mystery4f/pi-boot@0.1.1` has been published through GitHub Actions with npm OIDC provenance; this plugin remains pinned to `0.1.0`, and upgrading is a separate change.
