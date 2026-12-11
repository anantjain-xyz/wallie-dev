import { notFound } from "next/navigation";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { UiPrimitivesShowcase } from "@/components/ui/ui-primitives-showcase";
import { isProductionDeploy } from "@/env/deploy";
import { PrincipalDetails } from "@/features/factory-governance/governance-resources";

export default async function UiPrimitivesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  // Preview-reachable: NODE_ENV is always "production" on Vercel.
  if (isProductionDeploy()) notFound();

  if ((await searchParams).view === "governance") {
    const memberId = "00000000-0000-4000-8000-000000000001";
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
              scope={{
                workspaceSlug: "proof",
                factory: { id: "00000000-0000-4000-8000-000000000002", status: "active" },
              }}
              data={{
                memberOptions: [
                  {
                    id: memberId,
                    label: "Build operator",
                    choiceLabel: "Build operator",
                    active: true,
                  },
                ],
              }}
              principal={{
                id: "aabc2336-e8ee-47d9-a502-579ce2a7b529",
                name: "Build service",
                slug: "build-service",
                created_by_member_id: memberId,
                created_at: "2026-11-08T14:00:00.000Z",
              }}
            />
          </section>
        </PageContainer>
      </main>
    );
  }

  return <UiPrimitivesShowcase />;
}
