import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ id: "55555555-5555-4555-8555-555555555555" }),
}));

import { GET as getScreenshot } from "./browser-assets/[assetId]/route";
import { GET as getVideo } from "./browser-videos/[assetId]/route";
import { GET as getVisualProof } from "./visual-proofs/[assetId]/route";

const sessionId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const assetId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const contents = Buffer.from("recorded bytes");

type Row = Record<string, unknown>;
type Answer<Data> = { data: Data | null; error: object | null };

const media = [
  {
    name: "browser-assets",
    GET: getScreenshot,
    asset: { content_type: "image/png", storage_path: `browser/${assetId}.png` },
  },
  {
    name: "browser-videos",
    GET: getVideo,
    asset: {
      capture_completed_at: "2026-12-01T00:00:01.000Z",
      capture_started_at: "2026-12-01T00:00:00.000Z",
      content_type: "video/webm",
      duration_ms: 1000,
      frame_offsets_ms: [0, 500],
      height_px: 540,
      storage_path: `browser/${assetId}.webm`,
      width_px: 960,
    },
  },
  {
    name: "visual-proofs",
    GET: getVisualProof,
    asset: {
      content_type: "image/png",
      height_px: 540,
      storage_path: `visual-proofs/${assetId}.png`,
      width_px: 960,
    },
  },
];

/** What the withholding lookup can answer, before and after the bytes are read. */
const lookups: { name: string; status?: number; answer: Answer<Row> }[] = [
  { name: "not withheld", answer: { data: null, error: null } },
  { name: "expired", status: 410, answer: { data: { state: "expired" }, error: null } },
  { name: "lookup failed", status: 503, answer: { data: null, error: { code: "57014" } } },
];

/** What Storage can answer for the bytes. */
const objects: { name: string; status?: number; answer: () => Answer<ReadableStream> }[] = [
  { name: "exact bytes", answer: () => ({ data: new Blob([contents]).stream(), error: null }) },
  {
    name: "short bytes",
    status: 409,
    answer: () => ({ data: new Blob([contents.subarray(1)]).stream(), error: null }),
  },
  { name: "object missing", status: 409, answer: () => ({ data: null, error: { status: 404 } }) },
  { name: "object refused", status: 409, answer: () => ({ data: null, error: { status: 403 } }) },
  { name: "storage 500", status: 503, answer: () => ({ data: null, error: { status: 500 } }) },
  {
    name: "connection lost while reading",
    status: 503,
    answer: () => ({
      data: new ReadableStream({ pull: (controller) => controller.error(new Error("terminated")) }),
      error: null,
    }),
  },
];

function client(read: (table: string) => Answer<Row>, object?: () => Answer<ReadableStream>) {
  return {
    from(table: string) {
      const query = {
        abortSignal: () => query,
        eq: () => query,
        maybeSingle: async () => read(table),
        select: () => query,
      };
      return query;
    },
    storage: { from: () => ({ download: () => ({ asStream: async () => object?.() }) }) },
  };
}

afterEach(() => vi.clearAllMocks());

describe("GET private validation media", () => {
  it.each(media)(
    "$name answers 503 exactly when a temporary failure withheld the asset",
    async ({ GET, asset }) => {
      const rows: Record<string, Row> = {
        sessions: { id: sessionId, workspace_id: workspaceId, archived_at: null },
        workspace_members: { id: "member-1", role: "member" },
      };
      const stored = {
        ...asset,
        id: assetId,
        run_id: runId,
        session_id: sessionId,
        sha256: createHash("sha256").update(contents).digest("hex"),
        size_bytes: contents.length,
        storage_path: `${workspaceId}/${runId}/${asset.storage_path}`,
        workspace_id: workspaceId,
      };
      mocked.createSupabaseServerClient.mockResolvedValue(
        client((table) => ({ data: rows[table] ?? stored, error: null })),
      );

      const wrong: string[] = [];
      for (const before of lookups) {
        for (const object of objects) {
          for (const after of lookups) {
            const answers = [before.answer, after.answer];
            mocked.createSupabaseAdminClient.mockReturnValue(
              client(() => answers.shift()!, object.answer),
            );
            const response = await GET(new Request("https://wallie.test/evidence"), {
              params: Promise.resolve({ sessionId, assetId }),
            });
            const expected = before.status ?? after.status ?? object.status ?? 200;
            if (response.status !== expected) {
              wrong.push(
                `${before.name} / ${object.name} / ${after.name}: got ${response.status}, expected ${expected}`,
              );
            }
          }
        }
      }
      expect(wrong).toEqual([]);
    },
  );
});
