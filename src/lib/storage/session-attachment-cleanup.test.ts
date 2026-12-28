import { describe, expect, it, vi, type Mock } from "vitest";

import { cleanupExpiredSessionAttachments } from "./session-attachment-cleanup";

function makeDeleteBuilder(error: { message: string } | null = null) {
  return {
    delete: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      is: vi.fn().mockResolvedValue({ error }),
    }),
  };
}

/** A client whose claim RPC returns one row per path, with the given metadata table and remover. */
function adminWith(table: object, remove: Mock, paths: string[]) {
  const data = paths.map((storage_path, index) => ({
    delete_claimed_at: "2026-08-09T12:00:00.000Z",
    id: `attachment-${index + 1}`,
    storage_path,
  }));
  return {
    from: vi.fn().mockReturnValue(table),
    rpc: vi.fn().mockResolvedValue({ data, error: null }),
    storage: { from: vi.fn().mockReturnValue({ remove }) },
  };
}

describe("cleanupExpiredSessionAttachments", () => {
  it("claims rows before removing their private objects and metadata", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const table = makeDeleteBuilder();
    const admin = adminWith(table, remove, ["workspace/one.png", "workspace/two.png"]);

    await expect(cleanupExpiredSessionAttachments(admin as never)).resolves.toEqual({
      claimed: 2,
      deleted: 2,
      failed: 0,
    });
    expect(admin.rpc).toHaveBeenCalledWith("claim_expired_session_attachments");
    expect(remove).toHaveBeenCalledWith(["workspace/one.png", "workspace/two.png"]);
    expect(table.delete).toHaveBeenCalledOnce();
  });

  it("restores claims for retry when storage deletion fails", async () => {
    const remove = vi.fn().mockResolvedValue({ error: { message: "storage down" } });
    const restore = {
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      is: vi.fn().mockResolvedValue({ error: null }),
    };
    const update = vi.fn().mockReturnValue(restore);
    const admin = adminWith({ update }, remove, ["workspace/one.png"]);

    await expect(cleanupExpiredSessionAttachments(admin as never)).resolves.toEqual({
      claimed: 1,
      deleted: 0,
      failed: 1,
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        delete_claimed_at: null,
        status: "ready",
        expires_at: expect.any(String),
      }),
    );
  });

  it("keeps the deletion lease when metadata deletion fails after storage succeeds", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const table = makeDeleteBuilder({ message: "database down" });
    const update = vi.fn();
    const admin = adminWith({ ...table, update }, remove, ["workspace/one.png"]);

    await expect(cleanupExpiredSessionAttachments(admin as never)).resolves.toEqual({
      claimed: 1,
      deleted: 0,
      failed: 1,
    });
    expect(remove).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });
});
