import { describe, expect, it } from "vitest";
import {
  defaultDescription,
  ENTRY_NAME_LIMIT,
  firstSentence,
  indexLine,
  parseEntryFile,
  serializeEntryFile,
  slugForName,
} from "../../src/entry-file.js";

const SAMPLE = `---
name: rtk lint 分两步
description: 先 lint:check 再 eslint
type: workflow
created: 2026-12-13T01:00:00.000Z
modified: 2026-12-14T02:00:00.000Z
---

rtk lint 分两步：先跑 lint:check，再跑 eslint。
第二行细节。`;

describe("parseEntryFile", () => {
  it("round-trips a serialized entry", () => {
    const parsed = parseEntryFile(SAMPLE, "sample.md");
    if (!("entry" in parsed)) throw new Error("expected a valid entry");
    expect(parsed.entry.name).toBe("rtk lint 分两步");
    expect(parsed.entry.description).toBe("先 lint:check 再 eslint");
    expect(parsed.entry.type).toBe("workflow");
    expect(parsed.entry.createdAt).toBe("2026-12-13T01:00:00.000Z");
    expect(parsed.entry.modifiedAt).toBe("2026-12-14T02:00:00.000Z");
    expect(parsed.entry.body).toBe("rtk lint 分两步：先跑 lint:check，再跑 eslint。\n第二行细节。");
    expect(parseEntryFile(serializeEntryFile(parsed.entry), "round.md")).toEqual(parsed);
  });

  it("reports a file without frontmatter instead of throwing", () => {
    const parsed = parseEntryFile("just some text\n", "bad.md");
    expect("invalid" in parsed).toBe(true);
    if ("invalid" in parsed) {
      expect(parsed.invalid.file).toBe("bad.md");
      expect(parsed.invalid.reason).toContain("---");
    }
  });

  it("reports an unclosed frontmatter block", () => {
    const parsed = parseEntryFile("---\nname: x\ntype: gotcha\n\nbody", "bad.md");
    expect("invalid" in parsed).toBe(true);
  });

  it("reports a missing or unknown key and an unknown type", () => {
    const noName = parseEntryFile("---\ntype: gotcha\n---\n\nbody\n", "a.md");
    expect("invalid" in noName).toBe(true);
    const unknownKey = parseEntryFile(
      "---\nname: x\ntype: gotcha\nextra: y\n---\n\nbody\n",
      "b.md",
    );
    expect("invalid" in unknownKey).toBe(true);
    if ("invalid" in unknownKey) expect(unknownKey.invalid.reason).toContain("extra");
    const badType = parseEntryFile("---\nname: x\ntype: novel\n---\n\nbody\n", "c.md");
    expect("invalid" in badType).toBe(true);
    if ("invalid" in badType) expect(badType.invalid.reason).toContain("novel");
  });

  it("rejects the retired user-profile type", () => {
    const parsed = parseEntryFile("---\nname: x\ntype: user-profile\n---\n\nbody\n", "old.md");
    expect("invalid" in parsed).toBe(true);
    if ("invalid" in parsed) expect(parsed.invalid.reason).toContain("user-profile");
  });
  it("treats a missing description as absent", () => {
    const parsed = parseEntryFile("---\nname: x\ntype: gotcha\n---\n\nbody\n", "ok.md");
    if (!("entry" in parsed)) throw new Error("expected a valid entry");
    expect(parsed.entry.description).toBeUndefined();
  });

  it("parses optional supersedes and validUntil fields", () => {
    const parsed = parseEntryFile(
      "---\nname: new fact\ndescription: replacement\nsupersedes: old fact\nvalidUntil: 2027-01-31\ntype: gotcha\ncreated: 2026-12-13T01:00:00.000Z\nmodified: 2026-12-14T02:00:00.000Z\n---\n\nbody\n",
      "lifecycle.md",
    );
    if (!("entry" in parsed)) throw new Error("expected a valid entry");
    expect(parsed.entry.supersedes).toBe("old fact");
    expect(parsed.entry.validUntil).toBe("2027-01-31");
  });

  it("rejects a validUntil that is not a real YYYY-MM-DD UTC date", () => {
    for (const bad of ["2027/01/31", "2027-1-1", "2027-02-30", "2027-01-31T00:00:00Z", ""]) {
      const parsed = parseEntryFile(
        `---\nname: x\ntype: gotcha\nvalidUntil: ${bad}\n---\n\nbody\n`,
        "bad.md",
      );
      expect("invalid" in parsed).toBe(true);
      if ("invalid" in parsed) {
        expect(parsed.invalid.reason).toContain("validUntil");
        expect(parsed.invalid.reason).toContain("YYYY-MM-DD");
      }
    }
  });
});

