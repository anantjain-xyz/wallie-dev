import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { FactoryAuditEvent } from "@/lib/factories/audit";
import type { Database } from "@/lib/supabase/database.types";

import { loadGovernance, type GovernanceScope } from "./governance-data";
import { loadGovernanceEvidence } from "./governance-evidence-data";
import { principalName, repositoryName, toolName } from "./governance-names";

const pageReads = vi.hoisted(() => ({
  events: [] as unknown[],
  repositories: [] as { id: string; full_name: string }[],
}));
vi.mock("@/lib/factories/audit", () => ({
  readFactoryAuditPage: async () => ({ events: pageReads.events, nextCursor: null }),
}));
vi.mock("@/lib/factory-definitions/authority", () => ({
  loadFactoryDefinitionRepositories: async () => pageReads.repositories,
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
  selectCurrentFactoryActivation: async () => ({ data: null, error: null }),
}));

type Row = Record<string, unknown> & { id: string };
type Tables = Partial<Record<string, Row[]>>;

const uuid = (kind: number, slot: number) =>
  `4${kind}000000-b955-4d48-b776-${String(slot).padStart(12, "0")}`;

/** PostgREST over in-memory tables: the filters, order and 1,000-row cap these reads rely on. */
function read(tables: Tables, url: URL) {
  let rows = tables[url.pathname.split("/").at(-1)!] ?? [];
  for (const [column, filter] of url.searchParams) {
    if (["select", "order", "limit", "offset"].includes(column)) continue;
    const [operator, value] = [filter.split(".")[0], filter.slice(filter.indexOf(".") + 1)];
    rows = rows.filter((row) => {
      if (!(column in row)) return true;
      if (operator === "is") return row[column] === null;
      if (operator === "in") return value.slice(1, -1).split(",").includes(String(row[column]));
      return operator === "gt" ? String(row[column]) > value : String(row[column]) === value;
    });
  }
  const order = (url.searchParams.get("order") ?? "").split(",").filter(Boolean);
  const sorted = [...rows].sort((left, right) => {
    for (const [column, direction] of order.map((term) => term.split("."))) {
      const [a, b] = [left[column], right[column]].map((v) => String(v).padStart(40, "0"));
      if (a !== b) return (a < b ? -1 : 1) * (direction === "desc" ? -1 : 1);
    }
    return 0;
  });
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Math.min(1000, Number(url.searchParams.get("limit") ?? 1000));
  return sorted.slice(offset, offset + limit);
}

function scopeOver(tables: Tables, status: "active" | "archived" = "active"): GovernanceScope {
  return {
    workspaceId: uuid(9, 1),
    workspaceSlug: "acme",
    actorUserId: uuid(9, 2),
    actorMemberId: uuid(9, 3),
    isOperator: true,
    factory: { id: uuid(9, 4), isDefault: false, name: "Finance", status, canManage: true },
    supabase: createClient<Database>("https://governance.example.test", "key", {
      auth: { persistSession: false },
      global: { fetch: async (input) => Response.json(read(tables, new URL(String(input)))) },
    }),
  };
}

