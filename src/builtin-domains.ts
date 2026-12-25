/**
 * Built-in shared domains: a definition that ships with the plugin, so no
 * `domainDefinitions` entry is needed, and a detection that activates the
 * domain without a project declaration. `pi-plugin` activates in a pi package
 * checkout (root `package.json` with a `pi` resource manifest) or inside the
 * pi home (`<home>/.pi`); `git` activates in any repository checkout; `java`
 * and `typescript` activate on their build and config files at the repo root.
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
  readonly description?: string;
}

export interface BuiltInDomain {
  readonly name: string;
  readonly description: string;
  readonly detect: (context: DetectionContext) => string | undefined;
}

/** Resource fields pi accepts under the `pi` key (dist/core/pi-manifest.js). */
const PI_RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"] as const;

/** Root files that mark a Java project; the first match becomes the status reason. */
const JAVA_BUILD_FILES = [
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
] as const;

/** package.json sections whose dependencies mark a TypeScript project. */
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies"] as const;

export const BUILT_IN_DOMAINS: readonly BuiltInDomain[] = [
  {
    name: "pi-plugin",
    description:
      "Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths.",
    detect: detectPiPlugin,
  },
  {
    name: "git",
    description:
      "Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling.",
    detect: detectGit,
  },
  {
    name: "java",
    description:
      "Java code conventions, build tools, testing and runtime pitfalls in Java projects.",
    detect: detectJava,
  },
  {
    name: "typescript",
    description:
      "TypeScript code conventions, type-system patterns, and build and test tooling pitfalls in TypeScript projects.",
    detect: detectTypeScript,
  },
];

export function detectBuiltInDomains(context: DetectionContext): DetectedDomain[] {
  const detected: DetectedDomain[] = [];
  for (const domain of BUILT_IN_DOMAINS) {
    const reason = domain.detect(context);
    if (reason !== undefined)
      detected.push({ name: domain.name, reason, description: domain.description });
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

/** `git`: any checkout whose root carries a `.git` marker. */
function detectGit(context: DetectionContext): string | undefined {
  if (context.cwd === undefined) return undefined;
  return findRepositoryRoot(context.cwd) === undefined ? undefined : "git repository";
}

/** `java`: a Maven or Gradle build file at the repository root. */
function detectJava(context: DetectionContext): string | undefined {
  if (context.cwd === undefined) return undefined;
  const root = repositoryRoot(context.cwd);
  return JAVA_BUILD_FILES.find((file) => existsSync(join(root, file)));
}

/** `typescript`: a root `tsconfig.json` or a root package that depends on typescript. */
function detectTypeScript(context: DetectionContext): string | undefined {
  if (context.cwd === undefined) return undefined;
  const root = repositoryRoot(context.cwd);
  if (existsSync(join(root, "tsconfig.json"))) return "tsconfig.json";
  if (hasDependency(join(root, "package.json"), "typescript")) {
    return "package.json typescript dependency";
  }
  return undefined;
}

/** True when the repository root declares pi resources in its `pi` manifest. */
export function isPiPackage(cwd: string): boolean {
  return hasPiResourceManifest(join(repositoryRoot(cwd), "package.json"));
}

/** The first ancestor with `.git`, or undefined when cwd is not in a repository. */
function findRepositoryRoot(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The repository root: the first ancestor with `.git`, else `cwd` itself. */
function repositoryRoot(cwd: string): string {
  return findRepositoryRoot(cwd) ?? resolve(cwd);
}

function readPackageJson(packageJsonPath: string): unknown {
  try {
    return JSON.parse(stripBom(readFileSync(packageJsonPath, "utf8")));
  } catch {
    return undefined;
  }
}

function hasPiResourceManifest(packageJsonPath: string): boolean {
  const manifest = readPackageJson(packageJsonPath);
  if (!isRecord(manifest) || !isRecord(manifest.pi)) return false;
  const pi = manifest.pi;
  return PI_RESOURCE_FIELDS.some((field) => {
    const entries = pi[field];
    return Array.isArray(entries) && entries.every((entry) => typeof entry === "string");
  });
}

function hasDependency(packageJsonPath: string, dependency: string): boolean {
  const manifest = readPackageJson(packageJsonPath);
  if (!isRecord(manifest)) return false;
  return DEPENDENCY_FIELDS.some((field) => {
    const dependencies = manifest[field];
    return isRecord(dependencies) && Object.hasOwn(dependencies, dependency);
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
