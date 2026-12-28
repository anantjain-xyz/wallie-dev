"use client";

import { useEffect, useState } from "react";

import { FactoryCapabilityProbe } from "@/features/factory-definition/capability-probe";
import { SandboxFactoryChecks } from "@/features/settings/sandbox-factory-checks";
import type {
  FactoryConnectionCheckRuntime,
  SandboxConnectionFactoryChecksResponse,
} from "@/lib/factory-definitions/connection-check-contracts";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

const id = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`;
const workspaceId = id(1);
const repository = { id: id(3), fullName: "northwind/storefront", isArchived: false };
const revision = "revision-2";
const claude = { provider: "claude-code", model: "claude-sonnet-4-6" } as const;
const codex = { provider: "codex", model: "gpt-5.5" } as const;
const listEndpoint = `/api/workspaces/${workspaceId}/sandbox-connections/e2b/factory-checks`;
const probeEndpoint = `/api/workspaces/${workspaceId}/factories/${id(5)}/definition/capability-check`;
const ignore = () => undefined;

const check = (
  value: number,
  agent: typeof claude | typeof codex,
  overrides: Partial<SandboxCapabilityCheckState> = {},
): SandboxCapabilityCheckState => ({
  agentModel: agent.model,
  agentProvider: agent.provider,
  capabilities: {},
  checkedAt: "2026-12-23T18:07:00.000Z",
  errorText: null,
  githubRepositoryId: repository.id,
  id: id(value),
  sandboxConnectionRevision: revision,
  sandboxProvider: "e2b",
  sandboxVercelProjectId: null,
  sandboxVercelTeamId: null,
  status: "success",
  ...overrides,
});

const passing = check(20, claude);
const stale = check(21, codex, { sandboxConnectionRevision: "revision-1" });
const failed = check(22, claude, {
  capabilities: { node: { ok: false, detail: "Node.js was not found." } },
  status: "error",
});

const stage = (value: number, slug: string, name: string) => ({
  id: id(value),
  slug,
  name,
  description: "",
  promptTemplateMd: `${name} the session.`,
  anyoneCanApprove: true,
  approverMemberIds: [],
});
const source: SerialFactoryDefinition = {
  schemaVersion: 1,
  kind: "serial",
  pipeline: id(2),
  repository: repository.id,
  sandboxProvider: "e2b",
  agent: {
    ...claude,
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
    maxTurns: 5,
  },
  executionPolicy: null,
  deliveryPolicy: null,
  skills: [],
  tools: [],
  operatingRulesMd: "",
  stages: [
    stage(10, "plan", "Plan"),
    { ...stage(11, "build", "Build"), agent: { ...codex, effort: null } },
  ],
};
const release: FactoryEditorDocument = {
  id: id(6),
  kind: "revision",
  createdAt: "2026-12-23T18:00:00Z",
  digest: "a992b1eb7b9824cb272f0c63c1592d7e6c2a4d2a6c9d330b621f9d5e931f4309",
  sourceDraftId: null,
  source,
  bundle: {
    schemaVersion: 1,
    kind: "serial",
    agent: source.agent,
    sandboxProvider: source.sandboxProvider,
    operatingRulesMd: "",
    pipelineId: source.pipeline,
    repositoryId: source.repository,
    executionPolicyRevisionId: null,
    deliveryPolicyRevisionId: null,
    skillIds: [],
    toolIds: [],
    operatingRuleStageIds: [],
    stages: source.stages.map((entry) => ({ ...entry, previousStageIds: [] })),
  },
};

function listResponse(unchecked: boolean): SandboxConnectionFactoryChecksResponse {
  const definition = (value: number, runtimes: FactoryConnectionCheckRuntime[]) => ({
    kind: "revision" as const,
    id: id(value),
    activationNumber: 4,
    repository: { id: repository.id, fullName: repository.fullName },
    runtimes,
  });
  return {
    connectionRevision: revision,
    hasFactoryDefinitions: true,
    factories: [
      {
        id: id(5),
        name: "Product factory",
        definitions: [
          definition(6, [
            {
              ...claude,
              isDefinitionAgent: true,
              stageNames: ["Plan"],
              latestCheck: unchecked ? null : passing,
            },
            {
              ...codex,
              isDefinitionAgent: false,
              stageNames: ["Build"],
              latestCheck: unchecked ? null : stale,
            },
          ]),
        ],
      },
      {
        id: id(7),
        name: "Support factory",
        definitions: [
          definition(8, [
            {
              ...claude,
              isDefinitionAgent: true,
              stageNames: ["Plan", "Build"],
              latestCheck: failed,
            },
          ]),
        ],
      },
    ],
  };
}

/** The real components, with the check requests answered from fixture data. */
export function SandboxChecksFixture({ unchecked }: { unchecked: boolean }) {
  const [ready, setReady] = useState(false);
  // The components fetch on mount, so they mount once the stand-in is in place.
  useEffect(() => {
    const realFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
      if (url.pathname === listEndpoint)
        return Promise.resolve(Response.json(listResponse(unchecked)));
      if (url.pathname === probeEndpoint && !init?.method) {
        const own = url.searchParams.get("agentProvider") === codex.provider ? stale : passing;
        return Promise.resolve(Response.json({ check: unchecked ? null : own }));
      }
      return realFetch(input, init);
    };
    const frame = requestAnimationFrame(() => setReady(true));
    return () => {
      cancelAnimationFrame(frame);
      window.fetch = realFetch;
    };
  }, [unchecked]);
  if (!ready) return null;
  return (
    <>
      <section className="space-y-3">
        <h2 className="text-xs font-medium tracking-wide text-muted uppercase">
          Integrations → Sandbox connections
        </h2>
        <SandboxFactoryChecks
          active
          canManage
          connectionRevision={revision}
          provider="e2b"
          providerLabel="E2B"
          setFlashMessage={ignore}
          workspaceId={workspaceId}
          workspaceSlug="northwind"
        />
      </section>
      <section className="space-y-3">
        <h2 className="text-xs font-medium tracking-wide text-muted uppercase">
          Factory → Sandbox check
        </h2>
        <FactoryCapabilityProbe
          canManage
          connectionRevision={revision}
          definitionEndpoint={probeEndpoint}
          repositories={[repository]}
          sandboxConnected
          setFlashMessage={ignore}
          target={release}
          workspaceId={workspaceId}
        />
      </section>
    </>
  );
}