const principal = (slot: number) => ({
  id: uuid(1, slot),
  factory_id: uuid(9, 4),
  name: `Runner ${slot}`,
  slug: `runner-${slot}`,
});
const range = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe("loadGovernance", () => {
  // Fix: 96a1e40e (#830)
  it("offers exactly the factory's principals when approving a grant, whichever page of principals is listed", async () => {
    const count = fc.oneof(
      { arbitrary: fc.integer({ min: 21, max: 60 }), weight: 3 },
      { arbitrary: fc.constantFrom(0, 1, 20, 499, 500, 501, 1000, 1001), weight: 2 },
    );
    await fc.assert(
      fc.asyncProperty(count, fc.option(fc.nat(1100)), async (total, after) => {
        const principals = range(total).map(principal);
        const elsewhere = range(3).map((slot) => ({
          ...principal(slot * 1000 - 500),
          id: uuid(1, slot * 1000 - 500).replace(/^4/, "3"),
          factory_id: uuid(9, 5),
        }));
        const tables = { service_principals: [...elsewhere, ...principals] };
        const data = await loadGovernance(scopeOver(tables), {
          afterPrincipal: after === null ? undefined : uuid(1, after),
        });
        expect(data.principalOptions.map(({ id }) => id).sort()).toEqual(
          principals.map(({ id }) => id),
        );
        for (const { id, label } of data.principalOptions)
          expect(label).toContain(principals.find((row) => row.id === id)!.name);
      }),
      { numRuns: 12, examples: [[25, null]] },
    );
  });

  it("offers every operation of the factory's unrevoked tool revisions when approving a grant", async () => {
    const count = fc.oneof(fc.nat(150), fc.constantFrom(500, 501, 1001));
    await fc.assert(
      fc.asyncProperty(count, async (total) => {
        const revisions = range(total).map((slot) => ({
          id: uuid(5, slot),
          created_at: new Date(Date.UTC(2026, 0, 1, 0, slot)).toISOString(),
          factory_mcp_servers: { name: "Tracker" },
          operation_names: ["read", "write"],
          revision_number: slot,
        }));
        const revoked = {
          ...revisions[0],
          id: uuid(5, 9999),
          created_at: "2026-06-01T00:00:00.000Z",
          revoked_at: "2026-06-02T00:00:00.000Z",
        };
        const data = await loadGovernance(
          scopeOver({
            factory_mcp_server_revisions: [
              revoked,
              ...revisions.map((revision) => ({ ...revision, revoked_at: null })),
            ],
          }),
          {},
        );
        expect(data.toolOptions.map(({ label }) => label).sort()).toEqual(
          range(total)
            .flatMap((slot) => [`Tracker · v${slot} · read`, `Tracker · v${slot} · write`])
            .sort(),
        );
      }),
      { numRuns: 10, examples: [[101]] },
    );
  });

  const repositories = range(12).map((slot) => ({
    id: uuid(2, slot),
    full_name: `example/repository-${slot}`,
    is_archived: slot % 3 === 0,
  }));
  const policies = range(130).map((slot) => ({
    id: uuid(3, slot),
    revision: slot,
    requirements: {},
  }));
  const revisions = range(130).map((slot) => ({
    id: uuid(4, slot),
    revision_number: slot,
    created_at: slot,
    operation_names: ["read", "write"],
    revoked_at: slot % 5 === 0 ? "2026-01-01T00:00:00Z" : null,
    factory_mcp_servers: { name: "Tracker" },
  }));
  const agents = range(8).map((slot) => ({ id: uuid(5, slot), name: `Agent ${slot}` }));
  const some = (rows: Row[]) => fc.constantFrom(...rows.map(({ id }) => id));
  const principals = range(50).map(principal);
  const authority = fc.record({
    service_principal_id: some(principals),
    github_repository_id: some(repositories),
    read_context_repository_ids: fc.uniqueArray(some(repositories), { maxLength: 3 }),
    execution_policy_revision_id: some(policies),
    tool_ids: fc.uniqueArray(
      fc.tuple(some(revisions), fc.constantFrom("read", "write")).map((parts) => parts.join("/")),
      { maxLength: 3 },
    ),
  });
  const binding = fc.record({ agentId: some(agents), principalId: some(principals) });
  const world = fc
    .record({
      grants: fc.array(authority, { minLength: 8, maxLength: 25 }),
      events: fc.array(fc.record({ detail: authority, agentId: some(agents) }), { maxLength: 5 }),
      bindings: fc.array(binding, { maxLength: 4 }),
      afterPrincipal: fc.option(some(principals)),
      afterGrant: fc.option(fc.integer({ min: 1, max: 10 })),
      listed: fc.subarray(repositories, { maxLength: 6 }),
    })
    .map(({ events, grants, bindings, ...rest }) => ({
      ...rest,
      events: events.map(({ agentId, detail }) => ({
        action: "execution_grant.approved",
        detail: { ...detail, agentId },
      })),
      grants: grants.map((grant, index) => ({
        ...grant,
        id: uuid(6, index + 1),
        version: 1,
        command_scopes: [],
        revoked_at: null,
        expires_at: "2099-01-01T00:00:00Z",
      })),
      bindings: bindings.map(({ agentId: factory_agent_id, principalId }, index) => ({
        id: uuid(7, index + 1),
        factory_agent_id,
        execution_grant_id: uuid(6, 1),
        service_principal_id: principalId,
        agent_provider: "codex",
        revoked_at: null,
      })),
    }));

  // Fix: 96a1e40e (#830)
  it("names everything the listed grants, credentials and audit events refer to, whichever pages and choices are loaded", async () => {
    await fc.assert(
      fc.asyncProperty(world, async (shown) => {
        pageReads.events = shown.events;
        pageReads.repositories = shown.listed;
        const scope = scopeOver({
          service_principals: principals,
          factory_execution_grants: shown.grants,
          github_repositories: repositories,
          execution_policy_revisions: policies,
          factory_mcp_server_revisions: revisions,
          factory_agents: agents,
          read_factory_credential_ownership: shown.bindings,
        });
        const data = await loadGovernance(scope, {
          afterPrincipal: shown.afterPrincipal ?? undefined,
          afterGrant: shown.afterGrant ? uuid(6, shown.afterGrant) : undefined,
        });
        const agentName = (id: string) => data.evidence.agents.find((row) => row.id === id)?.name;
        const records = [
          ...data.grantList.entries,
          ...(data.audit.events as (FactoryAuditEvent & (typeof shown.events)[number])[]).map(
            ({ detail }) => detail,
          ),
        ];
        const unnamed: Record<string, string[]> = {
          principals: [
            ...records.map((record) => record.service_principal_id),
            ...data.bindings.map((binding) => binding.principalId),
          ].filter((id) => principalName(data, id) !== principals.find((p) => p.id === id)?.name),
          repositories: records
            .flatMap((record) => [
              record.github_repository_id,
              ...record.read_context_repository_ids,
            ])
            .filter((id) => {
              const { full_name } = repositories.find((row) => row.id === id)!;
              return !repositoryName(data, id)?.startsWith(full_name);
            }),
          policies: records
            .map((record) => record.execution_policy_revision_id)
            .filter((id) => !data.evidence.policies.some((row) => row.id === id)),
          tools: records.flatMap((record) => record.tool_ids).filter((id) => !toolName(data, id)),
          agents: [
            ...data.bindings.map((binding) => binding.agentId),
            ...shown.events.map(({ detail }) => detail.agentId),
          ].filter((id) => !agentName(id)),
        };
        expect(unnamed).toEqual({
          agents: [],
          policies: [],
          principals: [],
          repositories: [],
          tools: [],
        });
      }),
      { numRuns: 25 },
    );
  });
});

