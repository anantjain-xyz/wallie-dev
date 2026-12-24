import { describe, expect, it, vi } from "vitest";

import { cleanupExpiredBotMessageImages } from "./bot-message-image-cleanup";

function admin(claimed: Array<{ id: string; storage_path: string; delete_claimed_at: string }>) {
  const deleteChain = {
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    is: vi.fn().mockResolvedValue({ error: null }),
  };
  const remove = vi.fn().mockResolvedValue({ error: null });
  const client = {
    from: vi.fn().mockReturnValue({ delete: vi.fn().mockReturnValue(deleteChain) }),
    rpc: vi.fn().mockResolvedValue({ data: claimed, error: null }),
    storage: { from: vi.fn().mockReturnValue({ remove }) },
  };
  return { client, deleteChain, remove };
}

describe("cleanupExpiredBotMessageImages", () => {
  it("removes the objects of expired unsent images, then their rows", async () => {
    const at = "2026-12-23T00:00:00.000Z";
    const { client, deleteChain, remove } = admin([
      { id: "a", storage_path: "w/b/a.png", delete_claimed_at: at },
      { id: "b", storage_path: "w/b/b.png", delete_claimed_at: at },
    ]);
    const result = await cleanupExpiredBotMessageImages(client as never);
    expect(client.rpc).toHaveBeenCalledWith("claim_expired_bot_message_images", { max_count: 100 });
    expect(client.storage.from).toHaveBeenCalledWith("bot-message-images");
    expect(remove).toHaveBeenCalledWith(["w/b/a.png", "w/b/b.png"]);
    expect(deleteChain.in).toHaveBeenCalledWith("id", ["a", "b"]);
    expect(deleteChain.is).toHaveBeenCalledWith("message_id", null);
    expect(result).toEqual({ claimed: 2, deleted: 2, failed: 0 });
  });

  it("does nothing when nothing expired", async () => {
    const { client, remove } = admin([]);
    expect(await cleanupExpiredBotMessageImages(client as never)).toEqual({
      claimed: 0,
      deleted: 0,
      failed: 0,
    });
    expect(remove).not.toHaveBeenCalled();
  });
});
