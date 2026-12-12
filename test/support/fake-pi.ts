import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

export interface CapturedEntry {
  customType: string;
  data?: unknown;
}

export interface FakePi {
  api: ExtensionAPI;
  tools: Map<string, ToolDefinition>;
  commands: Map<string, unknown>;
  entries: CapturedEntry[];
  settings: Record<string, unknown>;
  emit(event: string, payload: unknown, ctx?: ExtensionContext): Promise<unknown[]>;
}

export function createFakePi(settings: Record<string, unknown> = {}): FakePi {
  const tools = new Map<string, ToolDefinition>();
  const commands = new Map<string, unknown>();
  const entries: CapturedEntry[] = [];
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
    appendEntry(customType: string, data?: unknown) {
      entries.push({ customType, data });
    },
    getSettings() {
      return settings;
    },
  } as unknown as ExtensionAPI;

  return {
    api,
    tools,
    commands,
    entries,
    settings,
    async emit(event, payload, ctx) {
      const list = handlers.get(event) ?? [];
      const results: unknown[] = [];
      for (const handler of list) {
        results.push(await handler(payload as never, ctx as never));
      }
      return results;
    },
  };
}

export interface FakeContextOptions {
  sessionId?: string;
  cwd?: string;
  branch?: unknown[];
}

export function createFakeContext(options: FakeContextOptions = {}): ExtensionToolContext {
  const sessionId = options.sessionId ?? "session-1";
  const branch = options.branch ?? [];
  return {
    cwd: options.cwd ?? process.cwd(),
    sessionManager: {
      getSessionId: () => sessionId,
      getBranch: () => branch,
    },
    tools: {},
    executeTool: async () => {
      throw new Error("executeTool is not available in tests");
    },
  } as unknown as ExtensionToolContext;
}

export function createBeforeAgentStartEvent() {
  return {
    type: "before_agent_start" as const,
    messageType: "user" as const,
    prompt: "hello",
    systemPrompt: "BASE",
    systemPromptOptions: { sections: {} as Record<string, string> },
  };
}
