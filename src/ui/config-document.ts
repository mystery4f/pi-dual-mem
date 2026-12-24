/**
 * Pure document edits for the config panel. These helpers mutate the draft
 * document in place (the panel and its callers keep the same object identity)
 * and carry no panel state, rendering or key handling, so every list, map,
 * detector and nested-object edit can be unit-tested directly.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { DREAM_THINKING_LEVELS } from "../config-catalog.js";
import { DETECTOR_OS_VALUES, type DetectorOs } from "../domain-detector.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getPath(document: Record<string, unknown>, path: string): unknown {
  let current: unknown = document;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

export function setPath(document: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = document;
  for (const part of parts.slice(0, -1)) {
    if (!isRecord(current[part])) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  const last = parts.at(-1);
  if (last !== undefined) current[last] = value;
}

export function deletePath(document: Record<string, unknown>, path: string): void {
  const parts = path.split(".");
  let current: unknown = document;
  for (const part of parts.slice(0, -1)) {
    if (!isRecord(current)) return;
    current = current[part];
  }
  if (isRecord(current)) {
    const last = parts.at(-1);
    if (last !== undefined) delete current[last];
  }
}

export function displayScalar(value: unknown): string {
  if (value === undefined) return "(unset)";
  if (value === null) return "null";
  if (typeof value === "string") return value === "" ? '""' : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function listRaw(document: Record<string, unknown>, path: string): unknown[] {
  const raw = getPath(document, path);
  return Array.isArray(raw) ? raw : [];
}

export function listItems(document: Record<string, unknown>, path: string): string[] {
  return listRaw(document, path).map((entry) =>
    typeof entry === "string" ? entry : displayScalar(entry),
  );
}

export function writeList(
  document: Record<string, unknown>,
  path: string,
  items: unknown[],
  removeWhenEmpty: boolean,
): void {
  if (items.length === 0 && removeWhenEmpty) deletePath(document, path);
  else setPath(document, path, items);
}

export function addListItem(
  document: Record<string, unknown>,
  path: string,
  value: unknown,
  removeWhenEmpty: boolean,
): void {
  writeList(document, path, [...listRaw(document, path), value], removeWhenEmpty);
}

export function setListItem(
  document: Record<string, unknown>,
  path: string,
  index: number,
  value: unknown,
  removeWhenEmpty: boolean,
): void {
  const next = [...listRaw(document, path)];
  next[index] = value;
  writeList(document, path, next, removeWhenEmpty);
}

export function deleteListItem(
  document: Record<string, unknown>,
  path: string,
  index: number,
  removeWhenEmpty: boolean,
): void {
  const next = [...listRaw(document, path)];
  if (index < 0 || index >= next.length) return;
  next.splice(index, 1);
  writeList(document, path, next, removeWhenEmpty);
}

export function mapEntries(
  document: Record<string, unknown>,
  path: string,
): Array<[string, unknown]> {
  const raw = getPath(document, path);
  return isRecord(raw) ? Object.entries(raw) : [];
}

export function writeMapEntries(
  document: Record<string, unknown>,
  path: string,
  entries: Array<[string, unknown]>,
): void {
  const next: Record<string, unknown> = {};
  for (const [key, value] of entries) next[key] = value;
  setPath(document, path, next);
}

export function addMapEntry(
  document: Record<string, unknown>,
  path: string,
  key: string,
  value: unknown,
): void {
  writeMapEntries(document, path, [...mapEntries(document, path), [key, value]]);
}

export function setMapEntryValue(
  document: Record<string, unknown>,
  path: string,
  index: number,
  value: unknown,
): void {
  const entries = mapEntries(document, path);
  const entry = entries[index];
  if (entry === undefined) return;
  const [key] = entry;
  const next = [...entries];
  next[index] = [key, value];
  writeMapEntries(document, path, next);
}

export function renameMapEntry(
  document: Record<string, unknown>,
  path: string,
  index: number,
  newKey: string,
): void {
  const entries = mapEntries(document, path);
  const entry = entries[index];
  if (entry === undefined) return;
  const [oldKey] = entry;
  if (newKey === oldKey) return;
  const next = entries.map(([key, value]) =>
    key === oldKey ? ([newKey, value] as [string, unknown]) : ([key, value] as [string, unknown]),
  );
  writeMapEntries(document, path, next);
}

export function deleteMapEntry(
  document: Record<string, unknown>,
  path: string,
  index: number,
): void {
  const entries = mapEntries(document, path);
  if (index < 0 || index >= entries.length) return;
  writeMapEntries(
    document,
    path,
    entries.filter((_entry, current) => current !== index),
  );
}

export function detectorEntries(document: Record<string, unknown>): Array<[string, unknown]> {
  const raw = getPath(document, "domains.detectors");
  return isRecord(raw) ? Object.entries(raw) : [];
}

export function addDetector(document: Record<string, unknown>, name: string): void {
  const map = isRecord(getPath(document, "domains.detectors"))
    ? { ...(getPath(document, "domains.detectors") as Record<string, unknown>) }
    : {};
  map[name] = { description: "" };
  setPath(document, "domains.detectors", map);
}

export function deleteDetector(document: Record<string, unknown>, name: string): void {
  const next: Record<string, unknown> = {};
  for (const [key, value] of detectorEntries(document)) {
    if (key === name) continue;
    next[key] = value;
  }
  setPath(document, "domains.detectors", next);
}

export function detectorRule(
  document: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  const raw = getPath(document, `domains.detectors.${name}`);
  return isRecord(raw) ? raw : {};
}

export function setDetectorField(
  document: Record<string, unknown>,
  name: string,
  key: string,
  value: unknown,
): void {
  const mapRaw = getPath(document, "domains.detectors");
  const map = isRecord(mapRaw) ? { ...mapRaw } : {};
  const rawRule = map[name];
  const rule = isRecord(rawRule) ? { ...rawRule } : {};
  if (value === undefined) delete rule[key];
  else rule[key] = value;
  map[name] = rule;
  setPath(document, "domains.detectors", map);
}

export function detectorOs(document: Record<string, unknown>, name: string): DetectorOs[] {
  const raw = detectorRule(document, name).os;
  if (!Array.isArray(raw)) return [];
  const selected = raw.filter(
    (entry): entry is DetectorOs =>
      typeof entry === "string" && (DETECTOR_OS_VALUES as readonly string[]).includes(entry),
  );
  return DETECTOR_OS_VALUES.filter((os) => selected.includes(os));
}

export function detectorHostnames(document: Record<string, unknown>, name: string): string[] {
  const raw = detectorRule(document, name).hostname;
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (typeof entry === "string" ? entry : displayScalar(entry)));
}

export function toggleDetectorOs(
  document: Record<string, unknown>,
  name: string,
  os: DetectorOs,
): void {
  const current = detectorOs(document, name);
  const next = current.includes(os) ? current.filter((entry) => entry !== os) : [...current, os];
  const ordered = DETECTOR_OS_VALUES.filter((entry) => next.includes(entry));
  setDetectorField(document, name, "os", ordered.length === 0 ? undefined : ordered);
}

export function dreamModel(document: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = getPath(document, "dream.model");
  return isRecord(raw) ? raw : undefined;
}

export function setModelField(
  document: Record<string, unknown>,
  key: "provider" | "id",
  value: string,
): void {
  const model = { ...(dreamModel(document) ?? {}) };
  model[key] = value;
  setPath(document, "dream.model", model);
}

/** Advance `dream.model.thinking` through unset and the thinking levels; false when no model exists. */
export function cycleDreamThinking(document: Record<string, unknown>): boolean {
  const currentModel = dreamModel(document);
  if (currentModel === undefined) return false;
  const options: readonly string[] = ["unset", ...DREAM_THINKING_LEVELS];
  const first = options[0];
  if (first === undefined) return true;
  const raw = currentModel.thinking;
  const current = typeof raw === "string" && options.includes(raw) ? raw : "unset";
  const next = options[(options.indexOf(current) + 1) % options.length] ?? first;
  const model = { ...currentModel };
  if (next === "unset") delete model.thinking;
  else model.thinking = next;
  setPath(document, "dream.model", model);
  return true;
}

export function semanticProvider(
  document: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const raw = getPath(document, "semantic.provider");
  return isRecord(raw) ? raw : undefined;
}

export function setSemanticCommand(document: Record<string, unknown>, command: string): void {
  const provider = { ...(semanticProvider(document) ?? {}) };
  provider.command = command;
  setPath(document, "semantic.provider", provider);
}
