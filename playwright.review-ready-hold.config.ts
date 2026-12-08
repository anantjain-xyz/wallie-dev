import { defineConfig } from "@playwright/test";

import base from "./playwright.config";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 3117);
const localAppUrl = `http://127.0.0.1:${port}`;

export default defineConfig({
  ...base,
  testMatch: "settings-review-ready-hold.spec.ts",
  use: { ...base.use, baseURL: localAppUrl, serviceWorkers: "block" },
  webServer: {
    command: `pnpm dev --hostname 127.0.0.1 --port ${port}`,
    env: {
      NEXT_PUBLIC_APP_URL: localAppUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "playwright-local-key",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_TELEMETRY_DISABLED: "1",
      WALLIE_DEPLOY_ENV: "development",
    },
    timeout: 120_000,
    url: `${localAppUrl}/dev/settings?category=integrations`,
  },
});
