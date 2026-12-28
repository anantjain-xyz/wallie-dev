import { afterEach, describe, expect, it, vi } from "vitest";

import { botImageUploadsFor } from "@/features/bots/bot-image-drafts";

afterEach(() => vi.unstubAllGlobals());

describe("botImageUploadsFor", () => {
  it.each([
    [409, { code: "archived", error: "This bot is archived." }, "This bot is archived."],
    [
      400,
      { code: "invalid_image", error: "The selected image is empty." },
      "The selected image is empty. Remove it to send.",
    ],
    [
      500,
      { code: "server", error: "Wallie could not store that image." },
      "Retry or remove it to send.",
    ],
  ])("says why a %i refused the upload", async (status, body, error) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(body, { status })),
    );
    expect(await botImageUploadsFor("bot-1").upload(new File(["x"], "shot.png"))).toEqual({
      ok: false,
      error,
    });
  });
});
