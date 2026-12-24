import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { readVerifiedPrivateObject } from "./private-object";

/** What Storage puts in the JSON body; undefined means that the body carries no code. */
const bodyCodes = [
  undefined,
  "404",
  "not_found",
  "NoSuchKey",
  "400",
  "409",
  "429",
  "500",
  "503",
  "InternalError",
  "SlowDown",
  "AccessDenied",
  "InvalidJWT",
];
const notFoundCodes = new Set<string | undefined>(["404", "not_found", "NoSuchKey"]);
const errorStatuses = Array.from({ length: 200 }, (_, index) => 400 + index);
const refusedStatuses = new Set([401, 403]);
const refusedCodes = new Set<string | undefined>(["AccessDenied", "InvalidJWT"]);

describe("private object failures", () => {
  // Fix: af7f094f (#645)
  it("reports an object as missing for every HTTP error status that carries a not-found code, except 401 and 403, and as inaccessible or unavailable for every other code", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const supabase = createClient<Database>("https://supabase.example", "test-key", {
      global: { fetch },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const wrong: string[] = [];
    for (const status of errorStatuses) {
      for (const statusCode of bodyCodes) {
        fetch.mockResolvedValueOnce(
          Response.json({ message: "Storage answered with an error", statusCode }, { status }),
        );
        const result = await readVerifiedPrivateObject({
          supabase,
          bucket: "session-validation-evidence",
          path: "owner/object",
          sizeBytes: 1,
          sha256: "0".repeat(64),
          signal: new AbortController().signal,
        });
        const missing =
          notFoundCodes.has(statusCode) || (status === 404 && statusCode === undefined);
        const expected =
          refusedStatuses.has(status) || refusedCodes.has(statusCode)
            ? "inaccessible"
            : missing
              ? "missing"
              : "unavailable";
        if (result.status !== expected) {
          wrong.push(`${status}/${statusCode}: ${result.status}, expected ${expected}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
