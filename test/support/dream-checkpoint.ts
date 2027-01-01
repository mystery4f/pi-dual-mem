/**
 * Seed a durable dream runtime document for integration tests. Uses the real
 * pi-durable harness and JSONL store so readDurableDreamCheckpoint sees the
 * checkpoint exactly as a dream run would leave it.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { type DreamCheckpoint, normalizeCheckpoint } from "../../src/dream-journal.js";
import { type DreamRunMode, dreamModeStorageKey } from "../../src/dream-mode.js";
import { encodeProjectKey } from "../../src/project-key.js";

export async function seedDreamCheckpoint(
  dataDir: string,
  projectKey: string,
  mode: DreamRunMode,
  patch: Partial<DreamCheckpoint> = {},
): Promise<void> {
  const durable = await import("@earendil-works/pi-durable");
  const jsonl = await import("@earendil-works/pi-durable/storage/jsonl/node");
  const chord = await import("@earendil-works/chord/context");
  const context = chord.BACKGROUND_CONTEXT;
  type RuntimeDocShape = JsonObject & {
    projects: Record<string, number>;
    checkpoints: Record<string, string>;
    journal: Record<string, string>;
  };
  const directory = join(dataDir, "dream-durable", encodeProjectKey(projectKey));
  const storage = await jsonl.openNodeJsonlStorage(directory, context);
  const models = {
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: () => [],
    getModel: () => undefined,
    getModelsOfType: () => [],
    getModelOfType: () => undefined,
    getAllModels: () => [],
    refresh: async () => ({}),
    checkAuth: async () => undefined,
    getAvailable: () => [],
    getAvailableOfType: () => [],
    getAllAvailable: () => [],
    getAuth: () => undefined,
    login: async () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    logout: async () => undefined,
    stream: () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    complete: async () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    streamSimple: () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    completeSimple: async () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    streamDeferred: () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    fetchDeferred: async () => undefined,
    cancelDeferred: async () => undefined,
    generateImages: async () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
    classify: async () => {
      throw new Error("models are not used while seeding a checkpoint");
    },
  };
  const harness = await durable.Harness.open(
    storage,
    { models: models as never, registry: durable.createRegistry() },
    context,
  );
  try {
    const docToken = durable.defineDoc<RuntimeDocShape>({
      kind: "pi-dual-mem.dream-runtime",
      version: 1,
      scope: "session",
      initial: () => ({ projects: {}, checkpoints: {}, journal: {} }),
      checkpointWhen: () => false,
    });
    const checkpoint = {
      ...normalizeCheckpoint(undefined, projectKey),
      ...patch,
      updatedAt: "2026-12-17T00:00:00.000Z",
    };
    await harness.commit(async (tx) => {
      const document = await tx.doc(docToken);
      document.checkpoints[dreamModeStorageKey(projectKey, mode)] = JSON.stringify(checkpoint);
    }, context);
  } finally {
    await harness.close(context);
  }
}
