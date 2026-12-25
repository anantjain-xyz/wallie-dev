import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const edge = vi.hoisted(() => ({ admin: undefined as unknown, reviewed: undefined as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => edge.admin }));
vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadActiveFactoryExecution: async () => edge.reviewed,
}));
vi.mock("@/lib/sessions/browser-factory", () => ({
  loadBrowserSessionFactories: async () => [
    { id: "factory", isDefault: true, name: "Default", status: "active" },
  ],
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("@/lib/wallie/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wallie/service")>()),
  assertSessionFactoryCredentialReady: async () => undefined,
  assertSessionFirstRunReady: () => ({ model: "gpt-5.5", provider: "codex" }),
  assertSessionSandboxCapabilityReady: async () => undefined,
  loadSessionFirstRunPrerequisites: async () => ({ vercelSandboxConnection: null }),
}));

import { createSessionCommand } from "./creation-command";

const REPOSITORY_ID = "00000000-0000-4000-8000-000000000006";
const FACTORY_ID = "00000000-0000-4000-8000-000000000007";
const REQUEST_ID = "00000000-0000-4000-8000-000000000008";

/** The digest of the default factory's active definition, or null while none is active. */
type Active = string | null;

/**
 * PostgREST over one workspace. `atCommit` is the definition active once the insert holds its
 * locks; only a call that names an expected digest is compared with it.
 */
function database(onboarding: string | null, atCommit: Active) {
  const admitted: Active[] = [];
  const written: string[] = [];
  const client = createClient<Database>("http://localhost:9999", "test-key", {
    global: {
      fetch: async (request: string | URL | Request, init) => {
        const url = new URL(request instanceof Request ? request.url : request);
        const table = url.pathname.replace("/rest/v1/", "");
        if (table === "workspace_onboarding") {
          return Response.json(
            onboarding === null
              ? []
              : [{ selected_github_repository_id: null, status: onboarding }],
          );
        }
        if (table === "github_repositories") {
          return Response.json([{ id: REPOSITORY_ID, full_name: "acme/app", is_archived: false }]);
        }
        if (table.startsWith("rpc/find_session_creation_")) return Response.json([]);
        written.push(table);
        const args = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (
          "expected_factory_definition_digest" in args &&
          (args.expected_factory_definition_digest || null) !== atCommit
        ) {
          return Response.json(
            { code: "P0003", message: "The active factory definition changed." },
            { status: 400 },
          );
        }
        admitted.push(atCommit);
        return Response.json({
          job_id: "job",
          run_id: "run",
          session_id: "session",
          session_number: 1,
          workspace_slug: "acme",
        });
      },
    },
  });
  return { admitted, client, written };
}

type Entry = { factory: boolean; request: boolean };
const ENTRIES: Entry[] = [
  { factory: false, request: false },
  { factory: false, request: true },
  { factory: true, request: true },
];

async function submit(entry: Entry, reviewed: Active, admin: ReturnType<typeof database>) {
  edge.admin = admin.client;
  edge.reviewed = reviewed && {
    canonicalDigest: reviewed,
    factoryId: "factory",
    repositoryId: REPOSITORY_ID,
    stages: [],
  };
  return createSessionCommand({
    actor: {
      member: { id: "member", is_active: true, kind: "human", role: "member" },
      workspaceId: "workspace",
    },
    payload: {
      githubRepositoryId: REPOSITORY_ID,
      promptMd: "Build it",
      title: "Build it",
      ...(entry.request ? { requestId: REQUEST_ID } : {}),
      ...(entry.factory
        ? { factoryDefinitionDigest: reviewed ?? undefined, factoryId: FACTORY_ID }
        : {}),
    },
    reader: admin.client,
  });
}

describe("createSessionCommand", () => {
  // Fix: e5eeab5c (#89)
  it("creates a session only in a workspace whose onboarding is completed, for every other status, a missing row and every way to submit", async () => {
    for (const entry of ENTRIES) {
      for (const active of [null, "digest-a"]) {
        for (const status of [null, "not_started", "in_progress", "dismissed", "", "completed"]) {
          const admin = database(status, active);
          const result = await submit(entry, active, admin);
          const complete = status === "completed";
          expect(
            {
              message:
                result.ok || result.failure.kind === "wallie_action"
                  ? null
                  : result.failure.message,
              ok: result.ok,
              writes: admin.written.length,
            },
            JSON.stringify({ active, entry, status }),
          ).toEqual({
            message: complete ? null : "Complete workspace setup before starting a session.",
            ok: complete,
            writes: complete ? 1 : 0,
          });
        }
      }
    }
  });

  // Fix: 5129ee7c (#669)
  it("admits a session only under the factory definition it validated, no active definition included, whatever is published before the insert", async () => {
    const digests: Active[] = [null, "digest-a", "digest-b"];
    for (const entry of ENTRIES) {
      for (const validated of digests) {
        for (const atCommit of digests) {
          const admin = database("completed", atCommit);
          const result = await submit(entry, validated, admin);
          expect(
            { admitted: admin.admitted, ok: result.ok },
            JSON.stringify({ atCommit, entry, validated }),
          ).toEqual({
            admitted: atCommit === validated ? [validated] : [],
            ok: atCommit === validated,
          });
        }
      }
    }
  });
});
