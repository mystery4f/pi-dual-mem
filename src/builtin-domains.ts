/**
 * Built-in shared domains: a definition that ships with the plugin, so no
 * `domainDefinitions` entry is needed, and a detection that activates the
 * domain without a project declaration. `pi-plugin` is the only entry today.
 * It activates in a pi package checkout (root `package.json` with a `pi`
 * resource manifest) and inside the pi home (`<home>/.pi`), the two places
 * where plugin, prompt and tool work happens.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { stripBom } from "./memory.js";

/** What a detection may read: the project cwd and pi's agent directory. */
export interface DetectionContext {
  readonly cwd: string | undefined;
  readonly agentDir: string | undefined;
}

/** One domain activated by detection, with the reason `/dual-mem status` prints. */
export interface DetectedDomain {
  readonly name: string;
  readonly reason: string;
}

export interface BuiltInDomain {
  readonly name: string;
  readonly description: string;
  readonly detect: (context: DetectionContext) => string | undefined;
}

/** Resource fields pi accepts under the `pi` key (dist/core/pi-manifest.js). */
const PI_RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"] as const;

export const BUILT_IN_DOMAINS: readonly BuiltInDomain[] = [
  {
    name: "pi-plugin",
    description:
      "Building pi extensions: plugin structure, tool and command registration, prompt sections, UI, packaging and release.",
    detect: detectPiPlugin,
  },
];

export function detectBuiltInDomains(context: DetectionContext): DetectedDomain[] {
  const detected: DetectedDomain[] = [];
  for (const domain of BUILT_IN_DOMAINS) {
    const reason = domain.detect(context);
    if (reason !== undefined) detected.push({ name: domain.name, reason });
  }
  return detected;
}

/** `pi-plugin`: a pi package checkout, or a session inside the pi home. */
function detectPiPlugin(context: DetectionContext): string | undefined {
  const { cwd, agentDir } = context;
  if (cwd !== undefined && isPiPackage(cwd)) return "package.json pi manifest";
  if (isInsidePiHome(cwd, agentDir)) return "pi home";
  return undefined;
}

/** True when the repository root declares pi resources in its `pi` manifest. */
export function isPiPackage(cwd: string): boolean {
  return hasPiResourceManifest(join(repositoryRoot(cwd), "package.json"));
}

/** The repository root: the first ancestor with `.git`, else `cwd` itself. */
function repositoryRoot(cwd: string): string {
  const start = resolve(cwd);
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

function hasPiResourceManifest(packageJsonPath: string): boolean {
  let manifest: unknown;
  try {
    manifest = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf8")));
  } catch {
    return false;
  }
  if (!isRecord(manifest) || !isRecord(manifest.pi)) return false;
  const pi = manifest.pi;
  return PI_RESOURCE_FIELDS.some((field) => {
    const entries = pi[field];
    return Array.isArray(entries) && entries.every((entry) => typeof entry === "string");
  });
}

/**
 * True when `cwd` sits inside the pi home. The home is the parent of the
 * agent directory and only counts when that directory is named after pi's
 * config directory (`.pi` by default), so a test or an unusual setup that
 * keeps the agent directory elsewhere cannot activate the domain by accident.
 */
function isInsidePiHome(cwd: string | undefined, agentDir: string | undefined): boolean {
  if (cwd === undefined || agentDir === undefined) return false;
  const agentPath = resolve(agentDir);
  if (basename(dirname(agentPath)) !== CONFIG_DIR_NAME) return false;
  const home = dirname(agentPath);
  const inside = relative(home, resolve(cwd));
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
