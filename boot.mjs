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
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const srcDir = join(root, "src");
const bundlePath = join(root, "dist", "pi-bundle.js");

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(full));
    else if (entry.name.endsWith(".ts")) newest = Math.max(newest, statSync(full).mtimeMs);
  }
  return newest;
}

function bundleIsFresh() {
  try {
    return statSync(bundlePath).mtimeMs >= newestMtime(srcDir);
  } catch {
    return false;
  }
}

async function buildBundle() {
  const { build } = createRequire(import.meta.url)("esbuild");
  const outDir = dirname(bundlePath);
  await build({
    absWorkingDir: root,
    entryPoints: [join(srcDir, "index.ts")],
    outfile: bundlePath,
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
            const rel = relative(outDir, args.path).split(sep).join("/");
            const url = `new URL(${JSON.stringify(rel)}, import.meta.url).href`;
            return { contents: source.replaceAll("import.meta.url", url), loader: "ts" };
          });
        },
      },
    ],
  });
}

export default async function piDualMemExtension(pi) {
  if (!bundleIsFresh()) await buildBundle();
  // Node caches ESM modules by URL; without a changing query a /reload would
  // import the bundle cached before the rebuild.
  const stamp = statSync(bundlePath).mtimeMs;
  const mod = await import(`${pathToFileURL(bundlePath).href}?v=${stamp}`);
  return mod.default(pi);
}
