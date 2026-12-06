import { defineConfig } from "playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  retries: 0,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
});
