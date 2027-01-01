/**
 * The dual-mem config panel schema: the repository's JSON Schema with the
 * shared settings editor annotations layered on top. Validators stay in the
 * runtime catalog so schema and runtime validation share one implementation.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFileSync } from "node:fs";
import {
  type JsonSchemaNode,
  readSettingsSchema,
  type SettingsSchema,
} from "@mystery4f/pi-settings";
import {
  validateDomainName,
  validateHostname,
  validateNonEmpty,
  validatePositiveInteger,
  validateTime,
} from "../config-catalog.js";

const SCHEMA_PATH = new URL("../../pi-dual-mem.schema.json", import.meta.url);

let cached: SettingsSchema | undefined;

/** Parsed schema for the config panel, cached after first read. */
export function dualMemSettingsSchema(): SettingsSchema {
  if (cached !== undefined) return cached;
  const raw = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as JsonSchemaNode;
  cached = readSettingsSchema(raw, {
    validators: {
      nonEmpty: validateNonEmpty,
      domainName: validateDomainName,
      hostname: validateHostname,
      time: validateTime,
      positiveInteger: validatePositiveInteger,
    },
  });
  return cached;
}
