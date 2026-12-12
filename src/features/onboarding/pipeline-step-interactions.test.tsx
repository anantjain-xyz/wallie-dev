// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import PipelineStep from "@/features/onboarding/steps/pipeline-step";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import type { SessionPipeline } from "@/features/sessions/types";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/features/onboarding/steps/active-step", () => ({
  ActiveOnboardingStep: (props: OnboardingStepProps & { step: string }) =>
    props.step === "pipeline" ? <PipelineStep {...props} /> : <p>Editing {props.step}</p>,
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function planBuildPipeline(): SessionPipeline {
  const stage = (slug: string, name: string, position: number) => ({
    anyoneCanApprove: true,
    approverMemberIds: [],
    description: `${name} stage`,
    id: `stage-${slug}`,
    name,
    pipelineId: "pipeline-1",
    position,
    promptTemplateMd: `${name} prompt`,
    slug,
  });
  return {
    id: "pipeline-1",
    isDefault: true,
    name: "Default",
    operatingRulesMd: "",
    stages: [stage("plan", "Plan", 1), stage("build", "Build", 2)],
  };
}

describe("onboarding pipeline step", () => {
  it("re-enables navigation after saving customized stages", async () => {
    const pipeline = planBuildPipeline();
    const data = onboardingData({ pipeline });
    fetchMock.mockResolvedValueOnce(Response.json({ pipeline })).mockResolvedValueOnce(
      Response.json({
        kind: "onboarding-mutation",
        onboarding: {
          ...data.onboarding,
          completedSteps: [...data.onboarding.completedSteps, "pipeline"],
          updatedAt: "2026-05-16T18:05:00.000Z",
        },
      }),
    );
    render(<OnboardingPageClient initialData={data} />);

    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Customize stages" })),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save pipeline" })));

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/workspaces/workspace-1/pipeline",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/workspaces/workspace-1/onboarding",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(screen.queryByRole("button", { name: "Save pipeline" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Customize stages" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Exit setup" })).toBeEnabled();
  });
});
