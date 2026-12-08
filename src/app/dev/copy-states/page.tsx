import { Suspense } from "react";
import { notFound } from "next/navigation";

import { ConsentForm } from "@/app/oauth/authorize/consent-form";
import { isProductionDeploy } from "@/env/deploy";
import {
  onboardingData,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { CopyStatesPreview } from "./preview-client";

/** Real recovery and onboarding surfaces, without auth or external writes. */
export default async function CopyStatesPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (isProductionDeploy()) notFound();
  const { state } = await searchParams;
  if (state === "oauth-technical") {
    return (
      <main id="main-content" className="mx-auto max-w-xl p-4 sm:p-8">
        <section className="ui-sheet min-w-0 space-y-4 p-5">
          <h1 className="type-section-title">OAuth consent · Preview</h1>
          <ConsentForm
            authorizationId="preview"
            technicalDetails={{
              issuer: "https://wallie.example",
              resource: "https://wallie.example/api/mcp/factories/build-and-review",
            }}
          >
            <p className="type-secondary text-muted">
              Synthetic authorization for checking technical details. No access can be granted.
            </p>
          </ConsentForm>
        </section>
      </main>
    );
  }
  const initialData =
    state === "onboarding-verify" || state === "onboarding-blocked"
      ? verificationData()
      : onboardingData();
  if (state === "onboarding-blocked") {
    initialData.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
  }
  return (
    <Suspense>
      <CopyStatesPreview
        onboarding={
          <OnboardingPageClient initialData={initialData} initialNow="2026-11-08T12:00:00.000Z" />
        }
      />
    </Suspense>
  );
}
