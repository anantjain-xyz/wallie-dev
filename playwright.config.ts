import { defineConfig, devices } from "@playwright/test";

export const port = process.env.PLAYWRIGHT_PORT ?? "3100";
export const host = process.env.PLAYWRIGHT_HOST ?? "localhost";
export const localAppUrl = `http://${host}:${port}`;
// Isolated fixtures can run without a full production build or a seeded database.
const serverScript = process.env.PLAYWRIGHT_DEV_SERVER === "1" ? "dev" : "start";

export default defineConfig({
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  reporter: "list",
  testDir: "./e2e",
  testIgnore: ["**/navigation-bench.benchmark.spec.ts"],
  timeout: 45_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: localAppUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `pnpm ${serverScript} --hostname ${host} --port ${port}`,
    env: {
      ...process.env,
      // Fixture routes require an explicit preview deployment on a production server.
      WALLIE_DEPLOY_ENV: process.env.WALLIE_DEPLOY_ENV?.trim() || "preview",
      NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL ?? localAppUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "playwright-local-key",
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
    },
    reuseExistingServer: false,
    timeout: 30_000,
    url: localAppUrl,
  },
  workers: 1,
});
