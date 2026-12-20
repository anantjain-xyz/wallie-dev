import { afterEach, describe, expect, it, vi } from "vitest";

import { createBotFromClient, updateBotProfileFromClient } from "./bot-management-client";

const botId = "b0760000-0000-4000-8000-000000000702";
const fetchMock = vi.fn<typeof fetch>();

function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("bot management client", () => {
  it("creates a bot with an optional job, look and colour", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const bot = {
      id: botId,
      name: "Research",
      isDefault: false,
      status: "active",
      unread: 0,
      lastActivityAt: null,
      job: "Find prior art.",
      look: "scout",
      color: "teal",
      preview: null,
      hasActiveTurn: false,
    };
    answer(200, { bot });
    const input = {
      workspaceId: "b0760000-0000-4000-8000-000000000101",
      name: "Research",
      instructions: "",
      requestId: "b0760000-0000-4000-8000-000000000901",
      job: "Find prior art.",
      look: "scout",
      color: "teal",
    } as const;
    await expect(createBotFromClient(input)).resolves.toEqual({ ok: true, value: bot });
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/bots");
    expect(init).toMatchObject({ method: "POST", cache: "no-store" });
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it("patches the profile and answers the stored one", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const profile = { id: botId, name: "Research", job: "", look: "boxy", color: "amber" };
    answer(200, { bot: profile });
    await expect(
      updateBotProfileFromClient(botId, { job: "  ", look: "boxy", color: "amber" }),
    ).resolves.toEqual({ ok: true, value: profile });
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe(`/api/bots/${botId}`);
    expect(init).toMatchObject({ method: "PATCH" });
    expect(JSON.parse(String(init?.body))).toEqual({ job: "  ", look: "boxy", color: "amber" });
  });

  it("reads the route's codes, and a lost request as network", async () => {
    vi.stubGlobal("fetch", fetchMock);
    answer(409, { code: "default_bot" });
    await expect(updateBotProfileFromClient(botId, { look: "scout" })).resolves.toEqual({
      ok: false,
      error: "default_bot",
    });
    answer(422, { code: "invalid_job" });
    await expect(updateBotProfileFromClient(botId, { job: "x" })).resolves.toEqual({
      ok: false,
      error: "invalid_job",
    });
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await expect(updateBotProfileFromClient(botId, { color: "pink" })).resolves.toEqual({
      ok: false,
      error: "network",
    });
  });
});
