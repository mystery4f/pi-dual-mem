/**
 * Vitest projects: `test/unit` holds pure logic over temp files, `test/integration`
 * drives the extension through a fake pi. `.tmp/` holds reference clones whose
 * suites must never run here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { defineConfig } from "vitest/config";

const shared = {
  exclude: ["node_modules/**", "dist/**", ".tmp/**", ".pi/**"],
  passWithNoTests: true,
  testTimeout: 60_000,
  hookTimeout: 60_000,
};

export default defineConfig({
  test: {
    // Vitest reads maxWorkers from the root config; a value inside project
    // configs is ignored and leaves the default worker count free to starve
    // polling integration tests past their 30s timeouts on Windows. CI keeps two
    // workers there; every other host keeps four.
    maxWorkers: process.env.CI && process.platform === "win32" ? 2 : 4,
    projects: [
      { test: { ...shared, name: "unit", include: ["test/unit/**/*.test.ts"] } },
      { test: { ...shared, name: "integration", include: ["test/integration/**/*.test.ts"] } },
    ],
  },
});
