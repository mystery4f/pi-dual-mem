/**
 * The dream-view refresher watches the state file for a transcript directory.
 * It must find that file on every platform: the directory's last segment is
 * the encoded project key, so splitting the raw path on "/" only works on
 * POSIX and leaves a whole Windows path as the key.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dreamStatePath } from "../../src/commands/memory-dream.js";

describe("dreamStatePath", () => {
  it("maps a durable transcript directory to its state file", () => {
    const dataDir = join("/tmp", "dual-mem");
    const directory = join(dataDir, "dream-durable", "github.com__me__proj");
    expect(dreamStatePath(dataDir, directory)).toBe(
      join(dataDir, "dreams", "state", "github.com__me__proj.json"),
    );
  });

  it("keeps the encoded project key intact when it holds double underscores", () => {
    expect(dreamStatePath("data", "home__me__a__b")).toBe(
      join("data", "dreams", "state", "home__me__a__b.json"),
    );
  });
});
