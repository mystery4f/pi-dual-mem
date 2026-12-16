/**
 * Multi-select list for session-level shared-domain activation. `SettingsList`
 * only cycles single values, so this component keeps its own checkbox state and
 * renders in the same bordered card style as the memory tool cards.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { DualMemConfig } from "../config.js";

export interface DomainSelectorItem {
  readonly name: string;
  readonly description: string;
  readonly detected: boolean;
  readonly reason?: string;
  readonly selected: boolean;
}

export interface DomainSelectorKeybindings {
  matches(data: string, binding: string): boolean;
}

export function buildDomainSelectorItems(
  config: DualMemConfig,
  selectedDomains?: readonly string[],
): DomainSelectorItem[] {
  const detectedByName = new Map(config.detectedDomains.map((domain) => [domain.name, domain]));
  const detectedSet = new Set(detectedByName.keys());
  const current = new Set(selectedDomains ?? config.activeDomains);
  const ordered: string[] = [];
  const add = (name: string): void => {
    if (!ordered.includes(name)) ordered.push(name);
  };
  for (const name of config.activeDomains) {
    if (!detectedSet.has(name)) add(name);
  }
  for (const name of Object.keys(config.domainDefinitions)) {
    if (!detectedSet.has(name)) add(name);
  }
  for (const domain of config.detectedDomains) add(domain.name);

  const items: DomainSelectorItem[] = [];
  for (const name of ordered) {
    const definition = config.domainDefinitions[name];
    const detected = detectedByName.get(name);
    if (definition === undefined && detected === undefined) continue;
    items.push({
      name,
      description: definition?.description ?? "",
      detected: detected !== undefined,
      ...(detected === undefined ? {} : { reason: detected.reason }),
      selected: detected !== undefined ? true : current.has(name),
    });
  }
  return items;
}

export class DomainSelector implements Component {
  capturesViewportInput = true;
  private readonly itemsState: readonly DomainSelectorItem[];
  private readonly checked: boolean[];
  private cursorIndex = 0;
  private finished = false;

  constructor(
    private readonly theme: Theme,
    private readonly keybindings: DomainSelectorKeybindings,
    items: readonly DomainSelectorItem[],
    private readonly done: (result: readonly string[] | null) => void,
  ) {
    this.itemsState = items.map((item) => ({
      ...item,
      selected: item.detected ? true : item.selected,
    }));
    this.checked = this.itemsState.map((item) => item.selected);
  }

  get items(): readonly DomainSelectorItem[] {
    return this.itemsState;
  }

  get cursor(): number {
    return this.cursorIndex;
  }

  selectedNames(): readonly string[] {
    return this.itemsState.filter((_item, index) => this.checked[index]).map((item) => item.name);
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (this.finished) return;
    const count = this.itemsState.length;
    if (count === 0) {
      if (this.keybindings.matches(data, "tui.select.cancel")) this.finish(null);
      else if (this.keybindings.matches(data, "tui.select.confirm")) this.finish([]);
      return;
    }
    if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.finish(null);
      return;
    }
    if (this.keybindings.matches(data, "tui.select.up")) {
      this.cursorIndex = (this.cursorIndex - 1 + count) % count;
      return;
    }
    if (this.keybindings.matches(data, "tui.select.down")) {
      this.cursorIndex = (this.cursorIndex + 1) % count;
      return;
    }
    if (data === " ") {
      this.toggle();
      return;
    }
    if (this.keybindings.matches(data, "tui.select.confirm")) {
      this.finish(this.selectedNames());
    }
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(20, Math.floor(width));
    const border = (text: string): string => this.theme.fg("border", text);
    const title = this.theme.fg("toolTitle", "Session domains");
    const titleWidth = Math.max(1, safeWidth - 6);
    const fittedTitle = truncateToWidth(title, titleWidth, "…", false);
    const filler = "─".repeat(Math.max(1, safeWidth - 5 - visibleWidth(fittedTitle)));
    const lines: string[] = [`${border("╭─ ")}${fittedTitle}${border(` ${filler}╮`)}`];

    const contentWidth = Math.max(1, safeWidth - 4);
    const body: string[] = [
      this.theme.fg(
        "muted",
        "Checked domains are active for this session. Detected domains stay checked and locked.",
      ),
    ];
    if (this.itemsState.length === 0) {
      body.push(this.theme.fg("muted", "No shared domains are defined."));
    } else {
      this.itemsState.forEach((item, index) => {
        const focused = index === this.cursorIndex;
        const cursor = focused ? this.theme.fg("accent", "❯") : " ";
        const checkbox = item.detected
          ? this.theme.fg("muted", "🔒")
          : this.checked[index]
            ? this.theme.fg("success", "[x]")
            : this.theme.fg("muted", "[ ]");
        const name = this.theme.fg(
          item.detected ? "muted" : focused ? "accent" : "toolTitle",
          item.name,
        );
        const description =
          item.description === "" ? "" : this.theme.fg("muted", ` — ${item.description}`);
        const locked = item.detected
          ? this.theme.fg("muted", ` (auto: ${item.reason ?? "detected"})`)
          : "";
        body.push(`${cursor} ${checkbox} ${name}${description}${locked}`);
      });
    }
    body.push(this.theme.fg("muted", "Space toggle · Enter save · Esc cancel"));

    for (const line of body) {
      for (const wrapped of this.wrapLine(line, contentWidth)) {
        lines.push(`${border("│")} ${this.pad(wrapped, contentWidth)} ${border("│")}`);
      }
    }
    lines.push(border(`╰${"─".repeat(safeWidth - 2)}╯`));
    return lines;
  }

  private toggle(): void {
    const item = this.itemsState[this.cursorIndex];
    if (item === undefined || item.detected) return;
    this.checked[this.cursorIndex] = !this.checked[this.cursorIndex];
  }

  private finish(result: readonly string[] | null): void {
    if (this.finished) return;
    this.finished = true;
    this.done(result);
  }

  private wrapLine(line: string, width: number): string[] {
    if (line === "") return [""];
    return wrapTextWithAnsi(line, width).map((part) => truncateToWidth(part, width, "…", false));
  }

  private pad(text: string, width: number): string {
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }
}
