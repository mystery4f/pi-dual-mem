/**
 * Domain memory isolation: two clones of one remote share the self domain,
 * different remotes stay isolated, and a non-git directory keys on its path.
 * (v3: project memory became the self domain; the sections assertion moved to
 * the `dual-mem-domains` section.)
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { exec } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const run = promisify(exec);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-project-"));
  roots.push(root);
  return root;
}

async function makeRepo(
  parent: string,
  name: string,
  remotes: Array<[string, string]>,
): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await run(`git -C "${dir}" init -q`, { windowsHide: true });
  for (const [remoteName, url] of remotes) {
    await run(`git -C "${dir}" remote add ${remoteName} ${url}`, { windowsHide: true });
  }
  return dir;
}

async function setup(dataRoot: string) {
  const dataDir = join(dataRoot, "data");
  const { agentDir } = await seedUserConfig(dataRoot, { dataDir });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: dataRoot });
  return { fake, dataDir };
}

async function saveProject(
  fake: ReturnType<typeof createFakePi>,
  cwd: string,
  name: string,
  content: string,
) {
  const tool = fake.tools.get("dual_mem_upsert");
  const result = await tool?.execute(
    "call-1",
    { category: "architecture", name, content },
    undefined,
    undefined,
    createFakeContext({ cwd }),
  );
  if (result?.isError === true) throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
  return result;
}

function domainsSection(event: ReturnType<typeof createBeforeAgentStartEvent>): string {
  return event.systemPromptOptions.sections["dual-mem-domains"] ?? "";
}

describe("project memory isolation", () => {
  it("shares one project store for two clones of the same remote", async () => {
    const root = await makeRoot();
    const first = await makeRepo(root, "first", [["origin", "https://github.com/acme/shared.git"]]);
    const second = await makeRepo(root, "second", [
      ["origin", "https://github.com/acme/shared.git"],
    ]);
    const { fake, dataDir } = await setup(root);

    const result = await saveProject(fake, first, "uses-vitest", "uses vitest");
    expect(result?.isError).toBeFalsy();

    const selfDirs = await readdir(join(dataDir, "domains", "self"));
    expect(selfDirs).toHaveLength(1);
    const entriesDir = join(dataDir, "domains", "self", selfDirs[0] ?? "", "entries");
    const entryFiles = (await readdir(entriesDir)).filter((name) => name.endsWith(".md"));
    expect(entryFiles).toHaveLength(1);
    const entryText = await readFile(join(entriesDir, entryFiles[0] ?? ""), "utf8");
    expect(entryText).toContain("uses vitest");

    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: second, sessionId: "s2" }),
    );
    expect(domainsSection(event)).toContain("uses vitest");
  });

  it("keeps different repositories with the same directory name isolated", async () => {
    const root = await makeRoot();
    const one = await makeRepo(root, "one/app", [["origin", "https://github.com/team/one.git"]]);
    const two = await makeRepo(root, "two/app", [["origin", "https://github.com/team/two.git"]]);
    const { fake } = await setup(root);

    await saveProject(fake, one, "secret", "secret of repo one");
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, createFakeContext({ cwd: two, sessionId: "s2" }));
    expect(domainsSection(event)).not.toContain("secret of repo one");
  });

  it("chooses the same remote regardless of remote insertion order", async () => {
    const root = await makeRoot();
    const first = await makeRepo(root, "first", [
      ["zeta", "https://gitlab.com/team/other.git"],
      ["alpha", "https://github.com/team/canonical.git"],
    ]);
    const second = await makeRepo(root, "second", [
      ["alpha", "https://github.com/team/canonical.git"],
      ["zeta", "https://gitlab.com/team/other.git"],
    ]);
    const { fake } = await setup(root);

    await saveProject(fake, first, "canonical", "canonical project memory");
    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: second, sessionId: "s2" }),
    );
    expect(domainsSection(event)).toContain("canonical project memory");
  });

  it("uses the absolute path for a non-git directory across restarts", async () => {
    const root = await makeRoot();
    const project = join(root, "plain-project");
    await mkdir(project, { recursive: true });
    const first = await setup(root);
    await saveProject(first.fake, project, "plain", "plain project memory");

    const second = await setup(root);
    const event = createBeforeAgentStartEvent();
    await second.fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: project, sessionId: "restarted" }),
    );
    expect(domainsSection(event)).toContain("plain project memory");
  });
});
