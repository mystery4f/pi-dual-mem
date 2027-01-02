/**
 * Dual-mem compatibility layer over the shared schema-driven settings editor.
 * Field metadata lives in `pi-dual-mem.schema.json`; page state, validation
 * dispatch, mutations and save/close transitions come from
 * `@mystery4f/pi-settings`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { isSettingCollection, type SettingNode } from "@mystery4f/pi-settings";
import {
  type EditorEditView,
  type EditorFinishResult,
  type EditorKeybindings,
  type EditorPage,
  type EditorSaveResult,
  type EditorSnapshot,
  type EditorStatus,
  SettingsEditorModel,
} from "@mystery4f/pi-settings/ui";
import { dualMemSettingsSchema } from "../config-schema.js";
import type { ConfigFieldValidator } from "../config-validators.js";
import type { MemoryResult } from "../store.js";
export type ConfigPanelKind = "text" | "integer" | "boolean" | "enum" | "optional-enum" | "open";
export type ConfigPanelPage =
  | "definitions"
  | "detectors"
  | "defaults"
  | "active"
  | "aliases"
  | "model"
  | "semantic";
export interface ConfigPanelKeybindings extends EditorKeybindings {}

export interface ConfigPanelSaveResult extends EditorSaveResult {}

export interface ConfigPanelResult extends EditorFinishResult {}

export interface ConfigPanelModelOptions {
  readonly document: Record<string, unknown>;
  readonly keybindings: ConfigPanelKeybindings;
  readonly save: (
    document: Record<string, unknown>,
  ) => Promise<MemoryResult<ConfigPanelSaveResult>>;
  readonly done: (result: ConfigPanelResult) => void;
  readonly requestRender?: () => void;
}

export interface RootField {
  readonly group: string;
  readonly path: string;
  readonly label: string;
  readonly kind: ConfigPanelKind;
  readonly options?: readonly string[];
  readonly optional?: boolean;
  readonly fallback?: unknown;
  readonly page?: ConfigPanelPage;
  readonly validate?: ConfigFieldValidator;
}

export const ALL_GROUP = "All";

function rootField(node: SettingNode): RootField {
  const group = dualMemSettingsSchema().groups.find((entry) => entry.id === node.group);
  const base = {
    group: group?.title ?? node.group,
    path: node.key,
    label: node.label,
  };
  if (isSettingCollection(node)) {
    const page: ConfigPanelPage | undefined =
      node.key === "domains.defaults"
        ? "defaults"
        : node.key === "domains.active"
          ? "active"
          : node.key === "domains.definitions"
            ? "definitions"
            : node.key === "domains.detectors"
              ? "detectors"
              : node.key === "dream.model"
                ? "model"
                : node.key === "semantic.provider"
                  ? "semantic"
                  : node.key === "project.aliases"
                    ? "aliases"
                    : undefined;
    return {
      ...base,
      kind: "open",
      optional: node.optional,
      ...(page !== undefined ? { page } : {}),
    };
  }
  const kind: ConfigPanelKind =
    node.control === "number"
      ? "integer"
      : node.control === "toggle"
        ? "boolean"
        : node.control === "enum"
          ? node.optional === true
            ? "optional-enum"
            : "enum"
          : "text";
  return {
    ...base,
    kind,
    ...(node.values !== undefined
      ? {
          options:
            node.optional === true && node.control === "enum"
              ? ["unset", ...node.values.map((value) => String(value))]
              : node.values.map((value) => String(value)),
        }
      : {}),
    ...(node.optional !== undefined ? { optional: node.optional } : {}),
    ...(node.default !== undefined ? { fallback: node.default } : {}),
    ...(node.validate !== undefined ? { validate: node.validate } : {}),
  };
}

/** Root fields in display order. */
export const ROOT_FIELDS: readonly RootField[] = dualMemSettingsSchema().entries.map(rootField);

export const ROOT_GROUP_TABS: readonly string[] = [
  ALL_GROUP,
  ...dualMemSettingsSchema().groups.map((group) => group.title),
];

/** Root fields shown on a group tab; zero means the All tab. */
export function rootFieldsForTab(tab: number): readonly RootField[] {
  const active = ROOT_GROUP_TABS[tab] ?? ROOT_GROUP_TABS[0] ?? ALL_GROUP;
  return active === ALL_GROUP ? ROOT_FIELDS : ROOT_FIELDS.filter((field) => field.group === active);
}

/** Label of a root group tab, falling back to the first tab. */
export function activeRootTabLabel(tab: number): string {
  return ROOT_GROUP_TABS[tab] ?? ROOT_GROUP_TABS[0] ?? ALL_GROUP;
}

export type ConfigPage = EditorPage;

export type ConfigPanelEditView = EditorEditView;

export type ConfigPanelStatus = EditorStatus;

export type ConfigPanelSnapshot = EditorSnapshot;

export class ConfigPanelModel extends SettingsEditorModel {
  constructor(options: ConfigPanelModelOptions) {
    super({
      saveErrorPrefix: "Could not save config: ",
      document: options.document,
      schema: dualMemSettingsSchema(),
      keybindings: options.keybindings,
      save: options.save,
      done: options.done,
      requestRender: options.requestRender,
    });
  }
}
