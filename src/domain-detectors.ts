/**
 * Custom shared-domain detection. Two sources are supported:
 *
 * - config rules in `domainDetectors` (`os` / `hostname`), the zero-code
 *   default implementation;
 * - `*.domain.ts` files under `<agentDir>/dual-mem/domain-detectors`, loaded
 *   with Node's native type stripping.
 *
 * A broken rule or detector becomes a warning: a detector must never stop the
 * plugin from loading the user's memory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname as currentHostname, platform as currentPlatform } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { DetectedDomain } from "./builtin-domains.js";
import type { DetectorOs, DomainDetectorRule } from "./config.js";
import type { DomainDetector } from "./domain-detector.js";
import { isValidDomainName } from "./domain-name.js";

const DETECTOR_DIRECTORY = "domain-detectors";
const DETECTOR_SUFFIX = ".domain.ts";
const DETECTOR_TSCONFIG = "tsconfig.json";
const PLATFORM_BY_OS: Readonly<Record<DetectorOs, NodeJS.Platform>> = {
  linux: "linux",
  macos: "darwin",
  windows: "win32",
};

/** The runtime values a config rule compares against; tests inject their own. */
export interface DetectorEnvironment {
  readonly platform: NodeJS.Platform;
  readonly hostname: string;
}

/** Detect every matching `domainDetectors` config rule. */
export function detectConfiguredDomains(
  rules: Readonly<Record<string, DomainDetectorRule>>,
  environment: DetectorEnvironment = {
    platform: currentPlatform(),
    hostname: currentHostname(),
  },
): DetectedDomain[] {
  const currentHost = environment.hostname.toLowerCase();
  const detected: DetectedDomain[] = [];
  for (const [name, rule] of Object.entries(rules)) {
    if (!matchesRule(rule, environment.platform, currentHost)) continue;
    detected.push({
      name,
      reason: describeRule(rule),
      description: rule.description,
    });
  }
  return detected;
}

/**
 * Load `*.domain.ts` files from `<agentDir>/dual-mem/domain-detectors`. The
 * directory and its editor config are created on first use; an existing
 * tsconfig is never overwritten.
 */
export function detectFileDomains(
  agentDir: string | undefined,
  warnings: string[],
  options: { readonly createDirectory?: boolean } = {},
): DetectedDomain[] {
  if (agentDir === undefined) return [];
  const directory = join(agentDir, "dual-mem", DETECTOR_DIRECTORY);
  if (options.createDirectory === false) {
    if (!existsSync(directory)) return [];
  } else {
    prepareDetectorDirectory(directory, warnings);
  }
  const files = detectorFiles(directory, warnings);
  if (files.length === 0) return [];

  const load = createRequire(join(directory, "pi-dual-mem-domain-detectors.cjs"));
  const detected: DetectedDomain[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const filePath = join(directory, file);
    const candidate = importDetector(load, file, filePath, warnings);
    if (candidate === undefined) continue;
    if (seen.has(candidate.name)) {
      warnings.push(
        `Domain detector ${file} defines "${candidate.name}" more than once; the later file is ignored.`,
      );
      continue;
    }
    seen.add(candidate.name);
    let active: unknown;
    try {
      active = candidate.detect();
    } catch (error) {
      warnings.push(
        `Domain detector ${file} threw from detect(): ${errorMessage(error)}; ignoring it.`,
      );
      continue;
    }
    if (typeof active !== "boolean") {
      warnings.push(`Domain detector ${file} detect() must return a boolean; ignoring it.`);
      continue;
    }
    if (!active) continue;
    detected.push({
      name: candidate.name,
      reason: `detector ${file}`,
      description: candidate.description,
    });
  }
  return detected;
}

function matchesRule(
  rule: DomainDetectorRule,
  platform: NodeJS.Platform,
  hostname: string,
): boolean {
  if (rule.os !== undefined && !rule.os.some((os) => PLATFORM_BY_OS[os] === platform)) return false;
  if (
    rule.hostname !== undefined &&
    !rule.hostname.some((candidate) => candidate.toLowerCase() === hostname)
  ) {
    return false;
  }
  return true;
}

function describeRule(rule: DomainDetectorRule): string {
  const parts: string[] = [];
  if (rule.os !== undefined) parts.push(`os ${rule.os.join("|")}`);
  if (rule.hostname !== undefined) parts.push(`hostname ${rule.hostname.join("|")}`);
  return parts.join(", ");
}

function detectorFiles(directory: string, warnings: string[]): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(DETECTOR_SUFFIX))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    warnings.push(`Could not read domain detector directory ${directory}: ${errorMessage(error)}`);
    return [];
  }
}

function prepareDetectorDirectory(directory: string, warnings: string[]): void {
  try {
    mkdirSync(directory, { recursive: true });
  } catch (error) {
    warnings.push(
      `Could not create domain detector directory ${directory}: ${errorMessage(error)}`,
    );
    return;
  }
  const tsconfigPath = join(directory, DETECTOR_TSCONFIG);
  if (existsSync(tsconfigPath)) return;
  const typeFile = relative(
    directory,
    fileURLToPath(new URL("./domain-detector.ts", import.meta.url)),
  ).replaceAll("\\", "/");
  const tsconfig = {
    $schema: "https://json.schemastore.org/tsconfig",
    compilerOptions: {
      strict: true,
      noEmit: true,
      module: "nodenext",
      moduleResolution: "nodenext",
      skipLibCheck: true,
      types: ["node"],
      paths: {
        "pi-dual-mem/domain-detector": [typeFile],
      },
    },
    include: ["**/*.domain.ts"],
  };
  try {
    writeFileSync(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
  } catch (error) {
    warnings.push(`Could not write ${tsconfigPath}: ${errorMessage(error)}`);
  }
}

function importDetector(
  load: NodeRequire,
  file: string,
  filePath: string,
  warnings: string[],
): DomainDetector | undefined {
  let exported: unknown;
  try {
    delete load.cache[filePath];
    exported = load(filePath);
  } catch (error) {
    warnings.push(`Could not load domain detector ${file}: ${errorMessage(error)}`);
    return undefined;
  }
  const candidate =
    isRecord(exported) && Object.hasOwn(exported, "default") ? exported.default : exported;
  if (!isDetector(candidate)) {
    warnings.push(
      `Domain detector ${file} must export an object with name, description and detect(): boolean; ignoring it.`,
    );
    return undefined;
  }
  return candidate;
}

function isDetector(value: unknown): value is DomainDetector {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    isValidDomainName(value.name) &&
    typeof value.description === "string" &&
    value.description.trim() !== "" &&
    typeof value.detect === "function"
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
