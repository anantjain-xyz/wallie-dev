import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import {
  profile,
  repository,
  sandboxStepData,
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
    ![
      "ready",
      "stale",
      "member",
      "repository",
      "linear",
      "runtime",
      "finish",
      "sandbox-new",
      "sandbox-e2b-not-default",
    ].includes(state)
  )
    notFound();

  if (state === "sandbox-new" || state === "sandbox-e2b-not-default") {
    const sandboxData = sandboxStepData(state === "sandbox-new" ? null : "e2b");
    return <OnboardingPageClient initialData={sandboxData} initialNow="2026-09-06T19:20:00.000Z" />;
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
