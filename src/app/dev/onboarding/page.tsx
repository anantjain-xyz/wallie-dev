import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import {
  configuredPipeline,
  onboardingData,
  profile,
  repository,
  sandboxStepData,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { OnboardingLoading } from "@/features/onboarding/onboarding-loading";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { StepLoading } from "@/features/onboarding/steps/step-loading";
import { NEW_WORKSPACE_AGENT_PROVIDER } from "@/lib/agent-config/contracts";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

export default async function OnboardingPreview({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  const { state } = await searchParams;
  if (
    isProductionDeploy() ||
    !state ||
    ![
      "ready",
      "stale",
      "member",
      "repository",
      "pipeline",
      "linear",
      "runtime",
      "finish",
      "sandbox-new",
      "sandbox-e2b-not-default",
      "loading",
      "step-loading",
    ].includes(state)
  )
    notFound();

  if (state === "sandbox-new" || state === "sandbox-e2b-not-default") {
    const sandboxData = sandboxStepData(state === "sandbox-new" ? null : "e2b");
    return <OnboardingPageClient initialData={sandboxData} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state === "loading") return <OnboardingLoading />;
  if (state === "step-loading") {
    return (
      <main className="mx-auto max-w-[944px] space-y-4 p-6" id="main-content">
        {WORKSPACE_ONBOARDING_STEPS.map((step) => (
          <div className="ui-sheet px-4 py-4 sm:px-8 sm:py-6" key={step}>
            <h2 className="type-label mb-4 text-muted">{step}</h2>
            <StepLoading step={step} />
          </div>
        ))}
      </main>
    );
  }

  if (state === "pipeline") {
    const [stage] = configuredPipeline.stages;
    const pipeline = {
      ...configuredPipeline,
      stages: [
        {
          ...stage!,
          anyoneCanApprove: true,
          id: "stage-plan",
          name: "Plan",
          position: 1,
          slug: "plan",
        },
        {
          ...stage!,
          anyoneCanApprove: true,
          id: "stage-build",
          name: "Build",
          position: 2,
          slug: "build",
        },
      ],
    };
    return (
      <OnboardingPageClient
        initialData={onboardingData({ pipeline })}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  const data = verificationData();
  if (state === "repository" || state === "linear" || state === "runtime" || state === "finish") {
    if (state === "finish") {
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    } else {
      data.onboarding.currentStep = state;
    }
    if (state === "runtime") {
      // A new workspace: the insert trigger seeded only the provider, so
      // nothing is saved yet and the model follows the catalog's recommendation.
      data.agentConfig = { agent_provider: NEW_WORKSPACE_AGENT_PROVIDER };
      data.setupHealth.agentConfig = {
        configured: false,
        configuredKeys: [],
        status: "missing",
        values: data.agentConfig,
      };
    }
    if (state === "repository") {
      const editable = repository("maple-docs", { profile: profile("maple-docs") });
      editable.onboarding.status = "ready";
      data.github.repositories.push(editable, repository("fern-web"));
    }
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  data.onboarding.status = "completed";
  data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
  data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
  if (state !== "ready") {
    data.setupHealth.latestSandboxCapabilityCheck.agentModel = "gpt-previous-model";
  }
  if (state === "member") {
    data.canManage = false;
    data.currentMember.role = "member";
    data.setupHealth.codexConnection.connected = false;
    data.setupHealth.codexConnection.status = "missing";
  }

  return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
}
