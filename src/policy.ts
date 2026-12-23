/**
 * Write policy per library: `global` writes follow the `global` key, every
 * domain write (the project's own domain and shared domains alike) follows the
 * `domain` key. Kept in one place so the three write tools cannot drift apart.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { WritePolicy, WritePolicyConfig } from "./config.js";
import type { MemoryLocation } from "./domain-stores.js";

export function writePolicyFor(
  config: WritePolicyConfig | undefined,
  location: MemoryLocation,
): WritePolicy {
  if (config === undefined) return "auto";
  if (location === "profile") return config.profile;
  return location === "global" ? config.global : config.domain;
}

/** The scope key a pending confirmation and a change record carry. */
export function policyScopeFor(location: MemoryLocation): "global" | "profile" | "domain" {
  if (location === "profile") return "profile";
  return location === "global" ? "global" : "domain";
}
