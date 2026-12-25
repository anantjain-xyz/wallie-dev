// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  onboardingData,
  profile,
  repository,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import { capabilityNames } from "@/features/onboarding/check-presentation";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { StepErrorBoundary } from "@/features/onboarding/steps/active-step";
import PipelineStep from "@/features/onboarding/steps/pipeline-step";
import RepositoryAnalysisStep from "@/features/onboarding/steps/repository-step";
import RuntimeStep from "@/features/onboarding/steps/runtime-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import VerifyStep from "@/features/onboarding/steps/verify-step";
import type { SessionPipeline } from "@/features/sessions/types";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeEach(() => {
  // React logs every error that reaches the boundary.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Capability = keyof typeof capabilityNames;
type Failure = { detail: string; status: number | null };

/** An internal message with an unmistakable word in it; a null status is a lost request. */
const failureArbitrary = fc
  .record({
    status: fc.oneof(fc.constant(null), fc.constantFrom(400, 401, 403, 404, 409, 422, 500, 503)),
    template: fc.constantFrom(
      (word: string) => `duplicate key value violates unique constraint "${word}"`,
      (word: string) => `Cannot read properties of undefined (reading '${word}')`,
      (word: string) => `${word}.`,
    ),
    word: fc.stringMatching(/^zq[a-z]{8,16}$/),
  })
  .map(({ status, template, word }) => ({ detail: template(word), status, word }));

function failRequests({ detail, status }: Failure) {
  vi.stubGlobal("fetch", async () => {
    if (status === null) throw new Error(detail);
    return Response.json({ error: detail }, { status });
  });
}

const settle = () => act(async () => undefined);

/** The page repeats some actions, in the footer and in the checks table; both run the same code. */
async function click(name: string) {
  await act(async () => fireEvent.click(screen.getAllByRole("button", { name })[0]!));
}

let footer: OnboardingStepActionState | null = null;

function stepProps(data: OnboardingStepProps["data"]) {
  return {
    data,
    isSaving: false,
    onDataChange: () => undefined,
    onSelectStep: () => undefined,
    onStepActionStateChange: (state: OnboardingStepActionState | null) => {
      footer = state;
    },
  } as unknown as OnboardingStepProps;
}

function renderRepositoryStep(withCommands: boolean) {
  const data = verificationData();
  data.github.primaryProfile = null;
  data.github.repositories = [
    repository("repo-a", {
      profile: withCommands ? profile("repo-a", { isPrimary: false }) : null,
    }),
  ];
  Object.assign(data.setupHealth, buildRepositorySetupHealth(data.github, "repo-a"));
  data.github.installation = {
    appId: 1,
    id: "installation-1",
    installationId: 1,
    installationUrl: "https://github.com/settings/installations/1",
    permissions: {},
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
  render(
    <OverlayProvider>
      <RepositoryAnalysisStep {...stepProps(data)} />
    </OverlayProvider>,
  );
}

/** Not the seeded Plan and Build pair, so the step opens its stage editor. */
function customPipeline(): SessionPipeline {
  const stage = {
    anyoneCanApprove: true,
    approverMemberIds: [],
    description: "Design stage",
    id: "stage-draft",
    name: "Draft",
    pipelineId: "pipeline-1",
    position: 1,
    promptTemplateMd: "Draft prompt",
    slug: "draft",
  };
  return {
    id: "pipeline-1",
    isDefault: true,
    name: "Default",
    operatingRulesMd: "",
    stages: [stage],
  };
}

function verifiedData() {
  const data = verificationData();
  data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("success");
  return data;
}

/** Each place that can fail: what it still tells the person, and how to make it fail. */
const surfaces: Record<string, [string, (failure: Failure) => Promise<void> | void]> = {
  "a step that throws while rendering": [
    "This setup step couldn’t load",
    ({ detail }) => {
      function BrokenStep(): never {
        throw new Error(detail);
      }
      render(
        <StepErrorBoundary onRetry={() => undefined} step="verify">
          <BrokenStep />
        </StepErrorBoundary>,
      );
    },
  ],
  "analyzing a repository": [
    "Couldn’t analyze the repository.",
    async (failure) => {
      failRequests(failure);
      renderRepositoryStep(false);
      await click("Analyze repository");
    },
  ],
  "saving setup commands": [
    "Couldn’t save the setup commands.",
    async (failure) => {
      failRequests(failure);
      renderRepositoryStep(true);
      await click("Save commands");
    },
  ],
  "saving the pipeline": [
    "Your edits are still here.",
    async (failure) => {
      failRequests(failure);
      render(
        <OverlayProvider>
          <PipelineStep {...stepProps(onboardingData({ pipeline: customPipeline() }))} />
        </OverlayProvider>,
      );
      const name = document.querySelector("#pipeline-stage-0-name")!;
      fireEvent.change(name, { target: { value: "Design" } });
      await act(async () => void (await footer?.onBeforeContinue?.()));
    },
  ],
  "saving agent settings": [
    "Couldn’t save agent settings.",
    async (failure) => {
      failRequests(failure);
      const data = onboardingData();
      render(
        <OverlayProvider>
          <RuntimeStep {...stepProps(data)} />
        </OverlayProvider>,
      );
      fireEvent.click(screen.getByText("Concurrency, stall timeout and retries"));
      fireEvent.change(screen.getByLabelText("Max retries"), { target: { value: "8" } });
      await act(async () => void (await footer?.onBeforeContinue?.()));
    },
  ],
  "starting verification": [
    "Couldn’t start verification.",
    async (failure) => {
      failRequests(failure);
      render(<VerifyStep {...stepProps(verificationData())} />);
      fireEvent.submit(document.querySelector("form#onboarding-verification")!);
      await settle();
    },
  ],
  "following a running verification": [
    "Couldn’t refresh verification status.",
    async (failure) => {
      vi.useFakeTimers();
      failRequests(failure);
      const data = verificationData();
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
      render(<VerifyStep {...stepProps(data)} />);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
    },
  ],
  "saving setup progress": [
    "Couldn’t update setup progress.",
    async (failure) => {
      failRequests(failure);
      const data = verificationData();
      data.onboarding.currentStep = "sandbox";
      render(<OnboardingPageClient initialData={data} />);
      await click("Back");
    },
  ],
  "finishing setup": [
    "Couldn’t confirm that setup finished",
    async (failure) => {
      failRequests(failure);
      await renderVerifiedPage();
      await click("Finish and open a session");
    },
  ],
  "refreshing the checks": [
    "Couldn’t refresh setup.",
    async (failure) => {
      failRequests({ detail: "Unavailable.", status: 500 });
      await renderVerifiedPage();
      await click("Finish and open a session");
      failRequests(failure);
      await click("Refresh checks");
    },
  ],
};

async function renderVerifiedPage() {
  render(<OnboardingPageClient initialData={verifiedData()} />);
  // The page loads the Verify step with next/dynamic; this file already imported it.
  await screen.findByRole("button", { name: "Finish and open a session" }, { timeout: 10_000 });
}

describe("a failure during setup", () => {
  // Fix: 50b65470 (#929)
  it.each(Object.keys(surfaces))(
    "is reported without the server’s or the exception’s own text: %s",
    async (surface) => {
      const [reported, fail] = surfaces[surface]!;
      await fc.assert(
        fc.asyncProperty(failureArbitrary, async ({ word, ...failure }) => {
          try {
            await fail(failure);
            const alerts = screen.getAllByRole("alert").map(({ textContent }) => textContent);
            expect(alerts.join("\n")).toContain(reported);
            expect(document.body.textContent).not.toContain(word);
          } finally {
            cleanup();
            vi.useRealTimers();
            vi.unstubAllGlobals();
          }
        }),
        { numRuns: 15 },
      );
    },
  );

  // Fix: 50b65470 (#929)
  it("keeps what the last sandbox check or connection test recorded off the Verify step, naming the failed check instead", () => {
    const capabilityArbitrary = fc.constantFrom(...(Object.keys(capabilityNames) as Capability[]));
    fc.assert(
      fc.property(
        failureArbitrary,
        fc.uniqueArray(capabilityArbitrary, { maxLength: 3 }),
        fc.constantFrom<"check" | "connection">("check", "check", "connection"),
        ({ detail, word }, failedCapabilities, recordedBy) => {
          const data = verificationData();
          if (recordedBy === "check") {
            data.setupHealth.latestSandboxCapabilityCheck = {
              ...verificationCheck("error"),
              capabilities: Object.fromEntries(
                failedCapabilities.map((name) => [name, { detail, ok: false }]),
              ),
              errorText: detail,
            };
          } else {
            data.setupHealth.sandboxConnection = {
              ...data.setupHealth.sandboxConnection,
              connected: false,
              lastValidationError: detail,
              status: "error",
            };
          }
          render(<VerifyStep {...stepProps(data)} />);
          try {
            const page = document.body.textContent;
            expect(page).not.toContain(word);
            expect(page).toContain(
              recordedBy === "connection"
                ? "Wallie couldn’t validate the saved"
                : failedCapabilities.length
                  ? `${capabilityNames[failedCapabilities[0]!]} didn’t pass.`
                  : "Verification didn’t pass.",
            );
            if (recordedBy === "check") {
              expect(page!.split("This check didn’t pass.")).toHaveLength(
                failedCapabilities.length + 1,
              );
            }
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
