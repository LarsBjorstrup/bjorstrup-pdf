import { defineConfig } from "playwright/test";
export default defineConfig({ testDir: "tests/shots", workers: 1, timeout: 180_000, retries: 0, reporter: [["list"]] });
