import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting } from "@/lib/rate-limit";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.getSupabaseUserOrNull }));

import { POST } from "./route";

const BOT_ID = "57400000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "57400000-0000-4000-8000-000000000002";
const OWNER_ID = "57400000-0000-4000-8000-000000000003";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const params = (botId = BOT_ID) => ({ params: Promise.resolve({ botId }) });

function upload(file: File | null) {
  const form = new FormData();
  if (file) form.append("file", file);
  return new Request(`https://wallie.test/api/bots/${BOT_ID}/images`, {
    body: form,
    method: "POST",
  });
}

function rlsBot(bot: unknown) {
  const query = {
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: bot, error: null }),
    select: vi.fn().mockReturnThis(),
  };
  mocked.createSupabaseServerClient.mockResolvedValue({ from: vi.fn().mockReturnValue(query) });
}

function admin() {
  const insert = vi.fn().mockResolvedValue({ error: null });
  const uploadObject = vi.fn().mockResolvedValue({ error: null });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const client = {
    from: vi.fn().mockReturnValue({ insert }),
    storage: { from: vi.fn().mockReturnValue({ remove, upload: uploadObject }) },
  };
  mocked.createSupabaseAdminClient.mockReturnValue(client);
  return { client, insert, remove, uploadObject };
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
  rlsBot({ id: BOT_ID, workspace_id: WORKSPACE_ID, owner_member_id: OWNER_ID, status: "active" });
});

describe("POST bot image", () => {
  it("stores a checked PNG under the bot's prefix and inserts a ready row that expires", async () => {
    const { insert, uploadObject } = admin();
    const response = await POST(
      upload(new File([PNG], "shot.png", { type: "image/png" })),
      params(),
    );
    expect(response.status).toBe(201);
    const { image } = (await response.json()) as { image: { id: string } };
    expect(image).toEqual({
      id: expect.any(String),
      fileName: "shot.png",
      contentType: "image/png",
      sizeBytes: PNG.length,
    });
    const path = `${WORKSPACE_ID}/${BOT_ID}/${image.id}.png`;
    expect(uploadObject).toHaveBeenCalledWith(path, expect.any(Buffer), {
      contentType: "image/png",
      upsert: false,
    });
    const row = insert.mock.calls[0]![0] as Record<string, unknown>;
    expect(row).toMatchObject({
      id: image.id,
      bot_id: BOT_ID,
      workspace_id: WORKSPACE_ID,
      owner_member_id: OWNER_ID,
      status: "ready",
      storage_path: path,
    });
    const expires = Date.parse(row.expires_at as string) - Date.now();
    expect(expires).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(expires).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it("refuses a file whose bytes are not the declared image type, uploading nothing", async () => {
    const { uploadObject } = admin();
    const response = await POST(
      upload(new File([new Uint8Array([1, 2, 3, 4])], "fake.png", { type: "image/png" })),
      params(),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(
      "The file contents do not match the selected image type.",
    );
    expect(uploadObject).not.toHaveBeenCalled();
  });

  it("refuses other types and images over 4 MB", async () => {
    admin();
    const gif = await POST(upload(new File([PNG], "a.gif", { type: "image/gif" })), params());
    expect(gif.status).toBe(400);
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    big.set(PNG);
    const large = await POST(upload(new File([big], "big.png", { type: "image/png" })), params());
    expect([400, 413]).toContain(large.status);
  });

  it("answers 404 for another member's bot before touching storage, 401 when signed out", async () => {
    rlsBot(null);
    expect(
      (await POST(upload(new File([PNG], "a.png", { type: "image/png" })), params())).status,
    ).toBe(404);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    expect((await POST(upload(null), params("nope"))).status).toBe(404);
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);
    expect((await POST(upload(null), params())).status).toBe(401);
  });

  it("refuses an archived bot", async () => {
    rlsBot({
      id: BOT_ID,
      workspace_id: WORKSPACE_ID,
      owner_member_id: OWNER_ID,
      status: "archived",
    });
    expect(
      (await POST(upload(new File([PNG], "a.png", { type: "image/png" })), params())).status,
    ).toBe(409);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("removes the stored object when the row cannot be inserted", async () => {
    const { insert, remove } = admin();
    insert.mockResolvedValue({ error: { message: "nope" } });
    const response = await POST(upload(new File([PNG], "a.png", { type: "image/png" })), params());
    expect(response.status).toBe(500);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
