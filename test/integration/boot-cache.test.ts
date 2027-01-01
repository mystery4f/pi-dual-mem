import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const piDist = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
const loaderUrl = pathToFileURL(join(piDist, "core", "extensions", "loader.js")).href;
const bootSource = join(projectRoot, "boot.ts");

interface LoadedTool {
  readonly definition: { readonly description: string };
}

interface LoadedExtension {
  readonly tools: Map<string, LoadedTool>;
}

interface LoadResult {
  readonly errors: readonly { path: string; error: unknown }[];
  readonly extensions: readonly LoadedExtension[];
}

function sourceWithMarker(marker: string): string {
  return `export default function extension(pi: {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: unknown;
    execute: () => Promise<unknown>;
  }): void;
}): void {
  pi.registerTool({
    name: "probe",
    label: "probe",
    description: ${JSON.stringify(marker)},
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
  });
}
`;
}

describe("boot.ts bundle cache busting", () => {
  const created: string[] = [];

  afterEach(() => {
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("loads a fresh bundle after source changes and reuses it on the next load", async () => {
    const tempRoot = join(projectRoot, ".tmp");
    mkdirSync(tempRoot, { recursive: true });
    const fixture = mkdtempSync(join(tempRoot, "boot-cache-"));
    created.push(fixture);
    const srcDir = join(fixture, "src");
    const distDir = join(fixture, "dist");
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(distDir, { recursive: true });
    const bootPath = join(fixture, "boot.ts");
    copyFileSync(bootSource, bootPath);
    const sourcePath = join(srcDir, "index.ts");
    writeFileSync(sourcePath, sourceWithMarker("MARKER_ONE"));

    const { loadExtensions, createExtensionRuntime } = (await import(loaderUrl)) as {
      loadExtensions: (
        paths: string[],
        cwd: string,
        events: unknown,
        runtime: unknown,
      ) => Promise<LoadResult>;
      createExtensionRuntime: () => unknown;
    };
    const load = () =>
      loadExtensions([bootPath], fixture, createEventBus(), createExtensionRuntime());

    const first = await load();
    expect(first.errors).toEqual([]);
    const firstDescription = first.extensions[0]?.tools.get("probe")?.definition.description;
    expect(firstDescription).toBe("MARKER_ONE");
    const firstBundles = readdirSync(distDir).filter((name) =>
      /^pi-bundle\.[a-f0-9]{32}\.js$/.test(name),
    );
    expect(firstBundles).toHaveLength(1);
    const firstBundle = firstBundles[0] ?? "";

    writeFileSync(sourcePath, sourceWithMarker("MARKER_TWO"));
    const future = new Date(Date.now() + 5000);
    utimesSync(sourcePath, future, future);

    const second = await load();
    expect(second.errors).toEqual([]);
    const secondDescription = second.extensions[0]?.tools.get("probe")?.definition.description;
    expect(secondDescription).toBe("MARKER_TWO");
    const secondBundles = readdirSync(distDir).filter((name) =>
      /^pi-bundle\.[a-f0-9]{32}\.js$/.test(name),
    );
    expect(secondBundles).toHaveLength(1);
    expect(secondBundles[0]).not.toBe(firstBundle);
    const bundleText = readFileSync(join(distDir, secondBundles[0] ?? ""), "utf8");
    expect(bundleText).toContain("MARKER_TWO");

    const third = await load();
    expect(third.errors).toEqual([]);
    const thirdDescription = third.extensions[0]?.tools.get("probe")?.definition.description;
    expect(thirdDescription).toBe("MARKER_TWO");
    const thirdBundles = readdirSync(distDir).filter((name) =>
      /^pi-bundle\.[a-f0-9]{32}\.js$/.test(name),
    );
    expect(thirdBundles).toHaveLength(1);
    expect(thirdBundles[0]).toBe(secondBundles[0]);
  });
});
