import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const workspaceId = "b0760000-0000-4000-8000-000000000101";
const botId = "b0760000-0000-4000-8000-000000000701";
const requestId = "b0760000-0000-4000-8000-000000000901";

const row = {
  bot_id: botId,
  name: "Wallie",
  is_default: true,
  status: "active",
  unread: 3,
  last_read_sequence: 4,
  last_message_sequence: 9,
  last_activity_at: "2026-12-20T10:00:00.000Z",
  created_at: "2026-12-19T10:00:00.000Z",
  job: "",
  look: "classic",
  color: "indigo",
  preview_text: "Three sessions wait on you.",
  preview_author: "bot",
  has_active_turn: true,
};
const created = {
  id: "b0760000-0000-4000-8000-000000000702",
  workspace_id: workspaceId,
  name: "Release manager",
  is_default: false,
  status: "active",
  job: "",
  look: "classic",
  color: "indigo",
};

function list(query = `workspaceId=${workspaceId}`) {
  return new Request(`https://wallie.test/api/bots?${query}`);
}
function create(body: unknown) {
  return new Request("https://wallie.test/api/bots", {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}
const valid = { workspaceId, name: "Release manager", instructions: "Watch releases.", requestId };

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
});

describe("GET /api/bots", () => {
  it("lists the viewer's bots through list_my_bots", async () => {
    mocks.rpc.mockResolvedValue({ data: [row], error: null });
    const response = await GET(list());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("list_my_bots", { p_workspace_id: workspaceId });
    await expect(response.json()).resolves.toEqual({
      bots: [
        {
          id: botId,
          name: "Wallie",
          isDefault: true,
          status: "active",
          unread: 3,
          lastActivityAt: "2026-12-20T10:00:00.000Z",
          job: "",
          look: "classic",
          color: "indigo",
          preview: { text: "Three sessions wait on you.", author: "bot" },
          hasActiveTurn: true,
        },
      ],
    });
  });

  it.each([
    ["no workspace", ""],
    ["a bad workspace id", "workspaceId=nope"],
    ["two workspaces", `workspaceId=${workspaceId}&workspaceId=${workspaceId}`],
  ])("refuses %s before calling the database", async (_label, query) => {
    const response = await GET(list(query));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await GET(list())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses rows it cannot read", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ ...row, unread: -1 }], error: null });
    expect((await GET(list())).status).toBe(500);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "x" } });
    expect((await GET(list())).status).toBe(500);
  });
});

describe("POST /api/bots", () => {
  it("creates a bot through create_bot with the member's request id", async () => {
    mocks.rpc.mockResolvedValue({ data: created, error: null });
    const response = await POST(create(valid));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("create_bot", {
      p_workspace_id: workspaceId,
      p_name: "Release manager",
      p_instructions_md: "Watch releases.",
      p_request_id: requestId,
    });
    await expect(response.json()).resolves.toEqual({
      bot: {
        id: created.id,
        name: "Release manager",
        isDefault: false,
        status: "active",
        unread: 0,
        lastActivityAt: null,
        job: "",
        look: "classic",
        color: "indigo",
        preview: null,
        hasActiveTurn: false,
      },
    });
  });

  it("passes the job, look and colour when given, and answers them as stored", async () => {
    mocks.rpc.mockResolvedValue({
      data: { ...created, job: "Watch releases.\nFlag blockers.", look: "scout", color: "teal" },
      error: null,
    });
    const response = await POST(
      create({
        ...valid,
        job: " Watch releases.\r\nFlag blockers. ",
        look: "scout",
        color: "teal",
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("create_bot", {
      p_workspace_id: workspaceId,
      p_name: "Release manager",
      p_instructions_md: "Watch releases.",
      p_request_id: requestId,
      p_job: " Watch releases.\r\nFlag blockers. ",
      p_look: "scout",
      p_color: "teal",
    });
    await expect(response.json()).resolves.toMatchObject({
      bot: { job: "Watch releases.\nFlag blockers.", look: "scout", color: "teal", preview: null },
    });
  });

  it("sends empty instructions when none are given", async () => {
    mocks.rpc.mockResolvedValue({ data: created, error: null });
    const withoutInstructions: Record<string, unknown> = { ...valid };
    delete withoutInstructions.instructions;
    expect((await POST(create(withoutInstructions))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "create_bot",
      expect.objectContaining({ p_instructions_md: "" }),
    );
  });

  it.each([
    ["invalid JSON", "{", 400, "invalid_request"],
    ["an extra field", { ...valid, isDefault: true }, 400, "invalid_request"],
    ["a missing request id", { ...valid, requestId: undefined }, 400, "invalid_request"],
    ["a bad workspace id", { ...valid, workspaceId: "nope" }, 400, "invalid_request"],
    ["a very long name", { ...valid, name: "n".repeat(321) }, 422, "invalid_name"],
    ["a very long job", { ...valid, job: "j".repeat(2401) }, 422, "invalid_job"],
    ["an unknown look", { ...valid, look: "robot" }, 422, "invalid_look"],
    ["an unknown colour", { ...valid, color: "#ff0000" }, 422, "invalid_color"],
    ["a look that is not text", { ...valid, look: 3 }, 400, "invalid_request"],
    [
      "a body past the byte limit",
      { ...valid, instructions: "a".repeat(150_000) },
      422,
      "invalid_instructions",
    ],
  ])("refuses %s before calling the database", async (_label, body, status, code) => {
    const response = await POST(create(body));
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501" }, 404, "not_found"],
    [{ code: "22023", details: "too_long" }, 422, "invalid_name"],
    [{ code: "22023", details: null }, 422, "invalid_instructions"],
    [{ code: "22023", details: "too_long", hint: "job" }, 422, "invalid_job"],
    [{ code: "22023", details: "unknown", hint: "look" }, 422, "invalid_look"],
    [{ code: "22023", details: "unknown", hint: "color" }, 422, "invalid_color"],
    [{ code: "23505" }, 409, "name_taken"],
    [{ code: "PT429", details: "active_limit" }, 409, "limit_reached"],
    [{ code: "PT429", details: "total_limit" }, 409, "total_limit_reached"],
    [{ code: "P0005" }, 409, "request_conflict"],
    [{ code: "P0010" }, 409, "workspace_deleting"],
    [{ code: "XX000" }, 500, "server"],
  ])("maps %o to %i %s", async (error, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "x", ...error } });
    const response = await POST(create(valid));
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses an answer for another workspace or a default bot", async () => {
    mocks.rpc.mockResolvedValue({ data: { ...created, workspace_id: botId }, error: null });
    expect((await POST(create(valid))).status).toBe(500);
    mocks.rpc.mockResolvedValue({ data: { ...created, is_default: true }, error: null });
    expect((await POST(create(valid))).status).toBe(500);
    mocks.rpc.mockResolvedValue({ data: { ...created, look: "robot" }, error: null });
    expect((await POST(create(valid))).status).toBe(500);
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await POST(create(valid))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("shares the botManagement bucket with listing", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const { max } = RATE_LIMITS.botManagement;
    for (let index = 0; index < max; index++) expect((await GET(list())).status).toBe(200);
    const limited = await POST(create(valid));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledTimes(max);
  });
});
