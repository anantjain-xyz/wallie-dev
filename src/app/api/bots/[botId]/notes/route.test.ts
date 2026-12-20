import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET } from "./route";

type Result = { data: unknown; error: { code?: string } | null };

const mocks = vi.hoisted(() => ({
  bot: vi.fn<() => Result>(),
  notes: vi.fn<() => Result>(),
  calls: [] as Array<[string, string, unknown]>,
  user: vi.fn(),
}));

/** A chainable query builder that records filters and resolves per table. */
function query(table: string) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    builder[method] = (...args: unknown[]) => {
      mocks.calls.push([table, method, args]);
      return builder;
    };
  }
  builder.maybeSingle = async () => mocks.bot();
  builder.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(mocks.notes()).then(resolve, reject);
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: query, rpc: vi.fn() }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0740000-0000-4000-8000-000000000001";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const request = () => new Request(`https://wallie.test/api/bots/${botId}/notes`);
const rows = [
  {
    id: "b0740000-0000-4000-8000-000000000003",
    body: "Prefers short answers",
    created_at: "2026-12-20T10:00:00+00:00",
  },
  {
    id: "b0740000-0000-4000-8000-000000000002",
    body: "Works on billing",
    created_at: "2026-12-19T10:00:00+00:00",
  },
];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.calls.length = 0;
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.bot.mockReturnValue({ data: { id: botId }, error: null });
  mocks.notes.mockReturnValue({ data: rows, error: null });
});

describe("bot notes route", () => {
  it("returns the notes newest first through RLS", async () => {
    const response = await GET(request(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      notes: [
        { id: rows[0]!.id, text: "Prefers short answers", savedAt: rows[0]!.created_at },
        { id: rows[1]!.id, text: "Works on billing", savedAt: rows[1]!.created_at },
      ],
      limit: 30,
    });
    expect(mocks.calls).toContainEqual(["bot_notes", "eq", ["bot_id", botId]]);
    expect(mocks.calls).toContainEqual([
      "bot_notes",
      "order",
      ["created_at", { ascending: false }],
    ]);
    expect(mocks.calls).toContainEqual(["bot_notes", "limit", [30]]);
  });

  it("reads a bot the viewer cannot see as missing", async () => {
    mocks.bot.mockReturnValue({ data: null, error: null });
    mocks.notes.mockReturnValue({ data: [], error: null });
    const response = await GET(request(), params());
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: "not_found" });
  });

  it("refuses a malformed bot id before any read", async () => {
    const response = await GET(request(), params("nope"));
    expect(response.status).toBe(404);
    expect(mocks.user).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    const response = await GET(request(), params());
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("answers 500 when a read fails", async () => {
    mocks.notes.mockReturnValue({ data: null, error: { code: "XX000" } });
    const response = await GET(request(), params());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: "server" });
  });

  it("limits each signed-in user to the botNotes bucket", async () => {
    const { max } = RATE_LIMITS.botNotes;
    for (let index = 0; index < max; index++) {
      expect((await GET(request(), params())).status).toBe(200);
    }
    const limited = await GET(request(), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
