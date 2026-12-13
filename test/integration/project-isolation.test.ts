import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const exec = promisify(execFile);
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
  await exec("git", ["-C", dir, "init", "-q"], { windowsHide: true });
  for (const [remoteName, url] of remotes) {
    await exec("git", ["-C", dir, "remote", "add", remoteName, url], { windowsHide: true });
  }
  return dir;
}

async function setup(dataRoot: string) {
  const dataDir = join(dataRoot, "data");
  const fake = createFakePi({ "pi-dual-mem": { dataDir } });
  piDualMemExtension(fake.api);
  return { fake, dataDir };
}

async function saveProject(fake: ReturnType<typeof createFakePi>, cwd: string, content: string) {
  const tool = fake.tools.get("dual_mem_upsert");
  return tool?.execute(
    "call-1",
    { scope: "project", category: "architecture", content },
    undefined,
    undefined,
    createFakeContext({ cwd }),
  );
}

describe("project memory isolation", () => {
  it("shares one project store for two clones of the same remote", async () => {
    const root = await makeRoot();
    const first = await makeRepo(root, "first", [["origin", "https://github.com/acme/shared.git"]]);
    const second = await makeRepo(root, "second", [
      ["origin", "https://github.com/acme/shared.git"],
    ]);
    const { fake, dataDir } = await setup(root);

    const result = await saveProject(fake, first, "uses vitest");
    expect(result?.isError).toBeFalsy();

    const projectDirs = await readdir(join(dataDir, "projects"));
    expect(projectDirs).toHaveLength(1);
    expect(
      await readFile(join(dataDir, "projects", projectDirs[0] ?? "", "MEMORY.md"), "utf8"),
    ).toBe("- [architecture] uses vitest\n");

    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: second, sessionId: "s2" }),
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toContain(
      "- [architecture] uses vitest",
    );
  });

  it("keeps different repositories with the same directory name isolated", async () => {
    const root = await makeRoot();
    const one = await makeRepo(root, "one/app", [["origin", "https://github.com/team/one.git"]]);
    const two = await makeRepo(root, "two/app", [["origin", "https://github.com/team/two.git"]]);
    const { fake } = await setup(root);

    await saveProject(fake, one, "secret of repo one");
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, createFakeContext({ cwd: two, sessionId: "s2" }));
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toBe("");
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

    await saveProject(fake, first, "canonical project memory");
    const event = createBeforeAgentStartEvent();
    await fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: second, sessionId: "s2" }),
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toContain(
      "canonical project memory",
    );
  });

  it("uses the absolute path for a non-git directory across restarts", async () => {
    const root = await makeRoot();
    const project = join(root, "plain-project");
    await mkdir(project, { recursive: true });
    const first = await setup(root);
    await saveProject(first.fake, project, "plain project memory");

    const second = await setup(root);
    const event = createBeforeAgentStartEvent();
    await second.fake.emit(
      "before_agent_start",
      event,
      createFakeContext({ cwd: project, sessionId: "restarted" }),
    );
    expect(event.systemPromptOptions.sections["dual-mem-project"]).toContain(
      "plain project memory",
    );
  });
});
