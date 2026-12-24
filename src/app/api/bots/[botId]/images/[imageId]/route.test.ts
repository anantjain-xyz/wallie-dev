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

import { DELETE, GET } from "./route";

const BOT_ID = "57500000-0000-4000-8000-000000000001";
const IMAGE_ID = "57500000-0000-4000-8000-000000000002";
const params = () => ({ params: Promise.resolve({ botId: BOT_ID, imageId: IMAGE_ID }) });
const row = (status: string) => ({
  id: IMAGE_ID,
  bot_id: BOT_ID,
  content_type: "image/png",
  original_filename: "shot.png",
  storage_path: `w/${BOT_ID}/${IMAGE_ID}.png`,
  status,
});

function rlsImage(image: unknown) {
  const query = {
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: image, error: null }),
    select: vi.fn().mockReturnThis(),
  };
  mocked.createSupabaseServerClient.mockResolvedValue({ from: vi.fn().mockReturnValue(query) });
  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
});

describe("GET bot image", () => {
  it("streams the owner's image with a fixed type, nosniff and private caching", async () => {
    const query = rlsImage(row("attached"));
    const download = vi.fn().mockResolvedValue({
      data: new Blob([new Uint8Array([1, 2, 3])]),
      error: null,
    });
    mocked.createSupabaseAdminClient.mockReturnValue({
      storage: { from: vi.fn().mockReturnValue({ download }) },
    });
    const response = await GET(new Request("https://wallie.test"), params());
    expect(response.status).toBe(200);
    expect(query.eq).toHaveBeenCalledWith("bot_id", BOT_ID);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toMatch(/^private/);
    expect(download).toHaveBeenCalledWith(`w/${BOT_ID}/${IMAGE_ID}.png`);
  });

  it("answers 404 when row level security hides the image (another member's bot), 401 signed out", async () => {
    rlsImage(null);
    expect((await GET(new Request("https://wallie.test"), params())).status).toBe(404);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);
    expect((await GET(new Request("https://wallie.test"), params())).status).toBe(401);
  });
});

describe("DELETE bot image", () => {
  it("leases and removes an unsent image", async () => {
    rlsImage(row("ready"));
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: IMAGE_ID }, error: null });
    const lease = {
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle,
      select: vi.fn().mockReturnThis(),
    };
    const deleteEq = vi.fn().mockResolvedValue({ error: null });
    const remove = vi.fn().mockResolvedValue({ error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: vi.fn().mockReturnValue({
        delete: vi.fn().mockReturnValue({ eq: deleteEq }),
        update: vi.fn().mockReturnValue(lease),
      }),
      storage: { from: vi.fn().mockReturnValue({ remove }) },
    });
    const response = await DELETE(new Request("https://wallie.test"), params());
    expect(response.status).toBe(204);
    expect(lease.eq).toHaveBeenCalledWith("status", "ready");
    expect(remove).toHaveBeenCalledWith([`w/${BOT_ID}/${IMAGE_ID}.png`]);
    expect(deleteEq).toHaveBeenCalledWith("id", IMAGE_ID);
  });

  it("keeps a sent image", async () => {
    rlsImage(row("attached"));
    expect((await DELETE(new Request("https://wallie.test"), params())).status).toBe(409);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });
});
