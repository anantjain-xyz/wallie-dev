import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PROVIDER_IDS } from "@/lib/sandbox/types";
import type { CreateSessionSandboxInput, SandboxConnection } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ createSessionSandbox: vi.fn() }));
vi.mock("@/lib/sandbox", () => ({ createSessionSandbox: mocked.createSessionSandbox }));

import { createWorkspaceSessionSandbox } from "./resource-operations";

type Reservation = { provider: string; resourceId: string | null; revision: string | null };

function connectionOf(provider: SandboxConnection["provider"], revision: string) {
  const connections = {
    daytona: { credentials: { apiKey: "key" }, provider: "daytona", revision },
    e2b: { credentials: { apiKey: "key" }, provider: "e2b", revision },
    vercel: {
      credentials: { projectId: "project", teamId: "team", token: "token" },
      provider: "vercel",
      revision,
    },
  } satisfies { [P in SandboxConnection["provider"]]: Extract<SandboxConnection, { provider: P }> };
  return connections[provider];
}

/** The reservation RPCs over one table; the call named by `failing` is refused or errors. */
function database(reservations: Map<string, Reservation>, failing: string) {
  return createClient<Database>("http://localhost:9999", "test-service-role", {
    global: {
      fetch: async (request: string | URL | Request, init?: RequestInit) => {
        const name = new URL(request instanceof Request ? request.url : request).pathname
          .split("/")
          .at(-1)!;
        const args = JSON.parse(String(init?.body)) as Record<string, string | boolean | undefined>;
        if (failing === `${name} fails`) {
          return Response.json({ message: "Database unavailable" }, { status: 500 });
        }
        if (name === "begin_workspace_resource_operation") {
          reservations.set("operation", {
            provider: String(args.p_provider),
            resourceId: null,
            revision: (args.p_connection_revision as string | undefined) ?? null,
          });
          return Response.json("operation");
        }
        const held = reservations.get(String(args.p_operation_id))!;
        if (name === "record_workspace_resource_operation") {
          held.resourceId = String(args.p_resource_id);
          return Response.json(failing !== `${name} refuses`);
        }
        expect(name).toBe("settle_workspace_resource_operation");
        // Only a transfer ends a reservation; otherwise cleanup still needs it.
        if (args.p_transferred) reservations.delete(String(args.p_operation_id));
        return Response.json(null);
      },
    },
  });
}

beforeEach(() => vi.clearAllMocks());

describe("createWorkspaceSessionSandbox", () => {
  // Fix: 9e530929 (#560)
  it("holds a reservation for the loaded credentials from before the provider is called until a run owns the sandbox, whichever step fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SANDBOX_PROVIDER_IDS),
        fc.uuid(),
        fc.uuid(),
        fc.constantFrom(
          "nothing",
          "begin_workspace_resource_operation fails",
          "provider fails before it creates the sandbox",
          "record_workspace_resource_operation fails",
          "record_workspace_resource_operation refuses",
          "owner refuses",
          "provider fails after it created the sandbox",
          "settle_workspace_resource_operation fails",
        ),
        async (provider, revision, sandboxId, failing) => {
          const connection = connectionOf(provider, revision);
          const reservations = new Map<string, Reservation>();
          const expectHeld = (resourceId: string | null) =>
            expect([...reservations.values()]).toEqual([{ provider, resourceId, revision }]);
          let created = false;
          let owned = false;
          mocked.createSessionSandbox.mockImplementation(
            async (request: CreateSessionSandboxInput) => {
              expectHeld(null);
              if (failing === "provider fails before it creates the sandbox") throw new Error();
              created = true;
              await request.onSandboxCreated?.({ provider, sandboxId });
              if (failing === "provider fails after it created the sandbox") throw new Error();
              return { id: sandboxId };
            },
          );
          const returned = await createWorkspaceSessionSandbox(database(reservations, failing), {
            agentProvider: "codex",
            baseBranch: "main",
            branch: "wallie/generated",
            connection,
            installationToken: "synthetic-token",
            onSandboxCreated: async () => {
              expectHeld(sandboxId);
              if (failing === "owner refuses") throw new Error("The run was canceled");
              owned = true;
            },
            repoFullName: "acme/app",
            sessionId: "session",
            workspaceId: "workspace",
          }).then(
            () => true,
            (error: unknown) => {
              if (error instanceof Error && error.name === "AssertionError") throw error;
              return false;
            },
          );
          expect(returned).toBe(failing === "nothing");
          if (returned) {
            expect(owned).toBe(true);
            expect(reservations.size).toBe(0);
          } else if (created) {
            expectHeld(failing === "record_workspace_resource_operation fails" ? null : sandboxId);
          }
        },
      ),
    );
  });
});
