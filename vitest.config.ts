import { defineConfig } from "vitest/config";

/**
 * @description Vitest configuration for local unit and MCP, OAuth, and HITL integration test suites.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
