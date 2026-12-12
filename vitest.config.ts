/**
 * Vitest projects: `test/unit` holds pure logic over temp files, `test/integration`
 * drives the extension through a fake pi. `.tmp/` holds reference clones whose
 * suites must never run here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

const shared = {
  exclude: ["node_modules/**", "dist/**", ".tmp/**", ".pi/**"],
  passWithNoTests: true,
  testTimeout: 30000,
  hookTimeout: 30000,
  maxWorkers: Math.min(8, availableParallelism()),
};

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: "unit", include: ["test/unit/**/*.test.ts"] } },
      { test: { ...shared, name: "integration", include: ["test/integration/**/*.test.ts"] } },
    ],
  },
});
