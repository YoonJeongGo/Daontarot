import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["src/test/native/**/*.native.ts"],
    environment: "node",
    maxWorkers: 1,
    hookTimeout: 30_000,
    testTimeout: 15_000,
  },
});
