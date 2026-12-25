import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));

import { POST } from "./route";

const id = (value: number) => `57800000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];

// The texts register_factory_context_source and claim_factory_context_source_sync raise.
const ALREADY_REGISTERED =
  "Remove the prior context source before registering a new connection or grant.";
const ALREADY_SYNCING = "A context sync is already running.";

let databaseMessage = "";

function client() {
  return createClient<Database>("http://context.test", "fixture", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        if (pathname.startsWith("/rest/v1/rpc/")) {
          return Response.json(
            { code: "PT409", details: null, hint: null, message: databaseMessage },
            { status: 409 },
          );
        }
        return Response.json([{ id: factoryId, repo_id: 42 }]);
      },
    },
  });
}

async function send(command: Record<string, unknown>) {
  const response = await POST(
    new Request("http://localhost/context-sources", {
      body: JSON.stringify(command),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
    { params: Promise.resolve({ factoryId, workspaceId }) },
  );
  return { body: await response.json(), status: response.status };
}

/** The exact text, texts close to it, the other command's text, and anything else. */
function conflictMessages(exact: string) {
  return fc.oneof(
    fc.constant(exact),
    fc.constantFrom(
      ALREADY_REGISTERED,
      ALREADY_SYNCING,
      "Repository access changed.",
      "",
      exact.toLowerCase(),
      exact.slice(0, -1),
      `${exact} Retry later.`,
      `Error: ${exact}`,
    ),
    fc.string(),
  );
}

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: {
      currentMember: { id: id(3), is_active: true, kind: "human", role: "owner" },
      supabase: client(),
      user: { id: id(4) },
      workspace: { id: workspaceId, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
  mocked.admin.mockReturnValue(client());
});

describe("context source conflicts", () => {
  // Fix: 1dc0e119 (#931)
  it("says a path is already registered only for that conflict, and reports every other one as changed access", async () => {
    await fc.assert(
      fc.asyncProperty(conflictMessages(ALREADY_REGISTERED), async (message) => {
        databaseMessage = message;
        const { body, status } = await send({
          action: "register",
          filePath: "docs/design.md",
          grantId: id(6),
          grantVersion: 1,
          repositoryId: id(5),
        });
        expect(status).toBe(409);
        const registered = message === ALREADY_REGISTERED;
        expect(body.code === "registration_conflict").toBe(registered);
        expect(/already registered/.test(body.error)).toBe(registered);
        expect(/access changed/.test(body.error)).toBe(!registered);
      }),
    );
  });

  // Fix: 1dc0e119 (#931)
  it("says a sync is already running only for that conflict, and reports every other one as changed access", async () => {
    await fc.assert(
      fc.asyncProperty(conflictMessages(ALREADY_SYNCING), async (message) => {
        databaseMessage = message;
        const { body, status } = await send({ action: "sync", sourceId: id(7) });
        expect(status).toBe(409);
        const running = message === ALREADY_SYNCING;
        expect(body.code).toBe(running ? "sync_in_progress" : "sync_result_unavailable");
        expect(/already running/.test(body.error)).toBe(running);
        expect(/access changed/.test(body.error)).toBe(!running);
      }),
    );
  });
});
