import { defineConfig } from "@playwright/test";
import { loadEnvFile } from "node:process";
loadEnvFile(".env.test");
export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  timeout: 90000,
  use: {
    baseURL: "http://localhost:3100",
    headless: true,
    channel: "chrome",
    trace: "retain-on-failure",
  },
  reporter: "list",
});
