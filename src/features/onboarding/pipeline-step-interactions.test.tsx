// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { stepFooter as footer } from "@/features/onboarding/step-footer.fixtures";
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

function mutation(data: ReturnType<typeof onboardingData>, currentStep: string) {
  return Response.json({
    kind: "onboarding-mutation",
    onboarding: {
      ...data.onboarding,
      completedSteps: [...data.onboarding.completedSteps, "pipeline"],
      currentStep,
      updatedAt: "2026-05-16T18:05:00.000Z",
    },
  });
}

function requests() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    method: init?.method,
    url,
  }));
}

function renderSetup(data: ReturnType<typeof onboardingData>, defaultPipelineHref?: string) {
  return render(
    <OverlayProvider>
      <OnboardingPageClient defaultPipelineHref={defaultPipelineHref} initialData={data} />
    </OverlayProvider>,
  );
}

const definitionHref = "/w/northwind/definition?factory=factory-1";

describe("onboarding pipeline step", () => {
  it("keeps Plan → Build from the footer on the first run", async () => {
    const data = onboardingData({ pipeline: planBuildPipeline() });
    fetchMock.mockResolvedValueOnce(mutation(data, "linear"));
    renderSetup(data, definitionHref);

    expect(screen.queryByRole("button", { name: /Keep Plan/ })).not.toBeInTheDocument();
    // B9: the definition editor is unrelated to a first review, and the name is noise.
    expect(screen.queryByRole("link", { name: /Edit stages|Open Default pipeline/ })).toBeNull();
    expect(screen.queryByText("Default")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Customize stages" })).toBeEnabled();

    await act(async () =>
      fireEvent.click(footer().getByRole("button", { name: "Continue with Plan → Build" })),
    );

    expect(requests()).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({ action: "continue", step: "pipeline" }),
        method: "PATCH",
      }),
    ]);
    expect(screen.getByText("Editing linear")).toBeVisible();
  });

  it("saves customized stages and advances from the footer's Save and continue", async () => {
    const pipeline = planBuildPipeline();
    const data = onboardingData({ pipeline });
    const saved = structuredClone(pipeline);
    saved.stages[0]!.promptTemplateMd = "Plan it differently.";
    fetchMock
      .mockResolvedValueOnce(Response.json({ pipeline: saved }))
      .mockResolvedValueOnce(mutation(data, "linear"));
    renderSetup(data);

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Customize stages" })),
    );
    expect(document.getElementById("pipeline-stage-0-name")).toHaveFocus();
    // Setup edits the one default pipeline: no name field unless it needs fixing.
    expect(screen.queryByRole("textbox", { name: /Pipeline name/ })).not.toBeInTheDocument();
    expect(footer().getByRole("button", { name: "Continue with Plan → Build" })).toBeEnabled();
    fireEvent.change(document.getElementById("pipeline-stage-0-prompt")!, {
      target: { value: "Plan it differently." },
    });
    await act(async () =>
      fireEvent.click(footer().getByRole("button", { name: "Save and continue" })),
    );

    expect(requests()).toEqual([
      expect.objectContaining({ method: "PUT", url: "/api/workspaces/workspace-1/pipeline" }),
      expect.objectContaining({
        body: expect.objectContaining({ action: "continue", step: "pipeline" }),
        method: "PATCH",
      }),
    ]);
    // No discard prompt: the footer saved the draft. Navigation is free again (B2).
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByText("Editing linear")).toBeVisible();
    expect(footer().getByRole("button", { name: "Back" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Exit setup" })).toBeEnabled();
  });

  it("shows the summary, not a refused editor, when a stage's listed approvers all left", () => {
    const pipeline = planBuildPipeline();
    pipeline.stages[1] = { ...pipeline.stages[1]!, anyoneCanApprove: false, approversLeft: true };
    renderSetup(onboardingData({ pipeline }));

    expect(screen.getByRole("button", { name: "Customize stages" })).toBeEnabled();
    expect(
      screen.getByText(/because everyone chosen for this stage left the workspace/),
    ).toBeVisible();
  });

  it("lets the in-step Save only save", async () => {
    const pipeline = planBuildPipeline();
    const saved = structuredClone(pipeline);
    saved.stages[1]!.promptTemplateMd = "Build it.";
    fetchMock.mockResolvedValueOnce(Response.json({ pipeline: saved }));
    renderSetup(onboardingData({ pipeline }));

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Customize stages" })),
    );
    fireEvent.change(document.getElementById("pipeline-stage-1-prompt")!, {
      target: { value: "Build it." },
    });
    // The footer is the primary action; the in-step Save is secondary.
    const save = screen.getByRole("button", { name: "Save pipeline" });
    expect(save).toHaveClass("ui-button");
    expect(save).not.toHaveClass("ui-button-primary");
    await act(async () => fireEvent.click(save));

    expect(requests()).toEqual([expect.objectContaining({ method: "PUT" })]);
    expect(screen.getByRole("heading", { name: "Review pipeline" })).toBeVisible();
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
    expect(footer().getByRole("button", { name: "Continue with Plan → Build" })).toBeEnabled();
  });

  it("keeps Continue disabled with a reason while the draft has validation errors", async () => {
    renderSetup(onboardingData({ pipeline: planBuildPipeline() }));

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Customize stages" })),
    );
    fireEvent.change(document.getElementById("pipeline-stage-1-prompt")!, {
      target: { value: "  " },
    });
    await act(async () =>
      fireEvent.click(footer().getByRole("button", { name: "Save and continue" })),
    );

    const next = footer().getByRole("button", { name: "Save and continue" });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription("Fix the highlighted pipeline fields to continue.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns from customizing to Plan → Build when the person cancels", async () => {
    renderSetup(onboardingData({ pipeline: planBuildPipeline() }));

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Customize stages" })),
    );
    fireEvent.change(document.getElementById("pipeline-stage-0-prompt")!, {
      target: { value: "Plan it differently." },
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" })),
    );

    expect(screen.queryByRole("button", { name: "Save pipeline" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Customize stages" })).toHaveFocus(),
    );
    expect(footer().getByRole("button", { name: "Continue with Plan → Build" })).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offers inline Edit stages and the Runtime & Releases editor on a revisit", async () => {
    const data = onboardingData({
      onboarding: { completedSteps: ["github", "repository", "pipeline"], currentStep: "pipeline" },
      pipeline: planBuildPipeline(),
    });
    renderSetup(data, definitionHref);

    expect(screen.getByRole("link", { name: "Edit stages in Runtime & Releases" })).toHaveAttribute(
      "href",
      `${definitionHref}#definition-field-stages`,
    );
    expect(screen.queryByText("Default")).not.toBeInTheDocument();
    expect(footer().getByRole("button", { name: "Continue" })).toBeEnabled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Edit stages" })));
    expect(screen.getByRole("button", { name: "Save pipeline" })).toBeVisible();
    expect(footer().getByRole("button", { name: "Continue" })).toBeEnabled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));

    await waitFor(() => expect(screen.getByRole("button", { name: "Edit stages" })).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
