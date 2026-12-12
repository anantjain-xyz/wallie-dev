import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import {
  configuredPipeline,
  onboardingData,
  profile,
  repository,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";

export default async function OnboardingPreview({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  const { state } = await searchParams;
  if (
    isProductionDeploy() ||
    !state ||
    !["ready", "stale", "member", "repository", "pipeline", "linear", "runtime", "finish"].includes(
      state,
    )
  )
    notFound();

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
