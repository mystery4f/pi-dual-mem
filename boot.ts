/**
 * Extension entry that loads a bundled copy of `src/index.ts`.
 *
 * This entry stays `.ts` on purpose: jiti transforms `.ts` and intercepts its
 * dynamic `import()` with the loader's aliases, so the bundle's external peer
 * imports resolve without a local `node_modules`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { prepareBundle } from "@mystery4f/pi-boot";

const root = dirname(fileURLToPath(import.meta.url));

export default async function piDualMemExtension(pi: ExtensionAPI): Promise<void> {
  const { bundleUrl } = await prepareBundle({ root, keep: 1 });
  const mod = (await import(bundleUrl)) as {
    default: (pi: ExtensionAPI) => void;
  };
  return mod.default(pi);
}
