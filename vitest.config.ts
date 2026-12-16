import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Tests build their own app with a test config; nothing reads .env
    env: { NODE_ENV: "test" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/server.ts"], // process wiring; covered by the smoke test
      thresholds: { lines: 90, functions: 90, branches: 80, statements: 90 },
    },
  },
});
