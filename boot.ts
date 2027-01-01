/**
 * Extension entry that loads a bundled copy of `src/index.ts`.
 *
 * pi loads extensions through jiti, so a TypeScript source tree costs one
 * transform per file on every start (this package: 105 files, ~7s). Loading the
 * compiled bundle instead keeps the source-first workflow: on each start the
 * newest file under `src/` is compared against the last bundle, and esbuild
 * rebuilds only when the source changed (~30ms). `import.meta.url` in every
 * source file is rewritten to point at the file on disk, so paths into `src/`
 * resolve exactly as they do when loading the source directly.
 *
 * This entry stays `.ts` on purpose: jiti transforms `.ts` and intercepts its
 * dynamic `import()` with the loader's aliases, so the bundle's external peer
 * imports (`@earendil-works/pi-coding-agent`, `pi-tui`, `typebox`) resolve
 * without a local `node_modules`. A `.mjs` entry is native-imported by jiti
 * and skips those aliases, failing in a clean install.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const root = dirname(fileURLToPath(import.meta.url));
const srcDir = join(root, "src");
const distDir = join(root, "dist");
const bundleName = /^pi-bundle(?:\.\d+)?\.js$/;

function bundleFiles(): string[] {
  try {
    return readdirSync(distDir)
      .filter((name) => bundleName.test(name))
      .map((name) => join(distDir, name));
  } catch {
    return [];
  }
}

function newestBundle(): string | undefined {
  let newest: string | undefined;
  let newestAt = -1;
  for (const file of bundleFiles()) {
    const mtimeMs = statSync(file).mtimeMs;
    if (mtimeMs > newestAt) {
      newest = file;
      newestAt = mtimeMs;
    }
  }
  return newest;
}

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(full));
    else if (entry.name.endsWith(".ts")) newest = Math.max(newest, statSync(full).mtimeMs);
  }
  return newest;
}

async function buildBundle(): Promise<string> {
  const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
  let stamp = Date.now();
  while (existsSync(join(distDir, `pi-bundle.${stamp}.js`))) stamp++;
  const outfile = join(distDir, `pi-bundle.${stamp}.js`);
  await build({
    absWorkingDir: root,
    entryPoints: [join(srcDir, "index.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    logLevel: "warning",
    plugins: [
      {
        name: "keep-source-url",
        setup(build) {
          build.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, (args) => {
            const source = readFileSync(args.path, "utf8");
            if (!source.includes("import.meta.url")) {
              return { contents: source, loader: "ts" };
            }
            const rel = relative(distDir, args.path).split(sep).join("/");
            const url = `new URL(${JSON.stringify(rel)}, import.meta.url).href`;
            return { contents: source.replaceAll("import.meta.url", url), loader: "ts" };
          });
        },
      },
    ],
  });
  for (const file of bundleFiles()) if (file !== outfile) rmSync(file, { force: true });
  return outfile;
}

async function ensureBundle(): Promise<string> {
  const current = newestBundle();
  if (current !== undefined && statSync(current).mtimeMs >= newestMtime(srcDir)) return current;
  return buildBundle();
}

export default async function piDualMemExtension(pi: ExtensionAPI): Promise<void> {
  // Node caches ESM modules by URL for the life of the process, and jiti drops a
  // query string from a dynamic import, so a rebuild writes a new file name
  // instead of adding `?v=`: that is what lets `/reload` pick up new source.
  const bundle = await ensureBundle();
  const mod = (await import(pathToFileURL(bundle).href)) as {
    default: (pi: ExtensionAPI) => void;
  };
  return mod.default(pi);
}
