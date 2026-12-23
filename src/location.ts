/**
 * `scope` + optional `domain` collapse to one memory location: "global", or a
 * domain ("self" when omitted). Shared by the tool files so every tool names
 * libraries the same way.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { MemoryLocation } from "./domain-stores.js";

export function resolveLocation(params: {
  scope?: "global" | "domain" | "profile";
  domain?: string;
}): MemoryLocation {
  if (params.scope === "profile") return "profile";
  if (params.scope === "global") return "global";
  const domain = params.domain?.trim() ?? "";
  return domain === "" || domain === "self" ? "self" : domain;
}
