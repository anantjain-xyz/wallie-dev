import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocks = vi.hoisted(() => ({ access: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocks.access }));

import { DELETE, GET } from "./route";

const workspaceId = "67640000-0000-4000-8000-000000000001";
const linkId = "67640000-0000-4000-8000-000000000002";
const installationId = "67640000-0000-4000-8000-000000000003";
const endpoint = `https://wallie.example.test/api/workspaces/${workspaceId}/slack-links`;
const route = { params: Promise.resolve({ workspaceId }) };

function unlinkRequest(body: unknown) {
  return new Request(endpoint, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The member's own client over a stubbed database; returns the RPCs it received. */
function memberDatabase(respond: () => Response) {
  const calls: { rpc: string | undefined; body: unknown }[] = [];
  const supabase = createClient<Database>("https://database.example.test", "member-fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push({
          rpc: new URL(request.url).pathname.split("/").at(-1),
          body: await request.json(),
        });
        return respond();
      },
    },
  });
  mocks.access.mockResolvedValue({ ok: true, context: { supabase } });
  return calls;
}

beforeEach(() => vi.resetAllMocks());

it("reads the member's own links with only the workspace", async () => {
  const calls = memberDatabase(() =>
    Response.json([
      {
        link_id: linkId,
        slack_user_id: "U12345",
        installation_id: installationId,
        team_id: "T12345",
        team_name: "North Slack",
      },
    ]),
  );

  const response = await GET(new Request(endpoint), route);

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({
    links: [
      { id: linkId, userId: "U12345", installationId, teamId: "T12345", teamName: "North Slack" },
    ],
  });
  expect(calls).toEqual([{ rpc: "list_own_slack_links", body: { p_workspace_id: workspaceId } }]);
});

it.each([true, false])("unlinks through the member's own client (revoked: %s)", async (revoked) => {
  const calls = memberDatabase(() => Response.json(revoked));

  const response = await DELETE(unlinkRequest({ linkId }), route);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ revoked });
  expect(calls).toEqual([
    { rpc: "revoke_own_slack_link", body: { p_workspace_id: workspaceId, p_link_id: linkId } },
  ]);
});

it.each([
  ["P0002", 404],
  ["42501", 404],
  ["P0010", 409],
  ["57014", 503],
])("answers database error %s with %i", async (code, status) => {
  memberDatabase(() => Response.json({ code, message: "private detail" }, { status: 400 }));

  const response = await DELETE(unlinkRequest({ linkId }), route);

  expect(response.status).toBe(status);
  expect(JSON.stringify(await response.json())).not.toContain("private detail");
});

it("refuses a signed-out caller and a malformed command before the database", async () => {
  const calls = memberDatabase(() => Response.json(true));
  expect((await DELETE(unlinkRequest({ linkId: "not-a-link" }), route)).status).toBe(400);

  mocks.access.mockResolvedValue({ ok: false, status: 401, error: "Sign in first." });
  expect((await GET(new Request(endpoint), route)).status).toBe(401);
  expect((await DELETE(unlinkRequest({ linkId }), route)).status).toBe(401);
  expect(calls).toEqual([]);
});
