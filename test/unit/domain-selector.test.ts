/**
 * Unit tests for the session-domain multi-select component: ordering, locked
 * detected domains, optional toggles, cancel handling and width-safe rendering.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { DualMemConfig } from "../../src/config.js";
import {
  buildDomainSelectorItems,
  DomainSelector,
  type DomainSelectorKeybindings,
} from "../../src/ui/domain-selector.js";

const fakeTheme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;

const keybindings: DomainSelectorKeybindings = {
  matches(data, binding) {
    const bindings: Record<string, readonly string[]> = {
      "tui.select.up": ["up", "\x1b[A"],
      "tui.select.down": ["down", "\x1b[B"],
      "tui.select.confirm": ["enter", "\r", "\n"],
      "tui.select.cancel": ["escape", "\x1b", "\x03"],
    };
    return (bindings[binding] ?? []).includes(data);
  },
};

function makeConfig(overrides: Partial<DualMemConfig> = {}): DualMemConfig {
  return {
    indexCharLimit: 12_000,
    injectionCharLimit: 30_000,
    entryBodyCharLimit: 4_000,
    descriptionCharLimit: 200,
    dataDir: "/data",
    writePolicy: { global: "auto", domain: "auto", profile: "confirm", project: "auto" },
    recall: { auto: { enabled: false, maxConfirmed: 3, maxPending: 2, maxChars: 1_200 } },
    projectKey: undefined,
    projectAliases: {},
    domainDefinitions: {
      git: { name: "git", description: "Git conventions" },
      "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
      python: { name: "python", description: "Python conventions" },
      java: { name: "java", description: "Java conventions" },
      config: { name: "config", description: "Configuration conventions" },
      code: { name: "code", description: "Code conventions" },
    },
    domainDetectors: {},
    defaultDomains: [],
    activeDomains: ["java", "git", "pi-plugin", "config", "code"],
    detectedDomains: [
      {
        name: "pi-plugin",
        description: "Pi plugin development",
        reason: "package.json pi manifest",
      },
      { name: "config", description: "Configuration conventions", reason: "os windows" },
      { name: "code", description: "Code conventions", reason: "code.domain.ts" },
    ],
    debug: { enabled: false, path: "/data/debug.log" },
    warnings: [],
    ...overrides,
  };
}

describe("buildDomainSelectorItems", () => {
  it("puts explicit non-detected domains first, then optional definitions, then detected domains", () => {
    const items = buildDomainSelectorItems(makeConfig());
    expect(items.map((item) => item.name)).toEqual([
      "java",
      "git",
      "python",
      "pi-plugin",
      "config",
      "code",
    ]);
    expect(items.find((item) => item.name === "python")?.selected).toBe(false);
    expect(items.find((item) => item.name === "java")?.selected).toBe(true);
    expect(items.find((item) => item.name === "git")?.selected).toBe(true);
    for (const name of ["pi-plugin", "config", "code"]) {
      const item = items.find((entry) => entry.name === name);
      expect(item?.detected).toBe(true);
      expect(item?.selected).toBe(true);
      expect(item?.reason).toBeTruthy();
    }
  });
});

describe("DomainSelector", () => {
  it("locks detected domains against Space and keeps them on Enter", () => {
    const config = makeConfig({
      activeDomains: ["pi-plugin"],
      domainDefinitions: {
        "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
        python: { name: "python", description: "Python conventions" },
        git: { name: "git", description: "Git conventions" },
      },
      detectedDomains: [
        {
          name: "pi-plugin",
          description: "Pi plugin development",
          reason: "package.json pi manifest",
        },
      ],
    });
    const items = buildDomainSelectorItems(config);
    const done = vi.fn();
    const selector = new DomainSelector(fakeTheme, keybindings, items, done);
    expect(selector.items.map((item) => item.name)).toEqual(["python", "git", "pi-plugin"]);
    expect(selector.selectedNames()).toEqual(["pi-plugin"]);

    selector.handleInput("down");
    selector.handleInput("down");
    expect(selector.items[selector.cursor]?.name).toBe("pi-plugin");
    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["pi-plugin"]);
    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["pi-plugin"]);

    selector.handleInput("enter");
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(["pi-plugin"]);
  });

  it("toggles optional domains on and off and saves the checked set", () => {
    const config = makeConfig({
      activeDomains: ["git", "pi-plugin"],
      domainDefinitions: {
        "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
        python: { name: "python", description: "Python conventions" },
        git: { name: "git", description: "Git conventions" },
      },
      detectedDomains: [
        {
          name: "pi-plugin",
          description: "Pi plugin development",
          reason: "package.json pi manifest",
        },
      ],
    });
    const items = buildDomainSelectorItems(config);
    const done = vi.fn();
    const selector = new DomainSelector(fakeTheme, keybindings, items, done);
    expect(selector.items.map((item) => item.name)).toEqual(["git", "python", "pi-plugin"]);
    expect(selector.selectedNames()).toEqual(["git", "pi-plugin"]);

    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["pi-plugin"]);
    selector.handleInput("down");
    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["python", "pi-plugin"]);
    selector.handleInput("down");
    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["python", "pi-plugin"]);
    selector.handleInput("enter");
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(["python", "pi-plugin"]);
  });

  it("returns null on Esc without saving the toggled state", () => {
    const config = makeConfig({
      activeDomains: ["pi-plugin"],
      domainDefinitions: {
        "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
        python: { name: "python", description: "Python conventions" },
      },
      detectedDomains: [
        {
          name: "pi-plugin",
          description: "Pi plugin development",
          reason: "package.json pi manifest",
        },
      ],
    });
    const items = buildDomainSelectorItems(config);
    const done = vi.fn();
    const selector = new DomainSelector(fakeTheme, keybindings, items, done);
    selector.handleInput(" ");
    expect(selector.selectedNames()).toEqual(["python", "pi-plugin"]);
    selector.handleInput("escape");
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(null);
    selector.handleInput("enter");
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("renders bounded card lines with reasons and locks at any width", () => {
    const config = makeConfig({
      activeDomains: ["git"],
      domainDefinitions: {
        git: { name: "git", description: "Git conventions" },
        "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
      },
      detectedDomains: [
        {
          name: "pi-plugin",
          description: "Pi plugin development",
          reason: "package.json pi manifest",
        },
      ],
    });
    const done = vi.fn();
    const selector = new DomainSelector(
      fakeTheme,
      keybindings,
      buildDomainSelectorItems(config),
      done,
    );
    const wide = selector.render(140);
    expect(wide.join("\n")).toContain("Session domains");
    expect(wide.join("\n")).toContain("[x] git");
    expect(wide.join("\n")).toContain("🔒 pi-plugin");
    expect(wide.join("\n")).not.toContain("[x] pi-plugin");
    expect(wide.join("\n")).toContain("(auto: package.json pi manifest)");
    expect(wide.join("\n")).toContain("Space toggle · Enter save · Esc cancel");
    for (const line of wide) expect(visibleWidth(line)).toBe(140);
    for (const line of selector.render(80)) expect(visibleWidth(line)).toBe(80);
    for (const line of selector.render(10)) expect(visibleWidth(line)).toBe(20);
    expect(done).not.toHaveBeenCalled();
  });

  it("uses a lock icon and muted styling for locked detected rows", () => {
    const calls: Array<{ color: string; text: string }> = [];
    const recordingTheme = {
      fg: (color: string, text: string) => {
        calls.push({ color, text });
        return text;
      },
      bold: (text: string) => text,
    } as unknown as Theme;
    const config = makeConfig({
      activeDomains: ["git", "pi-plugin"],
      domainDefinitions: {
        git: { name: "git", description: "Git conventions" },
        "pi-plugin": { name: "pi-plugin", description: "Pi plugin development" },
      },
      detectedDomains: [
        {
          name: "pi-plugin",
          description: "Pi plugin development",
          reason: "package.json pi manifest",
        },
      ],
    });
    const selector = new DomainSelector(
      recordingTheme,
      keybindings,
      buildDomainSelectorItems(config),
      vi.fn(),
    );
    selector.render(140);
    expect(calls).toEqual(
      expect.arrayContaining([
        { color: "success", text: "[x]" },
        { color: "muted", text: "🔒" },
        { color: "accent", text: "git" },
        { color: "muted", text: "pi-plugin" },
        { color: "muted", text: " (auto: package.json pi manifest)" },
      ]),
    );
    expect(calls).not.toContainEqual({ color: "accent", text: "pi-plugin" });
    expect(calls).not.toContainEqual({ color: "muted", text: "[x]" });

    calls.length = 0;
    selector.handleInput("down");
    selector.render(140);
    expect(calls).not.toContainEqual({ color: "accent", text: "pi-plugin" });
    expect(calls).toContainEqual({ color: "toolTitle", text: "git" });
    expect(calls).toContainEqual({ color: "muted", text: "pi-plugin" });
    expect(calls).toContainEqual({ color: "accent", text: "❯" });
  });
});
