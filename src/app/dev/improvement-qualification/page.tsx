import { notFound } from "next/navigation";

import { Stepper } from "@/components/insights/lists";
import { Verdict } from "@/components/insights/verdict";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { isProductionDeploy } from "@/env/deploy";
import { improvementLifecycle } from "@/features/factory-proposals/improvement-lifecycle";
import { ImprovementQualification } from "@/features/factory-proposals/improvement-qualification";
import {
  suites,
  unfinishedReceipt,
} from "@/features/factory-proposals/improvement-qualification.fixtures";

/** A proposal's qualification while its trials run, or with `?state=paused` while they are paused. */
export default async function ImprovementQualificationFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { state } = await searchParams;
  const receipt = unfinishedReceipt(state === "paused" ? "paused" : "active");
  const { activationNumber } = receipt.base;
  const lifecycle = improvementLifecycle({
    proposal: {
      status: "compiled",
      baseCurrent: true,
      baseActivationNumber: activationNumber,
      revisionNumber: 1,
      edits: 2,
    },
    latestRevisionNumber: 1,
    historical: false,
    disposition: "open",
    factoryActive: true,
    canManage: true,
    workspaceOperator: true,
    hasFailureGroup: true,
    evidence: { support: 4, minimum: 3 },
    validation: receipt,
    publication: null,
    adoption: null,
    outcomes: null,
    activeRelease: receipt.base,
    canAdopt: false,
  });
  return (
    <PageContainer>
      <PageHeader
        actions={<Status {...lifecycle.status} />}
        actionsRightOnDesktop
        className="mb-6 sm:mb-6"
        description="A proposed change from a failure group."
        title="Ask the build agent to run the tests it changed"
      />
      <div className="space-y-8">
        <Verdict
          count={lifecycle.verdict.tone === "neutral" ? lifecycle.currentStep : undefined}
          detail={lifecycle.verdict.detail}
          headline={lifecycle.verdict.headline}
          tone={lifecycle.verdict.tone}
        />
        <section aria-label="Proposal summary" className="ui-sheet min-w-0 overflow-hidden">
          <Stepper label="Proposal lifecycle" steps={lifecycle.steps} />
        </section>
        <ImprovementQualification
          baseActivationNumber={activationNumber}
          canManage
          factoryId="fixture-factory"
          receipt={receipt}
          suites={suites}
          workspaceSlug="proof"
        />
      </div>
    </PageContainer>
  );
}
