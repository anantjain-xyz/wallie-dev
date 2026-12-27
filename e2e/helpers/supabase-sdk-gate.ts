import { readdirSync, readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

const chunks = ".next/static/chunks";

/** Holds the built Supabase client chunk until `release`, and records whether the page asked for it. */
export async function holdSupabaseSdk(page: Page) {
  const sdkChunks = new Set(
    readdirSync(chunks).filter(
      (file) =>
        file.endsWith(".js") && readFileSync(`${chunks}/${file}`, "utf8").includes("GoTrueClient"),
    ),
  );
  expect(sdkChunks.size).toBeGreaterThan(0);
  const gate = Promise.withResolvers<void>();
  let requested = false;
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    if (sdkChunks.has(new URL(route.request().url()).pathname.split("/").at(-1)!)) {
      requested = true;
      await gate.promise;
    }
    await route.continue();
  });
  return { release: gate.resolve, requested: () => requested };
}
