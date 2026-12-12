import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  use: {
    ...base.use,
    launchOptions: existsSync("/usr/bin/chromium") ? { executablePath: "/usr/bin/chromium" } : {},
  },
});
