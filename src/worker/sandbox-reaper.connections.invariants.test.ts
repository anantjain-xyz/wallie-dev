import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SandboxConnection } from "@/lib/sandbox/types";
import { encryptSecretValue } from "@/lib/secrets/crypto";

/** The provider SDK drivers are the I/O edge; the connection loader and its decryption are real. */
const driver = vi.hoisted(() => ({ listRunning: vi.fn(), stopById: vi.fn() }));
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: driver }));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: driver }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: driver }));

import { reapOrphanSandboxes } from "./sandbox-reaper";

const NOW = Date.parse("2026-06-01T12:00:00Z");

type Row = Record<string, unknown>;
type Provider = SandboxConnection["provider"];

/** Tables that apply every filter the loader and the reaper send. */
function database(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const where = (matches: (row: Row) => boolean) => (filters.push(matches), query);
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => where((row) => row[key] === value),
        in: (key: string, values: unknown[]) => where((row) => values.includes(row[key])),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({
            data: (tables[table] ?? []).filter((row) => filters.every((matches) => matches(row))),
            error: null,
          }).then(resolve),
      };
      return query;
    },
  };
}

/** How a row was saved: under the deployment's key, under a lost one, or damaged since. */
const saved = fc.oneof(
  { weight: 3, arbitrary: fc.constant("readable" as const) },
  { weight: 2, arbitrary: fc.constantFrom("other key" as const, "damaged" as const) },
);

function secretFor(state: "readable" | "other key" | "damaged", index: number) {
  if (state === "damaged") return "not-a-payload";
  return encryptSecretValue(
    `secret-${index}`,
    state === "readable" ? process.env : { WALLIE_ENCRYPTION_KEY: "cd".repeat(32) },
  );
}

function connectionRow(provider: Provider, index: number, secret: string): Row {
  const row = {
    connection_revision: `revision-${index}`,
    status: "connected",
    workspace_id: `workspace-${index}`,
  };
  switch (provider) {
    case "vercel":
      return { ...row, encrypted_token: secret, project_id: "project", team_id: "team" };
    case "e2b":
      return { ...row, encrypted_api_key: secret, template: null };
    case "daytona":
      return { ...row, api_url: "https://app.daytona.io/api", encrypted_api_key: secret };
  }
}

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "ab".repeat(32));
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("a connection whose saved key cannot be decrypted is reported as failed and never keeps another workspace's orphans running", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          provider: fc.constantFrom<Provider>("vercel", "e2b", "daytona"),
          state: saved,
        }),
        { minLength: 1, maxLength: 6 },
      ),
      async (plans) => {
        const tables: Record<string, Row[]> = { agent_runs: [] };
        plans.forEach(({ provider, state }, index) => {
          (tables[`workspace_${provider}_sandbox_connections`] ??= []).push(
            connectionRow(provider, index, secretFor(state, index)),
          );
          tables.agent_runs!.push({
            id: `run-${index}`,
            session_id: `session-${index}`,
            sandbox_id: `sandbox-${index}`,
            status: "error",
            agent_job_id: null,
            attempt_count: 1,
            source_recovery_required: false,
            workspace_id: `workspace-${index}`,
            sandbox_provider: provider,
            sandbox_connection_revision: `revision-${index}`,
          });
        });
        driver.listRunning.mockImplementation(async ({ revision }: SandboxConnection) => [
          {
            id: revision.replace("revision", "sandbox"),
            status: "running",
            createdAt: NOW - 60 * 60_000,
          },
        ]);
        driver.stopById.mockResolvedValue(undefined);

        const result = await reapOrphanSandboxes(database(tables) as never);

        const named = (prefix: string, readable: boolean) =>
          plans
            .flatMap(({ state }, index) =>
              (state === "readable") === readable ? [`${prefix}-${index}`] : [],
            )
            .sort();
        expect([...result.reapedSandboxIds].sort()).toEqual(named("sandbox", true));
        const unusable = named("workspace", false);
        expect(result.listFailed).toBe(unusable.length);
        expect(
          result.connections
            .flatMap((item) => (item.status === "list_failed" ? [item.workspaceId] : []))
            .sort(),
        ).toEqual(unusable);
        expect(
          result.events
            .flatMap((item) => (item.event === "sandbox_list_failed" ? [item.workspaceId] : []))
            .sort(),
        ).toEqual(unusable);
      },
    ),
    { numRuns: 100 },
  );
});
