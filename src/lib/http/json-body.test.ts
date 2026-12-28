import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readJsonBody } from "./json-body";

const schema = z.object({ name: z.string().trim().min(1, "Enter a name.") });

function read(body: string) {
  const request = new Request("https://wallie.test", { method: "POST", body });
  return readJsonBody(request, schema, "Invalid name.");
}

describe("readJsonBody", () => {
  it("returns the parsed body", async () => {
    await expect(read('{"name":" Ada "}')).resolves.toEqual({ ok: true, data: { name: "Ada" } });
  });

  it.each([
    ["malformed JSON", "{", "Invalid JSON body."],
    ["a body the schema refuses", '{"name":""}', "Enter a name."],
  ])("answers 400 for %s", async (_name, body, error) => {
    const result = await read(body);
    if (result.ok) throw new Error("Expected a refusal.");
    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({ error });
  });
});
