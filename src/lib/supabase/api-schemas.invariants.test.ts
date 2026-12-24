import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { Constants } from "./database.types";

/** `schemas` of the `[api]` section: every schema PostgREST serves. */
function readExposedSchemas(): string[] {
  const config = readFileSync(join(process.cwd(), "supabase/config.toml"), "utf8");
  const api = config.split(/^\[api\]$/m)[1]?.split(/^\[/m)[0] ?? "";
  const list = /^schemas\s*=\s*\[([^\]]*)\]/m.exec(api)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
}

describe("schemas exposed by the API", () => {
  // Fix: f82b8390 (#128)
  it("serves only schemas the app has generated types for", () => {
    const exposed = readExposedSchemas();
    expect(exposed).not.toEqual([]);
    expect(exposed.filter((schema) => !Object.hasOwn(Constants, schema))).toEqual([]);
  });
});
