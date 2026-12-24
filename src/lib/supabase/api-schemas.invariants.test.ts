import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSupabaseAdminClient } from "./admin";
import { createSupabaseBrowserClient } from "./browser";

const url = "http://supabase.test";

/** `schemas` of the `[api]` section: every schema the Supabase API serves. */
function readExposedSchemas(): string[] {
  const config = readFileSync(join(process.cwd(), "supabase/config.toml"), "utf8");
  const api = config.split(/^\[api\]$/m)[1]?.split(/^\[/m)[0] ?? "";
  const list = /^schemas\s*=\s*\[([^\]]*)\]/m.exec(api)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
}

/** The schema a client names in its request when the caller does not choose one. */
async function readDefaultSchemas(): Promise<(string | null)[]> {
  const requested: (string | null)[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requested.push(new Request(input, init).headers.get("Accept-Profile"));
    return Response.json([]);
  });
  const admin = createSupabaseAdminClient({
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable",
    NEXT_PUBLIC_SUPABASE_URL: url,
    SUPABASE_SECRET_KEY: "secret",
  });
  const browser = createSupabaseBrowserClient({ publishableKey: "publishable", url });
  for (const client of [admin, browser]) await client.from("sessions").select("id");
  expect(requested).toHaveLength(2);
  return requested;
}

/** Schemas chosen in code. A choice that is not a string literal is returned as its source text. */
function readChosenSchemas(): string[] {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: process.cwd(), encoding: "utf8" })
    .split("\0")
    .filter((file) => /\.(?:[cm]?[jt]sx?|swift)$/.test(file) && !/\.test\.\w+$/.test(file))
    .filter((file) => !file.endsWith("/database.types.ts"));
  expect(files).toContain("src/lib/supabase/admin.ts");
  return files.flatMap((file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    const choices = [
      ...source.matchAll(/\.schema\(\s*([^)]*?)\s*\)/g),
      ...source.matchAll(/\bdb\s*:\s*\{[^}]*?\bschema\s*:\s*([^,}]+?)\s*[,}]/g),
    ].map((match) => /^(["'`])(\w+)\1$/.exec(match[1]!)?.[2] ?? `${file}: ${match[1]}`);
    return source.includes("/graphql/v1") ? [...choices, "graphql_public"] : choices;
  });
}

describe("schemas exposed by the API", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Fix: f82b8390 (#128)
  it("serves exactly the schemas that the repository's Supabase clients query", async () => {
    const queried = new Set([...(await readDefaultSchemas()), ...readChosenSchemas()]);
    expect(readExposedSchemas().sort()).toEqual([...queried].sort());
  });
});
