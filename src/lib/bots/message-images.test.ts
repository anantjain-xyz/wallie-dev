import { describe, expect, it, vi } from "vitest";

import type { BotLogMessage } from "./contracts";
import { answeredMemberMessages, loadAnsweredImageParts } from "./message-images";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const BOT = "57700000-0000-4000-8000-000000000001";
const img = (n: number) => `57700000-0000-4000-8000-00000000010${n}`;
const msgId = (n: number) => `57700000-0000-4000-8000-00000000020${n}`;

const row = (
  sequence: number,
  author: BotLogMessage["author"],
  images: number[] = [],
): BotLogMessage => ({
  id: msgId(sequence),
  sequence,
  author,
  kind: "message",
  body_md: `m${sequence}`,
  payload: images.length
    ? {
        images: images.map((n) => ({
          id: img(n),
          fileName: `${n}.png`,
          contentType: "image/png",
          sizeBytes: PNG.length,
        })),
      }
    : {},
  turn_id: null,
});

function admin(stored: Array<{ id: string; message_id: string }>, bytes = PNG) {
  const query = {
    abortSignal: vi.fn().mockResolvedValue({
      data: stored.map((item) => ({
        ...item,
        content_type: "image/png",
        storage_path: `w/${BOT}/${item.id}.png`,
      })),
      error: null,
    }),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
  };
  const download = vi.fn().mockResolvedValue({ data: new Blob([bytes]), error: null });
  const client = {
    from: vi.fn().mockReturnValue(query),
    storage: { from: vi.fn().mockReturnValue({ download }) },
  };
  return { client: client as never, download, query };
}

describe("answered member images", () => {
  it("are the member messages after the newest bot message", () => {
    const rows = [row(1, "user", [1]), row(2, "bot"), row(3, "user", [2]), row(4, "user")];
    expect(answeredMemberMessages(rows).map((item) => item.sequence)).toEqual([3, 4]);
  });

  it("load as data URLs for the answered message only, scoped to the bot", async () => {
    const rows = [row(1, "user", [1]), row(2, "bot"), row(3, "user", [2])];
    const { client, download, query } = admin([{ id: img(2), message_id: msgId(3) }]);
    const parts = await loadAnsweredImageParts(client, BOT, rows, new AbortController().signal);
    expect(query.eq).toHaveBeenCalledWith("bot_id", BOT);
    expect(query.eq).toHaveBeenCalledWith("status", "attached");
    expect(query.in).toHaveBeenCalledWith("id", [img(2)]);
    expect(download).toHaveBeenCalledTimes(1);
    expect([...parts.keys()]).toEqual([3]);
    expect(parts.get(3)).toEqual([
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` },
      },
    ]);
  });

  it("leave a message to its placeholders when its bytes fail the type check", async () => {
    const { client } = admin([{ id: img(1), message_id: msgId(1) }], new Uint8Array([1, 2, 3]));
    const parts = await loadAnsweredImageParts(
      client,
      BOT,
      [row(1, "user", [1])],
      new AbortController().signal,
    );
    expect(parts.size).toBe(0);
  });

  it("leave a message to its placeholders when a row is attached to another message", async () => {
    const { client, download } = admin([{ id: img(1), message_id: msgId(9) }]);
    const parts = await loadAnsweredImageParts(
      client,
      BOT,
      [row(1, "user", [1])],
      new AbortController().signal,
    );
    expect(parts.size).toBe(0);
    expect(download).not.toHaveBeenCalled();
  });

  it("read nothing when no answered message has images", async () => {
    const { client } = admin([]);
    const parts = await loadAnsweredImageParts(
      client,
      BOT,
      [row(1, "user", [1]), row(2, "bot"), row(3, "user")],
      new AbortController().signal,
    );
    expect(parts.size).toBe(0);
    expect((client as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });
});
