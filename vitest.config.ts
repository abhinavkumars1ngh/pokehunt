import { defineConfig } from "vitest/config";
import { loadEnvFile } from "node:process";
loadEnvFile(".env.test");
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
