import { notFound } from "next/navigation";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { UiPrimitivesShowcase } from "@/components/ui/ui-primitives-showcase";
import { isProductionDeploy } from "@/env/deploy";
import { GovernanceAudit } from "@/features/factory-governance/governance-audit";
import { PrincipalDetails } from "@/features/factory-governance/governance-resources";

const agentId = "00000000-0000-4000-8000-000000000003";

/** A credential attached to an agent and later revoked, newest first. */
function bindingEvents(factoryId: string, memberId: string) {
  const detail = {
    bindingId: "00000000-0000-4000-8000-000000000004",
    servicePrincipalId: "aabc2336-e8ee-47d9-a502-579ce2a7b529",
    factoryAgentId: agentId,
    executionGrantId: "00000000-0000-4000-8000-000000000005",
    agentProvider: "codex",
    openCodeProviderId: null,
  };
  const event = { actor_member_id: memberId, factory_id: factoryId, subject_member_id: null };
  return [
    {
      ...event,
      id: "2",
      action: "credential_binding.revoked",
      created_at: "2026-11-10T09:30:00.000Z",
      detail: { ...detail, version: 2 },
    },
    {
      ...event,
      id: "1",
      action: "credential_binding.created",
      created_at: "2026-11-08T14:05:00.000Z",
      detail: { ...detail, version: 1 },
    },
  ];
}

export default async function UiPrimitivesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  // Preview-reachable: NODE_ENV is always "production" on Vercel.
  if (isProductionDeploy()) notFound();

  if ((await searchParams).view === "governance") {
    const memberId = "00000000-0000-4000-8000-000000000001";
    const memberOptions = [
      { id: memberId, label: "Build operator", choiceLabel: "Build operator", active: true },
    ];
    const scope = {
      workspaceSlug: "proof",
      factory: {
        id: "00000000-0000-4000-8000-000000000002",
        name: "Default",
        status: "active" as const,
      },
    };
    return (
      <main id="main-content">
        <PageContainer>
          <PageHeader
            eyebrow="Governance · Service principals"
            title="Build service"
            description="Preview of a service principal detail sheet using synthetic data."
          />
          <section aria-labelledby="principal-details" className="ui-sheet">
            <h2 className="type-section-title px-4 pt-4 sm:px-5" id="principal-details">
              Principal details
            </h2>
            <PrincipalDetails
              scope={scope}
              data={{ memberOptions }}
              principal={{
                id: "aabc2336-e8ee-47d9-a502-579ce2a7b529",
                name: "Build service",
                slug: "build-service",
                created_by_member_id: memberId,
                created_at: "2026-11-08T14:00:00.000Z",
              }}
            />
          </section>
          <div className="mt-8">
            <GovernanceAudit
              scope={scope}
              data={{
                audit: { events: bindingEvents(scope.factory.id, memberId), nextCursor: null },
                evidence: {
                  agents: [{ id: agentId, name: "Builder" }],
                  clients: [],
                  dependencies: {},
                  grants: [],
                  mcpBindings: [],
                  policies: [],
                  principals: [],
                  repositories: [],
                  toolRevisions: [],
                },
                memberOptions,
                principalList: { entries: [] },
                repositoryOptions: [],
              }}
            />
          </div>
        </PageContainer>
      </main>
    );
  }

  return <UiPrimitivesShowcase />;
}
