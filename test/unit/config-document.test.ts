/**
 * Config panel document edits: nested paths, list and map mutations, detector
 * rules, dream model thinking cycling and semantic provider updates, tested
 * directly without rendering the panel.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import {
  addDetector,
  addListItem,
  addMapEntry,
  cycleDreamThinking,
  deleteDetector,
  deleteListItem,
  deleteMapEntry,
  deletePath,
  detectorEntries,
  detectorHostnames,
  detectorOs,
  detectorRule,
  displayScalar,
  dreamModel,
  getPath,
  listItems,
  listRaw,
  mapEntries,
  renameMapEntry,
  semanticProvider,
  setDetectorField,
  setListItem,
  setMapEntryValue,
  setModelField,
  setPath,
  setSemanticCommand,
  toggleDetectorOs,
  writeList,
  writeMapEntries,
} from "../../src/ui/config-document.js";

describe("config document paths", () => {
  it("reads, creates and deletes nested paths", () => {
    const document: Record<string, unknown> = {};
    setPath(document, "limits.index", 12000);
    setPath(document, "dream.model", { provider: "p", id: "m" });
    expect(getPath(document, "limits.index")).toBe(12000);
    expect(getPath(document, "dream.model.id")).toBe("m");
    expect(getPath(document, "missing.path")).toBeUndefined();
    deletePath(document, "dream.model.id");
    expect(document.dream).toEqual({ model: { provider: "p" } });
    deletePath(document, "missing.path");
    expect(document).toEqual({ limits: { index: 12000 }, dream: { model: { provider: "p" } } });
  });

  it("replaces non-object intermediate values when setting a path", () => {
    const document: Record<string, unknown> = { limits: "broken" };
    setPath(document, "limits.index", 1);
    expect(document.limits).toEqual({ index: 1 });
  });

  it("displays scalar values like the panel", () => {
    expect(displayScalar(undefined)).toBe("(unset)");
    expect(displayScalar(null)).toBe("null");
    expect(displayScalar("")).toBe('""');
    expect(displayScalar("text")).toBe("text");
    expect(displayScalar(12)).toBe("12");
    expect(displayScalar(false)).toBe("false");
    expect(displayScalar({ a: 1 })).toBe('{"a":1}');
  });
});

describe("config document lists", () => {
  it("reads and writes lists with removeWhenEmpty", () => {
    const document: Record<string, unknown> = { domains: { active: ["git", 2] } };
    expect(listRaw(document, "domains.active")).toEqual(["git", 2]);
    expect(listItems(document, "domains.active")).toEqual(["git", "2"]);
    expect(listRaw(document, "domains.missing")).toEqual([]);
    writeList(document, "domains.active", [], true);
    expect(getPath(document, "domains.active")).toBeUndefined();
    writeList(document, "domains.defaults", [], false);
    expect(document.domains).toEqual({ defaults: [] });
  });

  it("adds, edits and deletes list items without mutating the original array", () => {
    const document: Record<string, unknown> = { domains: { active: ["git"] } };
    const original = getPath(document, "domains.active");
    addListItem(document, "domains.active", "rust", false);
    expect(getPath(document, "domains.active")).toEqual(["git", "rust"]);
    expect(original).toEqual(["git"]);
    setListItem(document, "domains.active", 1, "java", false);
    expect(getPath(document, "domains.active")).toEqual(["git", "java"]);
    deleteListItem(document, "domains.active", 0, false);
    expect(getPath(document, "domains.active")).toEqual(["java"]);
    deleteListItem(document, "domains.active", 5, false);
    expect(getPath(document, "domains.active")).toEqual(["java"]);
  });

  it("removes a list key when the last item is deleted and removeWhenEmpty is set", () => {
    const document: Record<string, unknown> = {
      semantic: { provider: { command: "echo", args: ["a"] } },
    };
    deleteListItem(document, "semantic.provider.args", 0, true);
    expect(document.semantic).toEqual({ provider: { command: "echo" } });
  });
});

describe("config document maps", () => {
  it("reads, writes, adds, edits, renames and deletes map entries in order", () => {
    const document: Record<string, unknown> = {
      domains: { definitions: { git: "Git" } },
    };
    expect(mapEntries(document, "domains.definitions")).toEqual([["git", "Git"]]);
    expect(mapEntries(document, "missing")).toEqual([]);
    addMapEntry(document, "domains.definitions", "rust", "Rust");
    expect(Object.keys(document.domains as Record<string, unknown>)).toEqual(["definitions"]);
    expect(getPath(document, "domains.definitions")).toEqual({ git: "Git", rust: "Rust" });
    setMapEntryValue(document, "domains.definitions", 1, "Rust projects");
    expect(getPath(document, "domains.definitions")).toEqual({
      git: "Git",
      rust: "Rust projects",
    });
    renameMapEntry(document, "domains.definitions", 0, "vcs");
    expect(getPath(document, "domains.definitions")).toEqual({
      vcs: "Git",
      rust: "Rust projects",
    });
    deleteMapEntry(document, "domains.definitions", 0);
    expect(getPath(document, "domains.definitions")).toEqual({ rust: "Rust projects" });
    deleteMapEntry(document, "domains.definitions", 9);
    expect(getPath(document, "domains.definitions")).toEqual({ rust: "Rust projects" });
  });

  it("ignores out-of-range edits and keeps the same key on a no-op rename", () => {
    const document: Record<string, unknown> = { project: { aliases: { a: "b" } } };
    setMapEntryValue(document, "project.aliases", 3, "x");
    renameMapEntry(document, "project.aliases", 3, "x");
    renameMapEntry(document, "project.aliases", 0, "a");
    expect(getPath(document, "project.aliases")).toEqual({ a: "b" });
    writeMapEntries(document, "project.aliases", [["c", "d"]]);
    expect(getPath(document, "project.aliases")).toEqual({ c: "d" });
  });
});

describe("config document detectors", () => {
  it("adds, edits and deletes detector rules", () => {
    const document: Record<string, unknown> = {};
    expect(detectorEntries(document)).toEqual([]);
    expect(detectorRule(document, "rust")).toEqual({});
    addDetector(document, "rust");
    expect(detectorEntries(document)).toEqual([["rust", { description: "" }]]);
    setDetectorField(document, "rust", "description", "Rust projects");
    setDetectorField(document, "rust", "os", ["linux", "macos"]);
    setDetectorField(document, "rust", "hostname", ["devbox"]);
    expect(detectorRule(document, "rust")).toEqual({
      description: "Rust projects",
      os: ["linux", "macos"],
      hostname: ["devbox"],
    });
    expect(detectorOs(document, "rust")).toEqual(["linux", "macos"]);
    expect(detectorHostnames(document, "rust")).toEqual(["devbox"]);
    setDetectorField(document, "rust", "description", undefined);
    expect(detectorRule(document, "rust")).toEqual({
      os: ["linux", "macos"],
      hostname: ["devbox"],
    });
    deleteDetector(document, "rust");
    expect(detectorEntries(document)).toEqual([]);
  });

  it("toggles OS values in canonical order and drops the key when empty", () => {
    const document: Record<string, unknown> = {};
    addDetector(document, "work");
    toggleDetectorOs(document, "work", "windows");
    toggleDetectorOs(document, "work", "linux");
    expect(detectorRule(document, "work")).toEqual({
      description: "",
      os: ["linux", "windows"],
    });
    toggleDetectorOs(document, "work", "windows");
    toggleDetectorOs(document, "work", "linux");
    expect(detectorRule(document, "work")).toEqual({ description: "" });
    expect(detectorOs(document, "missing")).toEqual([]);
    expect(detectorHostnames(document, "missing")).toEqual([]);
  });

  it("ignores invalid stored OS entries and displays non-string hostnames", () => {
    const document: Record<string, unknown> = {
      domains: {
        detectors: {
          work: { description: "Work", os: ["windows", "bogus", "linux"], hostname: ["a", 2] },
        },
      },
    };
    expect(detectorOs(document, "work")).toEqual(["linux", "windows"]);
    expect(detectorHostnames(document, "work")).toEqual(["a", "2"]);
  });
});

describe("config document dream model and semantic provider", () => {
  it("updates model fields and cycles thinking through unset and back", () => {
    const document: Record<string, unknown> = {};
    expect(dreamModel(document)).toBeUndefined();
    expect(cycleDreamThinking(document)).toBe(false);
    setModelField(document, "provider", "test");
    setModelField(document, "id", "model-1");
    expect(dreamModel(document)).toEqual({ provider: "test", id: "model-1" });
    expect(cycleDreamThinking(document)).toBe(true);
    expect(dreamModel(document)?.thinking).toBe("minimal");
    for (let step = 0; step < 5; step += 1) cycleDreamThinking(document);
    expect(dreamModel(document)?.thinking).toBe("max");
    cycleDreamThinking(document);
    expect(dreamModel(document)).toEqual({ provider: "test", id: "model-1" });
  });

  it("sets the semantic provider command while keeping args", () => {
    const document: Record<string, unknown> = {
      semantic: { provider: { command: "old", args: ["a"] } },
    };
    expect(semanticProvider(document)).toEqual({ command: "old", args: ["a"] });
    setSemanticCommand(document, "new");
    expect(semanticProvider(document)).toEqual({ command: "new", args: ["a"] });
    const empty: Record<string, unknown> = {};
    expect(semanticProvider(empty)).toBeUndefined();
    setSemanticCommand(empty, "echo");
    expect(empty.semantic).toEqual({ provider: { command: "echo" } });
  });
});
