import type { SupabaseClient } from "@supabase/supabase-js";
import { Sandbox } from "e2b";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadAllConnectedSandboxConnections,
  loadWorkspaceSandboxConnection,
  saveE2BSandboxConnection,
} from "@/lib/sandbox-connections/server";
import type { Database } from "@/lib/supabase/database.types";

import { createSessionSandbox, createUtilitySandbox } from "./index";
import type { SandboxConnection } from "./types";

vi.mock("e2b", async (importOriginal) => ({
  ...(await importOriginal<typeof import("e2b")>()),
  Sandbox: { create: vi.fn() },
}));

type Row = Record<string, unknown>;

/** The E2B connections table; a select answers only with the columns it names. */
function connectionsTable() {
  const rows: Row[] = [];
  const query = (matches: Row[], columns = "*", single = false) => {
    const project = (row: Row) =>
      Object.fromEntries(columns.split(", ").map((column) => [column, row[column]]));
    const builder = {
      eq: (column: string, value: unknown) =>
        query(
          matches.filter((row) => row[column] === value),
          columns,
          single,
        ),
      maybeSingle: () => query(matches, columns, true),
      select: (selected: string) => query(matches, selected, single),
      single: () => query(matches, columns, true),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data: single ? (matches[0] ? project(matches[0]) : null) : matches.map(project),
          error: null,
        }).then(resolve),
    };
    return builder;
  };
  return {
    from: (table: string) => {
      const own = table === "workspace_e2b_sandbox_connections" ? rows : [];
      return {
        ...query(own),
        upsert: (row: Row) => {
          own.splice(0, own.length, { connection_revision: "revision", ...row });
          return query(own);
        },
      };
    },
  } as unknown as SupabaseClient<Database>;
}

/** The template a sandbox request names, or E2B's base template. */
const requestedTemplate = () => {
  const [first] = vi.mocked(Sandbox.create).mock.lastCall as unknown[];
  return typeof first === "string" ? first : "base";
};

const session = {
  agentProvider: "codex",
  baseBranch: "main",
  branch: "wallie/session",
  installationToken: "installation-token",
  repoFullName: "acme/app",
  sessionId: "session",
} as const;

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  const command = {
    kill: async () => true,
    wait: async () => ({ exitCode: 0, stderr: "", stdout: "" }),
  };
  vi.mocked(Sandbox.create).mockResolvedValue({
    commands: { run: async () => command },
    kill: async () => true,
    sandboxId: "sandbox",
  } as unknown as Sandbox);
  return () => vi.unstubAllEnvs();
});

describe("the size of a workspace's E2B sandboxes", () => {
  // Fix: 67859396 (#1030)
  it("is that of its saved template for session and utility sandboxes, and the base template only when none is saved", async () => {
    const template = fc.stringMatching(
      /^[a-z0-9][a-z0-9_-]{0,20}(\/[a-z0-9-]{1,10})?(:[a-z0-9]{1,5})?$/,
    );
    await fc.assert(
      fc.asyncProperty(
        fc.option(template, { nil: undefined }),
        fc.uuid(),
        async (saved, workspaceId) => {
          const admin = connectionsTable();
          await saveE2BSandboxConnection({
            admin,
            apiKey: "e2b_key",
            createdByMemberId: "member",
            template: saved,
            workspaceId,
          });
          const loaded: SandboxConnection[] = [
            (await loadWorkspaceSandboxConnection(admin, workspaceId, "e2b"))!.connection,
            ...(await loadAllConnectedSandboxConnections(admin)).flatMap((each) =>
              "connection" in each ? [each.connection] : [],
            ),
          ];
          expect(loaded).toHaveLength(2);
          for (const connection of loaded) {
            await createSessionSandbox({ ...session, connection });
            expect(requestedTemplate()).toBe(saved ?? "base");
            await createUtilitySandbox(
              {
                onSandboxCreated: async () => undefined,
                ownerId: "owner",
                timeoutMs: 60_000,
                workspaceId,
              },
              connection,
            );
            expect(requestedTemplate()).toBe(saved ?? "base");
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});
