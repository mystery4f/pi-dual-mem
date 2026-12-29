/**
 * Thin pi registration adapter for the dream toolbox: the descriptor table in
 * tool-catalog.ts supplies every name, description, schema and handler.
 * Investigation, proposal, validation and finishing behavior lives in src/dream/.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { Extension, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { DREAM_LIGHT_TOOL_DEFINITIONS, DREAM_TOOL_DEFINITIONS } from "./dream/tool-catalog.js";
import type { DreamToolRunState, DreamToolState } from "./dream/tool-state.js";
import { resolveDreamToolInvocation } from "./dream/tool-state.js";
import { textResult } from "./dream/tool-support.js";
import { DreamToolbox } from "./dream/toolbox.js";
import type { DreamRunMode } from "./dream-mode.js";

const UNAVAILABLE_DREAM_TOOL_MESSAGE = "Dream tools are unavailable outside an active dream run.";

function withInput(
  state: DreamToolState,
  invoke: (
    toolbox: DreamToolbox,
    run: DreamToolRunState,
    args: Record<string, unknown>,
  ) => Promise<ToolExecutionResult>,
): ToolRegistration["execute"] {
  return async (args: Record<string, unknown>) => {
    const active = resolveDreamToolInvocation(state);
    if (active === undefined) {
      return textResult(UNAVAILABLE_DREAM_TOOL_MESSAGE, true);
    }
    const toolbox = new DreamToolbox(
      state.proposals === undefined
        ? { input: active.input }
        : { input: active.input, proposals: state.proposals },
    );
    return invoke(toolbox, active.run, args);
  };
}

/** Build the dream tool extension (read-only investigation and pending-only proposal tools). */
export function createDreamToolExtension(
  state: DreamToolState,
  options: { readonly mode?: DreamRunMode } = {},
): {
  extension: Extension;
  tools: ToolRegistration[];
} {
  const definitions =
    options.mode === "light" ? DREAM_LIGHT_TOOL_DEFINITIONS : DREAM_TOOL_DEFINITIONS;
  const tools: ToolRegistration[] = definitions.map((descriptor) => ({
    name: descriptor.name,
    description: descriptor.description,
    parameters: descriptor.parameters,
    execute: withInput(state, descriptor.invoke),
  }));
  return {
    extension: { name: "pi-dual-mem-dream", tools },
    tools,
  };
}
