/**
 * `dual_mem_list_pending`: read-only pending review details from the canonical
 * review queue plus legacy pending bundles and candidates.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { type ReviewItem, reviewOperationFromBundle } from "../../src/review-store.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const PROJECT_KEY = "pending-tool-project";
const roots: string[] = [];

function textOf(result: { content?: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

afterEach(async () => {
  await Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true })));
  roots.length = 0;
});

function makeReviewItem(id: string, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    schema: 2,
    id,
    projectKey: PROJECT_KEY,
    kind: "bundle",
    revision: "r1",
    signature: `sig-${id}`,
    title: `Title ${id}`,
    summary: `Summary ${id}`,
    source: { kind: "dream" },
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    operations: [
      reviewOperationFromBundle({
        action: "upsert",
        scope: "global",
        category: "convention",
        name: `rule-${id}`,
        description: `description ${id}`,
        content: `line one ${id}\nline two ${id}`,
        reason: `operation reason ${id}`,
        baseline: "absent",
      }),
    ],
    status: "pending",
    reason: `bundle reason ${id}`,
    ...overrides,
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2), "utf8");
}

async function setup(): Promise<{
  root: string;
  dataDir: string;
  fake: ReturnType<typeof createFakePi>;
  pendingDir: string;
  historyDir: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-pending-tool-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const seeded = await seedUserConfig(root, { dataDir, project: { key: PROJECT_KEY } });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir: seeded.agentDir, cwd: root });
  const projectDir = join(dataDir, "reviews", encodeProjectKey(PROJECT_KEY));
  return {
    root,
    dataDir,
    fake,
    pendingDir: join(projectDir, "pending"),
    historyDir: join(projectDir, "history"),
  };
}

async function runPending(
  fake: ReturnType<typeof createFakePi>,
  root: string,
  args: Record<string, unknown> = {},
) {
  const tool = fake.tools.get("dual_mem_list_pending");
  if (tool === undefined) throw new Error("dual_mem_list_pending is not registered");
  return tool.execute("pending-call", args, undefined, undefined, createFakeContext({ cwd: root }));
}

describe("dual_mem_list_pending", () => {
  it("lists pending proposal details with full operations and excludes history", async () => {
    const { fake, root, pendingDir, historyDir } = await setup();
    await writeJson(join(pendingDir, "rev-1.json"), makeReviewItem("rev-1"));
    await writeJson(
      join(historyDir, "rev-old.json"),
      makeReviewItem("rev-old", { status: "applied" }),
    );

    const result = await runPending(fake, root);
    expect(result?.isError).toBeUndefined();
    const text = textOf(result as never);
    expect(text).toContain("Pending proposals are NOT approved memory");
    expect(text).toContain("pending reviews: total=1 matched=1 returned=1 limit=10 offset=0");
    expect(text).toContain("- rev-1 [canonical] Title rev-1 — Summary rev-1");
    expect(text).toContain("signature: sig-rev-1");
    expect(text).toContain("created: 2026-12-17T00:00:00.000Z");
    expect(text).toContain("reason: bundle reason rev-1");
    expect(text).toContain("operations: 1");
    expect(text).toContain("#1 upsert global:rule-rev-1 [convention]");
    expect(text).toContain("description: description rev-1");
    expect(text).toContain("      line one rev-1");
    expect(text).toContain("      line two rev-1");
    expect(text).toContain("reason: operation reason rev-1");
    expect(text).not.toContain("rev-old");
  });

  it("reads legacy pending bundles and leaves the data directory untouched", async () => {
    const { fake, root, dataDir } = await setup();
    const encoded = encodeProjectKey(PROJECT_KEY);
    await writeJson(join(dataDir, "provisional", encoded, "bundles", "active", "bundle-1.json"), {
      version: 1,
      id: "bundle-1",
      projectKey: PROJECT_KEY,
      summary: "Legacy merge",
      status: "pending",
      source: "dream",
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
      operations: [
        {
          action: "upsert",
          scope: "global",
          category: "gotcha",
          name: "legacy-rule",
          description: "legacy description",
          content: "legacy body",
          baseline: "absent",
        },
      ],
    });
    const before = (await readdir(dataDir, { recursive: true })).sort();
    const result = await runPending(fake, root);
    const after = (await readdir(dataDir, { recursive: true })).sort();
    expect(after).toEqual(before);
    const text = textOf(result as never);
    expect(text).toContain("- bundle-1 [legacy-bundle] Legacy merge");
    expect(text).toContain("#1 upsert global:legacy-rule [gotcha]");
    expect(text).toContain("legacy body");
  });

  it("filters by id and query, paginates and rejects invalid parameters", async () => {
    const { fake, root, pendingDir } = await setup();
    await writeJson(join(pendingDir, "rev-1.json"), makeReviewItem("rev-1"));
    await writeJson(join(pendingDir, "rev-2.json"), makeReviewItem("rev-2"));

    const q = async (args: Record<string, unknown>) =>
      textOf((await runPending(fake, root, args)) as never);
    const byId = await q({ id: "rev-2" });
    expect(byId).toContain("pending reviews: total=2 matched=1 returned=1");
    expect(byId).toContain("- rev-2 ");
    expect(byId).not.toContain("- rev-1 ");
    const byQuery = await q({ query: "LINE TWO REV-1" });
    expect(byQuery).toContain("- rev-1 ");
    expect(byQuery).not.toContain("- rev-2 ");
    const page = await q({ limit: 1, offset: 1 });
    expect(page).toContain("matched=2 returned=1 limit=1 offset=1");
    expect(page).not.toContain("- rev-1 ");
    expect(page).toContain("- rev-2 ");
    const none = await q({ query: "no-such-text" });
    expect(none).toContain("matched=0 returned=0");
    expect(none).toContain("(no pending reviews)");

    const blankQuery = await runPending(fake, root, { query: "   " });
    expect(blankQuery?.isError).toBe(true);
    expect(textOf(blankQuery as never)).toContain("Query cannot be empty");
    const badLimit = await runPending(fake, root, { limit: 0 });
    expect(badLimit?.isError).toBe(true);
    expect(textOf(badLimit as never)).toContain("limit must be a positive integer");
  });
});
