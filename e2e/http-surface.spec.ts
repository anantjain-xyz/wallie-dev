import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { expect, test, type APIRequestContext } from "@playwright/test";

// Pins what every route answers to a signed-out caller: the status, plus the redirect target or the
// start of the error body. A route missing from the golden file does not fail, so new routes need no
// update; a recorded route that disappears or answers differently does.
// Routes that read a form are keyed `METHOD+form` and get a form body. 5xx answers are not recorded:
// they mean the server lacks a setting (GitHub, Slack), so a configured checkout answers differently.
// Record with `WALLIE_RECORD_HTTP_SURFACE=1` against a production build.
const GOLDEN = resolve("e2e/fixtures/http-surface.json");
const APP = resolve("src/app");
const ID = "00000000-0000-4000-8000-000000000000";

function discover(): string[] {
  return (readdirSync(APP, { recursive: true }) as string[])
    .filter((file) => /(^|\/)(route|page)\.tsx?$/.test(file) && !file.startsWith("dev/"))
    .flatMap((file) => {
      const path = `/${file}`
        .replace(/\/(route|page)\.tsx?$/, "")
        .replace(/\/\([^/]+\)/g, "")
        .replace(/\/\[\[\.\.\.[^\]]+\]\]/g, "")
        .replace(/\[[^\]]+\]/g, ID);
      const source = readFileSync(join(APP, file), "utf8");
      const methods = file.includes("page.ts")
        ? ["GET"]
        : ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((method) =>
            new RegExp(`export [^;=(]*\\b${method}\\b`).test(source),
          );
      const form = source.includes("request.formData()") ? "+form" : "";
      return methods.map((method) => `${method}${method === "GET" ? "" : form} ${path || "/"}`);
    })
    .sort();
}

async function answer(request: APIRequestContext, key: string): Promise<string> {
  const [verb, path] = key.split(" ") as [string, string];
  const [method, form] = verb.split("+");
  const response = await request.fetch(path, {
    method,
    maxRedirects: 0,
    ...(method === "GET" ? {} : form ? { form: {} } : { data: {} }),
  });
  const type = response.headers()["content-type"] ?? "";
  const detail =
    response.headers().location?.replace(/^https?:\/\/[^/]+/, "") ??
    (type.includes("json") && !response.ok() ? (await response.text()).slice(0, 160) : type);
  return `${response.status()} ${detail}`.trim();
}

test("every recorded route answers a signed-out caller as before", async ({ request }) => {
  test.setTimeout(180_000);
  const record = process.env.WALLIE_RECORD_HTTP_SURFACE === "1";
  const golden = record ? {} : (JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, string>);
  const keys = record ? discover() : Object.keys(golden);
  const actual: Record<string, string> = {};
  for (let index = 0; index < keys.length; index += 8) {
    const batch = keys.slice(index, index + 8);
    const answers = await Promise.all(batch.map((key) => answer(request, key)));
    batch.forEach((key, offset) => (actual[key] = answers[offset]!));
  }
  if (!record) return expect(actual).toEqual(golden);
  const stable = Object.entries(actual).filter(([, answered]) => !answered.startsWith("5"));
  writeFileSync(GOLDEN, `${JSON.stringify(Object.fromEntries(stable), null, 2)}\n`);
});
