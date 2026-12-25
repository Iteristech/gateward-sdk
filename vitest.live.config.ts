import { defineConfig } from "vitest/config";

/** `pnpm test:live`: against a Core running on this machine, never in CI. */
export default defineConfig({
  test: {
    include: ["test/live/**/*.live.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
