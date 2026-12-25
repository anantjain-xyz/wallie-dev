import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";
import {
  browserScreenshotPath,
  browserVideoPath,
  readPrivateBrowserScreenshot,
  readPrivateBrowserVideo,
} from "@/lib/validation-evidence/browser-assets";

const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const assetId = "55555555-5555-4555-8555-555555555555";

type Withheld = { from: "before the read" | "during the download"; state: "expired" | "erased" };

// Serves the stored file and the withholding row, which can appear while the file downloads.
function storageWith(bytes: Uint8Array<ArrayBuffer>, withheld: Withheld | null) {
  let recorded = withheld?.from === "before the read";
  const downloads: string[] = [];
  const client = createClient<Database>("https://evidence.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const { pathname } = new URL(String(input));
        if (pathname.startsWith("/storage/")) {
          downloads.push(pathname);
          if (withheld) recorded = true;
          return new Response(bytes);
        }
        if (pathname.endsWith("/session_browser_asset_withholdings")) {
          return Response.json(recorded ? [{ state: withheld?.state }] : []);
        }
        if (pathname.endsWith("/session_browser_verification_assets")) {
          return Response.json([{ id: assetId }]);
        }
        throw new Error(`Unexpected request for ${pathname}`);
      },
    },
  });
  return { client, downloads };
}

const withholding = fc.option(
  fc.record<Withheld>({
    from: fc.constantFrom("before the read", "during the download"),
    state: fc.constantFrom("expired", "erased"),
  }),
  { freq: 4 },
);

describe("private browser evidence", () => {
  // Fix: 07380d9f (#697)
  it("returns a screenshot or recording only if it is not withheld when the download ends, and never downloads a withheld one", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 1, maxLength: 64 }),
        withholding,
        fc.boolean(),
        fc.boolean(),
        async (contents, withheld, isVideo, hasViewer) => {
          const bytes = Uint8Array.from(contents);
          const { client, downloads } = storageWith(bytes, withheld);
          const read = isVideo ? readPrivateBrowserVideo : readPrivateBrowserScreenshot;
          const result = await read({
            supabase: client,
            ...(hasViewer ? { viewer: client } : {}),
            workspaceId,
            sessionId,
            runId,
            asset: {
              id: assetId,
              workspace_id: workspaceId,
              session_id: sessionId,
              run_id: runId,
              storage_path: (isVideo ? browserVideoPath : browserScreenshotPath)(
                workspaceId,
                runId,
                assetId,
              ),
              sha256: createHash("sha256").update(bytes).digest("hex"),
              content_type: isVideo ? "video/webm" : "image/png",
              size_bytes: bytes.byteLength,
              duration_ms: 500,
              width_px: 2,
              height_px: 2,
              frame_offsets_ms: [0],
              capture_started_at: "2026-11-19T00:00:00Z",
              capture_completed_at: "2026-11-19T00:00:01Z",
            },
          });
          expect(result).toEqual(
            withheld
              ? { status: "withheld", availability: withheld.state }
              : { status: "available", bytes },
          );
          expect(downloads).toHaveLength(withheld?.from === "before the read" ? 0 : 1);
        },
      ),
    );
  });
});