describe("serializeEntryFile", () => {
  it("fills created and modified timestamps when absent", () => {
    const text = serializeEntryFile({ name: "x", type: "gotcha", body: "b" });
    expect(text).toMatch(/^---\nname: x\ntype: gotcha\ncreated: .+\nmodified: .+\n---\n\nb\n$/);
  });

  it("writes fields in fixed order and round-trips lifecycle fields", () => {
    const entry = {
      name: "new fact",
      description: "replacement",
      supersedes: "old fact",
      validUntil: "2027-01-31",
      type: "gotcha" as const,
      createdAt: "2026-12-13T01:00:00.000Z",
      modifiedAt: "2026-12-14T02:00:00.000Z",
      body: "new body",
    };
    const text = serializeEntryFile(entry);
    expect(text).toMatch(
      /^---\nname: new fact\ndescription: replacement\nsupersedes: old fact\nvalidUntil: 2027-01-31\ntype: gotcha\ncreated: 2026-12-13T01:00:00.000Z\nmodified: 2026-12-14T02:00:00.000Z\n---\n\nnew body\n$/,
    );
    expect(parseEntryFile(text, "round.md")).toEqual({ entry });
  });
});

describe("indexLine", () => {
  it("uses the explicit description", () => {
    expect(
      indexLine({
        type: "workflow",
        name: "rtk lint 分两步",
        description: "先 lint:check 再 eslint",
        body: "",
      }),
    ).toBe("- [workflow] rtk lint 分两步 — 先 lint:check 再 eslint");
  });

  it("derives the description from the text after the first sentence break", () => {
    expect(defaultDescription("rtk lint 分两步 — 先 lint:check 再 eslint")).toBe(
      "先 lint:check 再 eslint",
    );
    expect(defaultDescription("快照按会话冻结，压缩后重建")).toBe("快照按会话冻结，压缩后重建");
    expect(defaultDescription("第一句。第二句")).toBe("第二句");
    expect(
      indexLine({
        type: "architecture",
        name: "快照按会话冻结",
        body: "快照按会话冻结，压缩后重建",
      }),
    ).toBe("- [architecture] 快照按会话冻结 — 快照按会话冻结，压缩后重建");
  });

  it("bounds derived and explicit descriptions by the description limit", () => {
    const long = "长".repeat(250);
    expect(defaultDescription(long)).toHaveLength(200);
    expect(defaultDescription(long, 40)).toHaveLength(40);
    expect(
      indexLine(
        {
          type: "gotcha",
          name: "x",
          body: long,
        },
        40,
      ),
    ).toBe(`- [gotcha] x — ${"长".repeat(40)}`);
    expect(
      indexLine(
        {
          type: "gotcha",
          name: "x",
          description: long,
          body: "short body",
        },
        40,
      ),
    ).toBe(`- [gotcha] x — ${"长".repeat(40)}`);
  });
});

describe("firstSentence", () => {
  it("cuts at the first sentence break and keeps the break", () => {
    expect(firstSentence("第一句。第二句")).toBe("第一句");
    expect(firstSentence("rtk lint 分两步 — 先 lint:check 再 eslint")).toBe("rtk lint 分两步");
    expect(firstSentence("没有断句的一句话")).toBe("没有断句的一句话");
    expect(firstSentence("全局规则文件的结构：`##` 是父标题")).toBe("全局规则文件的结构");
    expect(firstSentence("结尾带空格和标点 ； ")).toBe("结尾带空格和标点");
  });

  it("truncates to the name limit", () => {
    const long = "长".repeat(ENTRY_NAME_LIMIT + 10);
    expect(firstSentence(long)).toHaveLength(ENTRY_NAME_LIMIT);
  });
});

describe("slugForName", () => {
  it("keeps CJK and replaces forbidden characters", () => {
    expect(slugForName("rtk lint 分两步")).toBe("rtk lint 分两步");
    expect(slugForName("a/b:c")).toBe("a_b_c");
    expect(slugForName("trailing dots...")).toBe("trailing dots");
  });

  it("hashes a name cut over the byte limit", () => {
    const long = "名".repeat(60); // 180 bytes, over the 80-byte limit
    const slug = slugForName(long);
    expect(Buffer.byteLength(slug, "utf8")).toBeLessThanOrEqual(80);
    expect(slug).toMatch(/-[0-9a-f]{8}$/);
    expect(slug.startsWith("名")).toBe(true);
    // Deterministic: the same name produces the same slug.
    expect(slugForName(long)).toBe(slug);
  });

  it("maps an empty name to a placeholder", () => {
    expect(slugForName("///")).toBe("entry");
  });
});
