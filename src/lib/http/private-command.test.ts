import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readPrivateCommand } from "./private-command";

const schema = z.strictObject({ action: z.literal("run") });
const messages = { tooLarge: "Too large.", notJson: "Send JSON.", invalid: "Invalid." };

function read(body: string, contentType = "application/json") {
  const request = new Request("https://wallie.test", {
    method: "POST",
    body,
    headers: { "Content-Type": contentType },
  });
  return readPrivateCommand(request, schema, 32, messages);
}

describe("readPrivateCommand", () => {
  it("returns the validated command", async () => {
    await expect(read('{"action":"run"}')).resolves.toEqual({ ok: true, data: { action: "run" } });
  });

  it.each([
    ["an oversized body", " ".repeat(33), undefined, 413, "Too large."],
    ["another content type", '{"action":"run"}', "text/plain", 415, "Send JSON."],
    ["malformed JSON", "{", undefined, 400, "Invalid."],
    ["a body the schema refuses", '{"action":"stop"}', undefined, 400, "Invalid."],
  ])("refuses %s", async (_name, body, contentType, status, error) => {
    const result = await read(body, contentType);
    if (result.ok) throw new Error("Expected a refusal.");
    expect(result.response.status).toBe(status);
    expect(result.response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(result.response.json()).resolves.toEqual({ error });
  });
});
