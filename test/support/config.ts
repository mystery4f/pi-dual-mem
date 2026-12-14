import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Write a user config file for one test root and return the agent directory to
 * pass to the extension, so no test touches the real `~/.pi/agent`.
 */
export async function seedUserConfig(
  root: string,
  values: Record<string, unknown>,
): Promise<{ agentDir: string; configPath: string }> {
  const agentDir = join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  const configPath = join(agentDir, "pi-dual-mem.json");
  await writeFile(configPath, `${JSON.stringify(values, null, 2)}\n`, "utf8");
  return { agentDir, configPath };
}

/** Write a project config file (`<project>/.pi/pi-dual-mem.json`). */
export async function seedProjectConfig(
  projectDir: string,
  values: Record<string, unknown>,
): Promise<string> {
  const dir = join(projectDir, ".pi");
  await mkdir(dir, { recursive: true });
  const configPath = join(dir, "pi-dual-mem.json");
  await writeFile(configPath, `${JSON.stringify(values, null, 2)}\n`, "utf8");
  return configPath;
}
