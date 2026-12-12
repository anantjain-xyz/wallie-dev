import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import {
  profile,
  repository,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { NEW_WORKSPACE_AGENT_PROVIDER } from "@/lib/agent-config/contracts";

export default async function OnboardingPreview({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  const { state } = await searchParams;
  if (
    isProductionDeploy() ||
    !state ||
    !["ready", "stale", "member", "repository", "linear", "runtime", "finish"].includes(state)
  )
    notFound();

  const data = verificationData();
  if (state === "repository" || state === "linear" || state === "runtime" || state === "finish") {
    if (state === "finish") {
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    } else {
      data.onboarding.currentStep = state;
    }
    if (state === "runtime") {
      // A new workspace: the insert trigger saved only the provider, so the
      // model follows the catalog's recommendation.
      data.agentConfig = { agent_provider: NEW_WORKSPACE_AGENT_PROVIDER };
      data.setupHealth.agentConfig = {
        configured: true,
        configuredKeys: ["agent_provider"],
        status: "present",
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
