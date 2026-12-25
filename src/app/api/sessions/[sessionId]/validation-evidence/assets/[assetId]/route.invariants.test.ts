import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ id: "55555555-5555-4555-8555-555555555555" }),
}));

import { GET } from "./route";

const sessionId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const assetId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const contents = Buffer.from("redacted command output\n");

type Effect = "none" | "temporary" | "permanent";
type Row = Record<string, unknown>;
type Lookup = { data: Row | null; error: { code: string } | null; status: number };
type Fault<Result> = { name: string; effect: Effect; result: () => Promise<Result> };

const row = (data: Row | null): Lookup => ({ data, error: null, status: 200 });
const refused = (status: number): Lookup => ({ data: null, error: { code: "X" }, status });

/** What the withholding lookup can answer, before and after the bytes are read. */
const lookups: Fault<Lookup>[] = [
  { name: "not withheld", effect: "none", result: async () => row(null) },
  { name: "expired", effect: "permanent", result: async () => row({ state: "expired" }) },
  { name: "redacted", effect: "permanent", result: async () => row({ state: "redacted" }) },
  { name: "lookup 401", effect: "permanent", result: async () => refused(401) },
  { name: "lookup 403", effect: "permanent", result: async () => refused(403) },
  { name: "lookup 500", effect: "temporary", result: async () => refused(500) },
  { name: "lookup 503", effect: "temporary", result: async () => refused(503) },
  {
    name: "lookup network failure",
    effect: "temporary",
    result: () => Promise.reject(new TypeError("fetch failed")),
  },
];

type StoredObject = {
  data: ReadableStream<Uint8Array> | null;
  error: { status?: number; statusCode?: string } | null;
};
const stream = (bytes: Uint8Array): StoredObject => ({
  data: new Blob([new Uint8Array(bytes)]).stream(),
  error: null,
});
const storageError = (error: StoredObject["error"]): StoredObject => ({ data: null, error });

/** What Storage can answer for the bytes. */
const objects: Fault<StoredObject>[] = [
  { name: "exact bytes", effect: "none", result: async () => stream(contents) },
  {
    name: "different bytes",
    effect: "permanent",
    result: async () => stream(Buffer.from("x".repeat(contents.length))),
  },
  { name: "short bytes", effect: "permanent", result: async () => stream(contents.subarray(1)) },
  {
    name: "object missing",
    effect: "permanent",
    result: async () => storageError({ status: 404 }),
  },
  { name: "object 403", effect: "permanent", result: async () => storageError({ status: 403 }) },
  { name: "storage 500", effect: "temporary", result: async () => storageError({ status: 500 }) },
  { name: "storage 503", effect: "temporary", result: async () => storageError({ status: 503 }) },
  {
    name: "storage network failure",
    effect: "temporary",
    result: () => Promise.reject(new TypeError("fetch failed")),
  },
  {
    name: "connection lost while reading",
    effect: "temporary",
    result: async () => ({
      data: new ReadableStream<Uint8Array>({
        pull: (controller) => controller.error(new TypeError("terminated")),
      }),
      error: null,
    }),
  },
];

const scenarios = lookups.flatMap((before) =>
  objects.flatMap((object) => lookups.map((after) => ({ before, object, after }))),
);

function client({ before, object, after }: (typeof scenarios)[number]) {
  let lookupsMade = 0;
  const rows: Record<string, Row> = {
    sessions: { id: sessionId, workspace_id: workspaceId, archived_at: null },
    workspace_members: { id: "member-1", role: "member" },
    session_validation_assets: {
      id: assetId,
      run_id: runId,
      storage_path: `${workspaceId}/${runId}/${assetId}`,
      sha256: createHash("sha256").update(contents).digest("hex"),
      content_type: "text/plain",
      size_bytes: contents.length,
    },
  };
  return {
    from(table: string) {
      const query = {
        select: () => query,
        eq: () => query,
        abortSignal: () => query,
        maybeSingle: () => {
          if (table === "session_validation_asset_withholdings") {
            lookupsMade += 1;
            return (lookupsMade === 1 ? before : after).result();
          }
          return Promise.resolve(row(rows[table] ?? null));
        },
      };
      return query;
    },
    storage: { from: () => ({ download: () => ({ asStream: object.result }) }) },
  };
}

afterEach(() => vi.clearAllMocks());

describe("GET validation evidence asset", () => {
  // Fix: 1c52a740 (#928)
  it("answers 503 exactly when a temporary failure withheld the asset, and 409 when the asset itself is ineligible", async () => {
    const wrong: string[] = [];
    for (const scenario of scenarios) {
      const { before, object, after } = scenario;
      mocked.createSupabaseServerClient.mockResolvedValue(client(scenario));
      const response = await GET(new Request("https://wallie.test/evidence"), {
        params: Promise.resolve({ sessionId, assetId }),
      });
      // The first step that fails decides. A missing or refused object asks the
      // withholding table why before its own reason counts.
      const asksWhy = object.name === "object missing" || object.name === "object 403";
      const steps = asksWhy ? [before, after, object] : [before, object, after];
      const effect = steps.find((step) => step.effect !== "none")?.effect;
      const expected = effect === "temporary" ? 503 : effect === "permanent" ? 409 : 200;
      if (response.status !== expected) {
        wrong.push(
          `${before.name} / ${object.name} / ${after.name}: got ${response.status}, expected ${expected}`,
        );
      }
    }
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);
  });
});
