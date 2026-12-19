/**
 * Custom shared-domain detection: config rules (`os` / `hostname`) and
 * user-written `.domain.ts` files loaded with Node's type stripping. The
 * generated tsconfig is part of the contract, so it is checked here too.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, platform, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, resolveConfig } from "../../src/config.js";
import {
  type DetectorEnvironment,
  detectConfiguredDomains,
  detectFileDomains,
} from "../../src/domain-detectors.js";

const roots: string[] = [];
const environment: DetectorEnvironment = { platform: "win32", hostname: "MY-LAPTOP" };

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-dual-mem-detectors-"));
  roots.push(root);
  return root;
}

function detectorDir(agentDir: string): string {
  return join(agentDir, "dual-mem", "domain-detectors");
}

function writeDetector(agentDir: string, file: string, source: string): string {
  const directory = detectorDir(agentDir);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, file);
  writeFileSync(path, source, "utf8");
  return path;
}

function userAgentDir(root: string): string {
  return join(root, "agent");
}

describe("domainDetectors config", () => {
  it("reads valid rules and deduplicates values", () => {
    const config = resolveConfig({
      domains: {
        detectors: {
          work: {
            description: " Work laptop ",
            os: ["windows", "windows"],
            hostname: ["MY-LAPTOP", "my-laptop"],
          },
        },
      },
    });
    expect(config.domainDetectors).toEqual({
      work: { description: "Work laptop", os: ["windows"], hostname: ["MY-LAPTOP"] },
    });
    expect(config.warnings).toEqual([]);
  });

  it("rejects invalid names, descriptions, values and empty rules", () => {
    const config = resolveConfig({
      domains: {
        detectors: {
          self: { description: "reserved", os: ["windows"] },
          Upper: { description: "bad name", os: ["windows"] },
          "no-description": { os: ["windows"] },
          "bad-os": { description: "Bad OS", os: ["solaris"] },
          "empty-os": { description: "Empty OS", os: [] },
          "bad-hostname": { description: "Bad hostname", hostname: ["  "] },
          "no-condition": { description: "No condition" },
          "not-an-object": "nope",
        },
      },
    });
    expect(config.domainDetectors).toEqual({});
    expect(config.warnings).toHaveLength(8);
  });

  it("matches os and hostname with AND and OR semantics", () => {
    const rules = resolveConfig({
      domains: {
        detectors: {
          windows: { description: "Windows", os: ["windows"] },
          mac: { description: "Mac", os: ["macos"] },
          "work-laptop": { description: "Work laptop", hostname: ["my-laptop"] },
          "windows-laptop": {
            description: "Windows laptop",
            os: ["windows", "linux"],
            hostname: ["MY-LAPTOP"],
          },
          "mac-laptop": {
            description: "Mac laptop",
            os: ["macos"],
            hostname: ["MY-LAPTOP"],
          },
        },
      },
    }).domainDetectors;
    expect(detectConfiguredDomains(rules, environment)).toEqual([
      { name: "windows", reason: "os windows", description: "Windows" },
      { name: "work-laptop", reason: "hostname my-laptop", description: "Work laptop" },
      {
        name: "windows-laptop",
        reason: "os windows|linux, hostname MY-LAPTOP",
        description: "Windows laptop",
      },
    ]);
  });

  it("loads a matching config rule and seeds its description", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    mkdirSync(agentDir, { recursive: true });
    const friendlyOs =
      platform() === "darwin" ? "macos" : platform() === "win32" ? "windows" : "linux";
    writeFileSync(
      join(agentDir, "pi-dual-mem.json"),
      JSON.stringify({
        domains: {
          detectors: {
            work: {
              description: "Work laptop",
              os: [friendlyOs],
              hostname: [hostname()],
            },
          },
        },
      }),
      "utf8",
    );
    const config = loadConfig({ agentDir, cwd: join(root, "project") });
    expect(config.activeDomains).toContain("work");
    expect(config.domainDefinitions.work).toEqual({ name: "work", description: "Work laptop" });
    expect(config.detectedDomains).toContainEqual({
      name: "work",
      reason: `os ${friendlyOs}, hostname ${hostname()}`,
      description: "Work laptop",
    });
  });

  it("lets a user domain definition override the detector description", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    mkdirSync(agentDir, { recursive: true });
    const friendlyOs =
      platform() === "darwin" ? "macos" : platform() === "win32" ? "windows" : "linux";
    writeFileSync(
      join(agentDir, "pi-dual-mem.json"),
      JSON.stringify({
        domains: {
          definitions: { work: "User description" },
          detectors: { work: { description: "Detector description", os: [friendlyOs] } },
        },
      }),
      "utf8",
    );
    const config = loadConfig({ agentDir, cwd: join(root, "project") });
    expect(config.domainDefinitions.work?.description).toBe("User description");
  });

  it("ignores domainDetectors in a project config", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    const projectDir = join(root, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".pi", "pi-dual-mem.json"),
      JSON.stringify({
        domains: { detectors: { work: { description: "Work", os: ["windows"] } } },
      }),
      "utf8",
    );
    const config = loadConfig({ agentDir, cwd: projectDir });
    expect(config.domainDetectors).toEqual({});
    expect(config.warnings.some((warning) => warning.includes('"domains.detectors"'))).toBe(true);
  });
});

describe("domain detector files", () => {
  it("creates the detector directory and a tsconfig with the type path", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    const warnings: string[] = [];
    expect(detectFileDomains(agentDir, warnings)).toEqual([]);
    expect(warnings).toEqual([]);
    const directory = detectorDir(agentDir);
    expect(existsSync(directory)).toBe(true);
    const tsconfig = JSON.parse(readFileSync(join(directory, "tsconfig.json"), "utf8")) as {
      compilerOptions: { paths: Record<string, string[]>; types: string[] };
      include: string[];
    };
    expect(tsconfig.include).toEqual(["**/*.domain.ts"]);
    const typePath = tsconfig.compilerOptions.paths["pi-dual-mem/domain-detector"]?.[0];
    expect(typePath === undefined).toBe(false);
    expect(isAbsolute(typePath as string) || (typePath as string).startsWith(".")).toBe(true);
    expect(typePath).toMatch(/src\/domain-detector\.ts$/);
    expect(tsconfig.compilerOptions.types).toEqual(["node"]);
  });

  it("loads a detector with the public type import and activates it", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    writeDetector(
      agentDir,
      "work.domain.ts",
      [
        'import type { DomainDetector } from "pi-dual-mem/domain-detector";',
        "export default {",
        '  name: "work-laptop",',
        '  description: "Work laptop",',
        "  detect: () => true,",
        "} satisfies DomainDetector;",
        "",
      ].join("\n"),
    );
    const warnings: string[] = [];
    expect(detectFileDomains(agentDir, warnings)).toEqual([
      { name: "work-laptop", reason: "detector work.domain.ts", description: "Work laptop" },
    ]);
    expect(warnings).toEqual([]);
  });

  it("ignores a detector that returns false and one that throws", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    writeDetector(
      agentDir,
      "off.domain.ts",
      'export default { name: "off", description: "Off", detect: () => false };\n',
    );
    writeDetector(
      agentDir,
      "broken.domain.ts",
      'export default { name: "broken", description: "Broken", detect: () => { throw new Error("boom"); } };\n',
    );
    const warnings: string[] = [];
    expect(detectFileDomains(agentDir, warnings)).toEqual([]);
    expect(warnings.some((warning) => warning.includes("broken.domain.ts"))).toBe(true);
    expect(warnings.some((warning) => warning.includes("boom"))).toBe(true);
  });

  it("warns for an invalid export and a non-boolean result", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    writeDetector(agentDir, "bad.domain.ts", "export default 42;\n");
    writeDetector(
      agentDir,
      "string.domain.ts",
      'export default { name: "stringy", description: "Stringy", detect: () => "yes" };\n',
    );
    const warnings: string[] = [];
    expect(detectFileDomains(agentDir, warnings)).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("bad.domain.ts");
    expect(warnings[1]).toContain("string.domain.ts");
  });

  it("keeps the first detector when two files use the same name", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    writeDetector(
      agentDir,
      "a.domain.ts",
      'export default { name: "same", description: "A", detect: () => true };\n',
    );
    writeDetector(
      agentDir,
      "b.domain.ts",
      'export default { name: "same", description: "B", detect: () => true };\n',
    );
    const warnings: string[] = [];
    expect(detectFileDomains(agentDir, warnings)).toEqual([
      { name: "same", reason: "detector a.domain.ts", description: "A" },
    ]);
    expect(warnings.some((warning) => warning.includes("more than once"))).toBe(true);
  });

  it("loads detectors through loadConfig", () => {
    const root = tempRoot();
    const agentDir = userAgentDir(root);
    writeDetector(
      agentDir,
      "work.domain.ts",
      'export default { name: "work-laptop", description: "Work laptop", detect: () => true };\n',
    );
    const config = loadConfig({ agentDir, cwd: join(root, "project") });
    expect(config.activeDomains).toContain("work-laptop");
    expect(config.domainDefinitions["work-laptop"]).toEqual({
      name: "work-laptop",
      description: "Work laptop",
    });
    expect(config.detectedDomains).toContainEqual({
      name: "work-laptop",
      reason: "detector work.domain.ts",
      description: "Work laptop",
    });
  });
});
