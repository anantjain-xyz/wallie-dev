import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: vi.fn() }));

import { parseBotNoteDeleted, readBotNotes } from "./bot-memory.server";

const botId = "b0760000-0000-4000-8000-000000000001";

function fakeClient(tables: Record<string, unknown[] | null>) {
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "limit"]) builder[method] = () => builder;
    builder.maybeSingle = async () => ({ data: tables[table]?.[0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve({ data: tables[table], error: null });
    return builder;
  });
  return { from } as never;
}

describe("readBotNotes", () => {
  it("skips a body the notes rules would refuse", async () => {
    const result = await readBotNotes(
      fakeClient({
        bots: [{ id: botId }],
        bot_notes: [
          { id: "n1", body: "Fine", created_at: "2026-12-20T10:00:00+00:00" },
          { id: "n2", body: "two\nlines", created_at: "2026-12-20T09:00:00+00:00" },
        ],
      }),
      botId,
    );
    expect(result).toEqual({
      notes: [{ id: "n1", text: "Fine", savedAt: "2026-12-20T10:00:00+00:00" }],
      limit: 30,
    });
  });

  it("returns null when RLS hides the bot", async () => {
    await expect(readBotNotes(fakeClient({ bots: [], bot_notes: [] }), botId)).resolves.toBeNull();
  });
});

describe("parseBotNoteDeleted", () => {
  it("refuses shapes delete_bot_note never answers", () => {
    expect(parseBotNoteDeleted(null)).toBeNull();
    expect(parseBotNoteDeleted({ status: "forgotten" })).toBeNull();
    expect(parseBotNoteDeleted({ status: "deleted" })).toBeNull();
    expect(parseBotNoteDeleted({ status: "not_found" })).toEqual({
      status: "not_found",
      message: null,
    });
  });
});
