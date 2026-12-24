import type {
  EntryRenderer,
  ExtensionAPI,
  ExtensionContext,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";

export interface CapturedEntry {
  customType: string;
  data?: unknown;
}

export interface FakePi {
  api: ExtensionAPI;
  tools: Map<string, ToolDefinition>;
  commands: Map<string, unknown>;
  entryRenderers: Map<string, EntryRenderer>;
  entries: CapturedEntry[];
  settings: Record<string, unknown>;
  emit(event: string, payload: unknown, ctx?: ExtensionContext): Promise<unknown[]>;
  /** Mark the fake runtime as bound after factory loading. */
  markReady(): void;
}

export interface FakePiOptions {
  activeTools?: string[];
  /** Throw action-method errors while the extension factory runs, like pi's loader. */
  strictFactory?: boolean;
}

export function createFakePi(
  settings: Record<string, unknown> = {},
  options: FakePiOptions = {},
): FakePi {
  const activeTools = [...(options.activeTools ?? [])];
  let ready = options.strictFactory !== true;
  const requireReady = (): void => {
    if (!ready) {
      throw new Error(
        "Extension runtime not initialized. Action methods cannot be called during extension loading.",
      );
    }
  };
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, unknown>();
  const entries: CapturedEntry[] = [];
  const entryRenderers = new Map<string, EntryRenderer>();
  const handlers = new Map<string, Array<(event: never, ctx: never) => unknown>>();

  const api = {
    on(event: string, handler: (event: never, ctx: never) => unknown) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand(name: string, options: unknown) {
      commands.set(name, options);
    },
    registerEntryRenderer(customType: string, renderer: EntryRenderer) {
      entryRenderers.set(customType, renderer);
    },
    appendEntry(customType: string, data?: unknown) {
      requireReady();
      entries.push({ customType, data });
    },
    getSettings() {
      requireReady();
      return settings;
    },
    getActiveTools() {
      requireReady();
      return [...activeTools];
    },
  } as unknown as ExtensionAPI;

  return {
    api,
    tools,
    commands,
    entryRenderers,
    entries,
    settings,
    markReady() {
      ready = true;
    },
    async emit(event, payload, ctx) {
      const list = handlers.get(event) ?? [];
      const results: unknown[] = [];
      for (const handler of list) {
        const result = await handler(payload as never, ctx as never);
        applyFrozenPrompt(payload, result);
        results.push(result);
      }
      return results;
    },
  };
}

/** Mirror pi's runner: a returned systemPrompt becomes forceSystemPrompt. */
function applyFrozenPrompt(payload: unknown, result: unknown): void {
  if (typeof result !== "object" || result === null || !("systemPrompt" in result)) return;
  const systemPrompt = (result as { systemPrompt?: unknown }).systemPrompt;
  if (typeof systemPrompt !== "string") return;
  if (typeof payload !== "object" || payload === null) return;
  const options = (payload as { systemPromptOptions?: { forceSystemPrompt?: string } })
    .systemPromptOptions;
  if (options !== undefined) options.forceSystemPrompt = systemPrompt;
}
export interface FakeTheme {
  fg(color: string, text: string): string;
  bg(color: string, text: string): string;
  bold(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  strikethrough(text: string): string;
}

export interface FakeWidgetComponent {
  render(width: number): readonly string[];
  invalidate(): void;
  handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
}

export interface FakeTui {
  requestRender(): void;
}

export type FakeWidgetContent =
  | string[]
  | ((tui: FakeTui, theme: FakeTheme) => FakeWidgetComponent & { dispose?(): void })
  | undefined;

export function createMouseEvent(overrides: Partial<TuiMouseEvent> = {}): TuiMouseEvent {
  return {
    type: "click",
    button: "left",
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    width: 120,
    height: 1,
    shift: false,
    alt: false,
    ctrl: false,
    ...overrides,
  };
}
const DEFAULT_WIDGET_WIDTH = 120;

export interface FakeKeybindings {
  matches(data: string, binding: string): boolean;
}

export interface FakeUi {
  readonly notifications: Array<{ message: string; type?: "info" | "warning" | "error" }>;
  readonly statuses: Map<string, string | undefined>;
  readonly widgets: Map<string, string[] | undefined>;
  readonly widgetComponents: Map<string, FakeWidgetComponent | undefined>;
  readonly widgetRenderRequests: number;
  readonly customComponents: unknown[];
  readonly customOptions: unknown[];
  readonly confirmPrompts: Array<{ title: string; message: string }>;
  confirm(title: string, message: string): Promise<boolean>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
  setStatus(key: string, text: string | undefined): void;
  setWidget(key: string, content: FakeWidgetContent, options?: { placement?: string }): void;
  custom<T>(
    factory: (
      tui: unknown,
      theme: FakeTheme,
      keybindings: FakeKeybindings,
      done: (result: T) => void,
    ) => unknown,
    options?: unknown,
  ): Promise<T>;
}

export type FakeContext = ExtensionToolContext & { readonly testUi: FakeUi };

export interface FakeContextOptions {
  sessionId?: string;
  cwd?: string;
  branch?: unknown[];
  confirmResponses?: readonly boolean[];
  hasUI?: boolean;
}

export function createFakeContext(options: FakeContextOptions = {}): FakeContext {
  const sessionId = options.sessionId ?? "session-1";
  const branch = options.branch ?? [];
  const notifications: Array<{ message: string; type?: "info" | "warning" | "error" }> = [];
  const confirmResponses = [...(options.confirmResponses ?? [])];
  const confirmPrompts: Array<{ title: string; message: string }> = [];
  const statuses = new Map<string, string | undefined>();
  const widgets = new Map<string, string[] | undefined>();
  const widgetComponents = new Map<string, FakeWidgetComponent | undefined>();
  const customComponents: unknown[] = [];
  const customOptions: unknown[] = [];
  let widgetRenderRequests = 0;
  const fakeTui: FakeTui = {
    requestRender: () => {
      widgetRenderRequests += 1;
    },
  };
  const fakeTheme: FakeTheme = {
    fg: (_color, text) => text,
    bg: (_color, text) => text,
    bold: (text) => text,
    italic: (text) => text,
    underline: (text) => text,
    strikethrough: (text) => text,
  };
  const keybindings: Record<string, readonly string[]> = {
    "tui.select.up": ["up", "\x1b[A"],
    "tui.select.down": ["down", "\x1b[B"],
    "tui.select.confirm": ["enter", "\r", "\n"],
    "tui.select.cancel": ["escape", "\x1b", "\x03"],
  };
  const fakeKeybindings: FakeKeybindings = {
    matches: (data, binding) => (keybindings[binding] ?? []).includes(data),
  };
  const testUi: FakeUi = {
    notifications,
    confirmPrompts,
    statuses,
    widgets,
    widgetComponents,
    get widgetRenderRequests() {
      return widgetRenderRequests;
    },
    confirm(title, message) {
      confirmPrompts.push({ title, message });
      return Promise.resolve(confirmResponses.shift() ?? false);
    },
    notify(message, type) {
      notifications.push({ message, type });
    },
    setStatus(key, text) {
      statuses.set(key, text);
    },
    setWidget(key, content) {
      if (typeof content === "function") {
        const component = content(fakeTui, fakeTheme);
        widgetComponents.set(key, component);
        widgets.set(key, [...component.render(DEFAULT_WIDGET_WIDTH)]);
        return;
      }
      widgetComponents.delete(key);
      widgets.set(key, content);
    },
    customComponents,
    customOptions,
    custom<T>(
      factory: (
        tui: unknown,
        theme: FakeTheme,
        keybindings: FakeKeybindings,
        done: (result: T) => void,
      ) => unknown,
      options?: unknown,
    ): Promise<T> {
      customOptions.push(options);
      return new Promise<T>((resolve, reject) => {
        try {
          const component = factory(undefined, fakeTheme, fakeKeybindings, (result) =>
            resolve(result),
          );
          if (
            component !== null &&
            typeof component === "object" &&
            typeof (component as { then?: unknown }).then === "function"
          ) {
            Promise.resolve(component).then((resolved) => {
              customComponents.push(resolved);
            }, reject);
          } else {
            customComponents.push(component);
          }
        } catch (error) {
          reject(error);
        }
      });
    },
  };
  return {
    hasUI: options.hasUI ?? true,
    cwd: options.cwd ?? process.cwd(),
    ui: testUi,
    testUi,
    sessionManager: {
      getSessionId: () => sessionId,
      getBranch: () => branch,
    },
    tools: {},
    executeTool: async () => {
      throw new Error("executeTool is not available in tests");
    },
  } as unknown as FakeContext;
}

export function createBeforeAgentStartEvent() {
  return {
    type: "before_agent_start" as const,
    messageType: "user" as const,
    prompt: "hello",
    systemPrompt: "BASE",
    // Mirrors pi: once a handler returns a systemPrompt it is frozen and sections are not rendered.
    systemPromptOptions: {
      sections: {} as Record<string, string>,
      forceSystemPrompt: undefined as string | undefined,
    },
  };
}
