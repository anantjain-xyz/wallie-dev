import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import type { FactoryAuditEvent } from "@/lib/factories/audit";
import type { Database, Json } from "@/lib/supabase/database.types";

import { GovernanceAudit } from "./governance-audit";
import { loadGovernance, type GovernanceScope } from "./governance-data";

const page = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock("@/lib/factories/audit", () => ({
  readFactoryAuditPage: async () => ({ events: page.events, nextCursor: null }),
}));
vi.mock("@/lib/factory-definitions/authority", () => ({
  loadFactoryDefinitionRepositories: async () => [],
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
  selectCurrentFactoryActivation: async () => ({ data: null, error: null }),
}));

const id = (slot: number) => `48000000-b955-4d48-b776-${String(slot).padStart(12, "0")}`;
const [workspaceId, factoryId, bindingId, grantId, agentId, principalId, revisionId] = [
  1, 2, 3, 4, 5, 6, 7,
].map(id);

const credential = {
  bindingId,
  version: 1,
  servicePrincipalId: principalId,
  factoryAgentId: agentId,
  executionGrantId: grantId,
  agentProvider: "codex",
  openCodeProviderId: null,
};
const mcp = { bindingId, revisionId, grantId, agentId };

let historyReads: URL[] = [];
beforeEach(() => {
  historyReads = [];
});

function scope(createdEvents: { action: string; detail: Json }[]): GovernanceScope {
  const tables: Record<string, unknown[]> = {
    factory_audit_events: createdEvents.map(({ detail }) => ({ detail })),
    factory_agents: [{ id: agentId, name: "Builder" }],
    factory_execution_grants: [
      {
        id: grantId,
        service_principal_id: principalId,
        github_repository_id: id(8),
        read_context_repository_ids: [],
        tool_ids: [],
        command_scopes: [],
        execution_policy_revision_id: id(9),
        version: 1,
        revoked_at: null,
        expires_at: "2099-01-01T00:00:00Z",
      },
    ],
    service_principals: [{ id: principalId, name: "Release runner", slug: "release-runner" }],
    github_repositories: [{ id: id(8), full_name: "example/releases", is_archived: false }],
    factory_mcp_server_revisions: [
      {
        id: revisionId,
        revision_number: 2,
        operation_names: ["read"],
        factory_mcp_servers: { name: "Tracker" },
      },
    ],
  };
  return {
    workspaceId,
    workspaceSlug: "acme",
    actorUserId: id(10),
    isOperator: true,
    factory: {
      id: factoryId,
      isDefault: false,
      name: "Finance",
      status: "active",
      canManage: true,
    },
    supabase: createClient<Database>("https://governance.example.test", "key", {
      auth: { persistSession: false },
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          const table = url.pathname.split("/").at(-1)!;
          if (table === "factory_audit_events") historyReads.push(url);
          return Response.json(tables[table] ?? []);
        },
      },
    }),
  };
}

async function show(
  event: Pick<FactoryAuditEvent, "action" | "detail">,
  createdEvents: { action: string; detail: Json }[],
  focused: boolean,
) {
  page.events = [
    {
      ...event,
      id: "7",
      actor_member_id: null,
      subject_member_id: null,
      factory_id: factoryId,
      created_at: "2026-12-01T00:00:00Z",
    },
  ];
  const governance = scope(createdEvents);
  const source = focused ? ({ kind: "event", id: "7" } as const) : undefined;
  const data = await loadGovernance(governance, { source });
  return renderToStaticMarkup(<GovernanceAudit data={data} scope={governance} source={source} />)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

it("names the agent and grant of a credential binding revoked before revocations recorded them", async () => {
  const revoked = { action: "credential_binding.revoked", detail: { bindingId, version: 2 } };
  const created = [{ action: "credential_binding.created", detail: credential }];
  expect(await show(revoked, created, false)).toContain("· Builder · codex · v2");
  expect(historyReads).toHaveLength(1);
  const { searchParams } = historyReads[0];
  expect(searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
  expect(searchParams.get("factory_id")).toBe(`eq.${factoryId}`);
  expect(searchParams.get("detail->>bindingId")).toBe(`in.(${bindingId})`);

  const card = await show(revoked, created, true);
  expect(card).toContain("Builder (current name) · codex");
  expect(card).toContain("Release runner · example/releases (current grant)");
  expect(card).toContain("Recorded version 2");
});

it("names the agent and grant of an MCP credential revoked before revocations recorded them", async () => {
  const card = await show(
    { action: "mcp_secret_binding.revoked", detail: { bindingId, revisionId } },
    [{ action: "mcp_secret_binding.created", detail: mcp }],
    true,
  );
  expect(card).toContain("Agent Builder (current name)");
  expect(card).toContain("Release runner · example/releases (current grant)");
});

it("reads a revocation that names its agent and grant without looking anything up", async () => {
  const row = await show(
    { action: "credential_binding.revoked", detail: { ...credential, version: 2 } },
    [],
    false,
  );
  expect(row).toContain("· Builder · codex · v2");
  expect(historyReads).toHaveLength(0);
});

it("still says the agent is unavailable when no record names it", async () => {
  const revoked = { action: "credential_binding.revoked", detail: { bindingId, version: 2 } };
  expect(await show(revoked, [], false)).toContain(
    "Historical agent unavailable · Credential binding · v2",
  );
});
