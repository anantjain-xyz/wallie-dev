import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("@/lib/factory-context/github-source", () => ({
  fetchGitHubContextFile: async () => ({ status: "unavailable" }),
}));

import { POST } from "./route";

const id = (value: number) => `57800000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId, sourceId, existingSourceId] = [id(1), id(2), id(7), id(8)];

type Rpc = "register" | "claim" | "settle";
type Answer = { code: string; message?: string } | { claim: string };
type Failure = {
  answer: Answer;
  /** What the page needs to offer the right recovery. */
  code: string | undefined;
  /** What the reader has to be told. */
  cause: RegExp;
  rpc: Rpc;
  status: number;
};

const REGISTERED = "Remove the prior context source before registering a new connection or grant.";
const SYNCING = "A context sync is already running.";

// The failures of register_, claim_ and settle_factory_context_source_sync that a reader
// recovers from in a different way.
const failures: Record<string, Failure> = {
  "a path registered under another grant": {
    answer: { code: "PT409", message: REGISTERED },
    cause: /already registered under a different connection or grant/,
    code: "registration_conflict",
    rpc: "register",
    status: 409,
  },
  "a registration without access": {
    answer: { code: "42501" },
    cause: /read access/,
    code: "registration_access_unavailable",
    rpc: "register",
    status: 403,
  },
  "a registration in an archived factory": {
    answer: { code: "P0011" },
    cause: /archived/,
    code: undefined,
    rpc: "register",
    status: 409,
  },
  "a sync that is already running": {
    answer: { code: "PT409", message: SYNCING },
    cause: /already running/,
    code: "sync_in_progress",
    rpc: "claim",
    status: 409,
  },
  "a sync in an archived factory": {
    answer: { code: "P0011" },
    cause: /archived/,
    code: "factory_archived",
    rpc: "claim",
    status: 409,
  },
  "a sync of a missing source": {
    answer: { code: "P0002" },
    cause: /source is unavailable/,
    code: "source_unavailable",
    rpc: "claim",
    status: 404,
  },
  "a sync whose grant was revoked": {
    answer: { claim: "access_revoked" },
    cause: /repository access is unavailable/,
    code: "access_revoked",
    rpc: "claim",
    status: 403,
  },
  "a sync of a removed source": {
    answer: { claim: "deleted" },
    cause: /was removed/,
    code: "deleted",
    rpc: "claim",
    status: 410,
  },
  "a sync that lost its lease": {
    answer: { code: "PT409" },
    cause: /could not be recorded/,
    code: "sync_result_unavailable",
    rpc: "settle",
    status: 409,
  },
  "a source that vanished during its sync": {
    answer: { code: "P0002" },
    cause: /could not be recorded/,
    code: "sync_result_unavailable",
    rpc: "settle",
    status: 404,
  },
};

const rpcNames: Record<string, Rpc> = {
  claim_factory_context_source_sync: "claim",
  register_factory_context_source: "register",
  settle_factory_context_source_sync: "settle",
};
const syncing = {
  file_path: "docs/design.md",
  installation_id: 21,
  lease_id: id(9),
  repository_full_name: "org/repo",
  repository_id: 42,
  status: "syncing",
};

let world: { failure: Failure; detail: string; existingVisible: boolean };

function client() {
  return createClient<Database>("http://context.test", "fixture", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const table = url.pathname.split("/").at(-1)!;
        const rpc = rpcNames[table];
        const { answer } = world.failure;
        if (rpc && rpc !== world.failure.rpc) return Response.json(syncing);
        if (rpc && "claim" in answer) return Response.json({ status: answer.claim });
        if (rpc && "code" in answer)
          return Response.json(
            {
              code: answer.code,
              details: null,
              hint: null,
              message: answer.message ?? world.detail,
            },
            { status: 400 },
          );
        if (table === "factory_context_sources")
          return Response.json(world.existingVisible ? [{ id: existingSourceId }] : []);
        return Response.json([{ id: factoryId, repo_id: 42 }]);
      },
    },
  });
}

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: { supabase: client(), user: { id: id(4) }, workspace: { id: workspaceId } },
    ok: true,
  });
  mocked.admin.mockReturnValue(client());
});

describe("context source failures", () => {
  // Fix: 422c1cb5 (#828)
  it.each(Object.keys(failures))(
    "names the cause of %s, with the code its recovery needs and never the database's text",
    async (name) => {
      const failure = failures[name]!;
      const detail = fc.uuid().map((secret) => `private ${secret}`);
      await fc.assert(
        fc.asyncProperty(detail, fc.boolean(), async (detail, existingVisible) => {
          world = { detail, existingVisible, failure };
          const command =
            failure.rpc === "register"
              ? {
                  action: "register",
                  filePath: "docs/design.md",
                  grantId: id(6),
                  grantVersion: 1,
                  repositoryId: id(5),
                }
              : { action: "sync", sourceId };
          const response = await POST(
            new Request("http://localhost/context-sources", {
              body: JSON.stringify(command),
              headers: { "content-type": "application/json" },
              method: "POST",
            }),
            { params: Promise.resolve({ factoryId, workspaceId }) },
          );
          const body = await response.json();
          expect(body.error).toMatch(failure.cause);
          expect(body.code).toBe(failure.code);
          expect(response.status).toBe(failure.status);
          expect(body.existingSourceId).toBe(
            failure.code === "registration_conflict" && existingVisible
              ? existingSourceId
              : undefined,
          );
          expect(JSON.stringify(body)).not.toContain(detail);
        }),
        { numRuns: 15 },
      );
    },
  );
});