describe("loadGovernanceEvidence", () => {
  // Fix: eca37af3 (#922)
  it("counts a grant as active only in an active factory, while it is unrevoked and expires after the read", async () => {
    const asOf = Date.parse("2026-06-01T12:00:00Z");
    const grant = fc.record({
      revoked: fc.boolean(),
      remaining: fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ min: -1e9, max: 1e9 })),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("active" as const, "archived" as const),
        fc.array(grant, { maxLength: 6 }),
        async (status, grants) => {
          // One grant that nothing but its factory can make inactive.
          const all = [{ revoked: false, remaining: 1000 }, ...grants];
          const { dependencies } = await loadGovernanceEvidence(scopeOver({}, status), {
            asOf,
            bindings: [],
            events: [],
            visibleGrants: all.map(({ remaining, revoked }, index) => ({
              id: uuid(6, index),
              service_principal_id: uuid(1, 1),
              github_repository_id: uuid(2, 1),
              read_context_repository_ids: [],
              tool_ids: [],
              execution_policy_revision_id: uuid(3, 1),
              version: 1,
              revoked_at: revoked ? "2026-05-01T00:00:00Z" : null,
              expires_at: new Date(asOf + remaining).toISOString(),
            })),
          });
          const active = all.flatMap(({ remaining, revoked }, index) =>
            status === "active" && !revoked && remaining > 0 ? [uuid(6, index)] : [],
          );
          expect(Object.keys(dependencies).sort()).toEqual(active);
        },
      ),
      { numRuns: 40, examples: [["archived", []]] },
    );
  });
});
