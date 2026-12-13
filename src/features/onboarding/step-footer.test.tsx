// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, useEffect, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  onboardingData,
  repository,
  sandboxStepData,
  verificationData,
} from "@/features/onboarding/fixtures";
import type {
  OnboardingStepActionState,
  StepFooterState,
} from "@/features/onboarding/footer-state";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { StepFooter } from "@/features/onboarding/step-footer";
import type { OnboardingStepProps } from "@/features/onboarding/steps/types";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

/**
 * The step under test: "real" renders the shipped step component, "fake" a step that
 * reports whatever the test sets in `harness.report`.
 */
const harness = vi.hoisted(() => ({
  dirty: false,
  mode: "fake" as "fake" | "real",
  report: null as OnboardingStepActionState | null,
}));

vi.mock("@/features/onboarding/steps/active-step", async () => {
  const [github, repositoryStep, linear, sandbox] = await Promise.all([
    import("@/features/onboarding/steps/github-step"),
    import("@/features/onboarding/steps/repository-step"),
    import("@/features/onboarding/steps/linear-step"),
    import("@/features/onboarding/steps/sandbox-step"),
  ]);
  const realSteps: Record<string, ComponentType<OnboardingStepProps>> = {
    github: github.default,
    linear: linear.default,
    repository: repositoryStep.default,
    sandbox: sandbox.default,
  };

  function FakeStep({ onDraftStateChange, onStepActionStateChange }: OnboardingStepProps) {
    useEffect(() => {
      if (harness.dirty) onDraftStateChange?.({ dirty: true, pending: false });
    }, [onDraftStateChange]);
    return harness.report ? (
      <ReportingStep onStepActionStateChange={onStepActionStateChange} state={harness.report} />
    ) : (
      <p>Step that has not reported</p>
    );
  }

  function ReportingStep({
    onStepActionStateChange,
    state,
  }: {
    onStepActionStateChange: OnboardingStepProps["onStepActionStateChange"];
    state: OnboardingStepActionState;
  }) {
    useReportStepActionState(onStepActionStateChange, state);
    return <p>Step that reported</p>;
  }

  return {
    ActiveOnboardingStep: ({
      items: _items,
      step,
      ...props
    }: OnboardingStepProps & { items: unknown; step: string }) => {
      void _items;
      return harness.mode === "real" && realSteps[step]
        ? createElement(realSteps[step], props)
        : createElement(FakeStep, props);
    },
  };
});

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  harness.dirty = false;
  harness.mode = "fake";
  harness.report = null;
  fetchMock.mockReset();
  // Steps may load supporting data on mount; leave those requests pending.
  fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function footer() {
  const element = document.querySelector<HTMLElement>("[data-onboarding-step-footer]");
  if (!element) throw new Error("The step footer was not rendered.");
  return within(element);
}

function renderSetup(data: WorkspaceOnboardingData) {
  return render(
    <PortalRootProvider>
      <OnboardingPageClient initialData={data} />
    </PortalRootProvider>,
  );
}

function stepData(step: WorkspaceOnboardingData["onboarding"]["currentStep"]) {
  return onboardingData({
    onboarding: {
      completedSteps: ["github", "repository", "pipeline"].filter((id) => id !== step) as Array<
        "github" | "repository" | "pipeline"
      >,
      currentStep: step,
    },
  });
}

function mutationResponse(data: WorkspaceOnboardingData, step: string) {
  return Response.json({
    kind: "onboarding-mutation",
    onboarding: {
      ...data.onboarding,
      currentStep: step,
      updatedAt: "2026-05-16T18:05:00.000Z",
    },
  });
}

function patchBodies() {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([, init]) => JSON.parse(String(init?.body)) as { action: string; step: string });
}

describe("StepFooter", () => {
  function renderFooter(state: StepFooterState) {
    const handlers = {
      onBack: vi.fn(),
      onContinue: vi.fn(),
      onReviewVerification: vi.fn(),
      onSkip: vi.fn(),
    };
    render(
      <StepFooter
        {...handlers}
        sessionsLink={<a href="/sessions">Back to sessions</a>}
        state={state}
      />,
    );
    return handlers;
  }

  it("lays out Back, then the reason, Skip and Continue, and links the reason to Continue", () => {
    const handlers = renderFooter({
      back: { disabled: false, pending: false },
      continue: {
        blockedReason: "Save a Linear API key to continue.",
        disabled: true,
        form: null,
        label: "Continue",
        pending: false,
        pendingLabel: "Saving…",
      },
      kind: "steps",
      skip: { disabled: false, label: "Skip Linear", pending: false },
    });

    const buttons = footer().getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      expect.stringContaining("Back"),
      expect.stringContaining("Skip Linear"),
      expect.stringContaining("Continue"),
    ]);
    const next = footer().getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription("Save a Linear API key to continue.");

    fireEvent.click(footer().getByRole("button", { name: "Skip Linear" }));
    fireEvent.click(footer().getByRole("button", { name: "Back" }));
    expect(handlers.onSkip).toHaveBeenCalledOnce();
    expect(handlers.onBack).toHaveBeenCalledOnce();
    expect(handlers.onContinue).not.toHaveBeenCalled();
  });

  it("enables Continue without a description when nothing blocks it", () => {
    const handlers = renderFooter({
      back: null,
      continue: {
        blockedReason: null,
        disabled: false,
        form: null,
        label: "Save and continue",
        pending: false,
        pendingLabel: "Saving…",
      },
      kind: "steps",
      skip: null,
    });

    const next = footer().getByRole("button", { name: "Save and continue" });
    expect(next).toBeEnabled();
    expect(next).not.toHaveAttribute("aria-describedby");
    expect(footer().queryByRole("button", { name: "Back" })).toBeNull();
    fireEvent.click(next);
    expect(handlers.onContinue).toHaveBeenCalledOnce();
  });

  it("shows the pending label on the action in flight", () => {
    renderFooter({
      back: { disabled: true, pending: false },
      continue: {
        blockedReason: null,
        disabled: true,
        form: null,
        label: "Verify setup",
        pending: true,
        pendingLabel: "Starting…",
      },
      kind: "steps",
      skip: null,
    });
    expect(footer().getByRole("button", { name: "Starting…" })).toBeDisabled();
  });

  it("submits the step's form in Continue's place instead of continuing", () => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const form = document.createElement("form");
    form.id = "step-form";
    form.addEventListener("submit", onSubmit);
    document.body.append(form);
    const handlers = renderFooter({
      back: null,
      continue: {
        blockedReason: null,
        disabled: false,
        form: "step-form",
        label: "Verify setup",
        pending: false,
        pendingLabel: "Starting…",
      },
      kind: "steps",
      skip: null,
    });

    const verify = footer().getByRole("button", { name: "Verify setup" });
    expect(verify).toHaveAttribute("type", "submit");
    expect(verify).toHaveAttribute("form", "step-form");
    fireEvent.click(verify);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(handlers.onContinue).not.toHaveBeenCalled();
    form.remove();
  });

  it("offers the verification review and sessions once setup has finished", () => {
    const handlers = renderFooter({
      action: null,
      disabled: false,
      kind: "completed",
      review: true,
    });
    fireEvent.click(footer().getByRole("button", { name: "Review verification" }));
    expect(handlers.onReviewVerification).toHaveBeenCalledOnce();
    expect(footer().getByRole("link", { name: "Back to sessions" })).toBeInTheDocument();
    expect(footer().queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });

  it("offers Save changes beside the review on a finished step with edits", () => {
    const save = {
      blockedReason: null,
      disabled: false,
      form: null,
      label: "Save changes",
      pending: false,
      pendingLabel: "Saving…",
    };
    const handlers = renderFooter({
      action: save,
      disabled: false,
      kind: "completed",
      review: true,
    });
    expect(footer().getByRole("button", { name: "Review verification" })).toBeInTheDocument();
    fireEvent.click(footer().getByRole("button", { name: "Save changes" }));
    expect(handlers.onContinue).toHaveBeenCalledOnce();
    cleanup();

    renderFooter({
      action: {
        ...save,
        blockedReason: "Fix the highlighted agent settings to continue.",
        disabled: true,
      },
      disabled: false,
      kind: "completed",
      review: true,
    });
    const button = footer().getByRole("button", { name: "Save changes" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Fix the highlighted agent settings to continue.");
  });

  it("puts the reviewed step's own action beside sessions once setup has finished", () => {
    const handlers = renderFooter({
      action: {
        blockedReason: null,
        disabled: false,
        form: null,
        label: "Refresh checks",
        pending: false,
        pendingLabel: "Refreshing…",
      },
      disabled: false,
      kind: "completed",
      review: false,
    });
    expect(footer().queryByRole("button", { name: "Review verification" })).toBeNull();
    expect(
      footer()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([expect.stringContaining("Refresh checks")]);
    fireEvent.click(footer().getByRole("button", { name: "Refresh checks" }));
    expect(handlers.onContinue).toHaveBeenCalledOnce();
    expect(footer().getByRole("link", { name: "Back to sessions" })).toBeInTheDocument();
  });

  it("renders nothing when hidden or empty", () => {
    const { container } = render(
      <StepFooter
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onReviewVerification={vi.fn()}
        onSkip={vi.fn()}
        sessionsLink={null}
        state={{ kind: "hidden" }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Setup shell footer", () => {
  it("keeps Continue disabled until the step reports", () => {
    renderSetup(stepData("sandbox"));

    const next = footer().getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    expect(next).not.toHaveAttribute("aria-describedby");
  });

  it("shows the reported reason beside a disabled Continue", () => {
    harness.report = { continueBlockedReason: "Connect a sandbox provider to continue." };
    renderSetup(stepData("sandbox"));

    const next = footer().getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription("Connect a sandbox provider to continue.");
    expect(footer().queryByRole("button", { name: /Skip/ })).toBeNull();
    expect(footer().getByRole("button", { name: "Back" })).toBeEnabled();
  });

  it("continues when the step reports nothing in the way", async () => {
    const data = stepData("sandbox");
    harness.report = { continueBlockedReason: null };
    fetchMock.mockResolvedValueOnce(mutationResponse(data, "runtime"));
    renderSetup(data);

    await act(async () => fireEvent.click(footer().getByRole("button", { name: "Continue" })));

    expect(patchBodies()).toEqual([
      expect.objectContaining({ action: "continue", step: "sandbox" }),
    ]);
  });

  it("uses the step's label and lets onBeforeContinue keep the person on the step", async () => {
    const data = stepData("sandbox");
    const onBeforeContinue = vi.fn(async () => false);
    harness.dirty = true;
    harness.report = {
      continueBlockedReason: null,
      continueLabel: "Save and continue",
      onBeforeContinue,
    };
    renderSetup(data);

    await act(async () =>
      fireEvent.click(footer().getByRole("button", { name: "Save and continue" })),
    );

    expect(onBeforeContinue).toHaveBeenCalledOnce();
    // The hook saves the draft itself, so there is nothing to discard.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(patchBodies()).toEqual([]);

    onBeforeContinue.mockResolvedValueOnce(true);
    fetchMock.mockResolvedValueOnce(mutationResponse(data, "runtime"));
    await act(async () =>
      fireEvent.click(footer().getByRole("button", { name: "Save and continue" })),
    );
    expect(patchBodies()).toEqual([expect.objectContaining({ action: "continue" })]);
  });

  it("asks before discarding unsaved changes when Continue has no save hook", async () => {
    harness.dirty = true;
    harness.report = { continueBlockedReason: null };
    renderSetup(stepData("sandbox"));

    await act(async () => fireEvent.click(footer().getByRole("button", { name: "Continue" })));

    expect(
      await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" }),
    ).toHaveTextContent("Unsaved changes on this step will be lost.");
    expect(patchBodies()).toEqual([]);
  });

  it("skips a skippable step from the footer", async () => {
    const data = stepData("linear");
    harness.report = {
      continueBlockedReason: "Save a Linear API key to continue.",
      skipLabel: "Skip Linear",
    };
    fetchMock.mockResolvedValueOnce(mutationResponse(data, "sandbox"));
    renderSetup(data);

    expect(footer().getByRole("button", { name: "Continue" })).toBeDisabled();
    await act(async () => fireEvent.click(footer().getByRole("button", { name: "Skip Linear" })));

    expect(patchBodies()).toEqual([expect.objectContaining({ action: "skip", step: "linear" })]);
  });

  it("runs a step's own primary action in Continue's place without advancing", async () => {
    const continueAction = vi.fn();
    harness.dirty = true;
    harness.report = {
      continueAction,
      continueBlockedReason: null,
      continueLabel: "Finish setup",
    };
    renderSetup(stepData("verify"));

    await act(async () => fireEvent.click(footer().getByRole("button", { name: "Finish setup" })));

    expect(continueAction).toHaveBeenCalledOnce();
    // The step owns what happens next, so there is no discard prompt and no progress update.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(patchBodies()).toEqual([]);
    expect(footer().getByRole("button", { name: "Back" })).toBeEnabled();
  });
});

describe("Setup steps report their footer state", () => {
  beforeEach(() => {
    harness.mode = "real";
  });

  it("GitHub: Continue is disabled with a reason until the App is installed", () => {
    renderSetup(onboardingData({ onboarding: { completedSteps: [], currentStep: "github" } }));

    expect(footer().getByRole("button", { name: "Continue" })).toHaveAccessibleDescription(
      "Install the GitHub App to continue.",
    );
    expect(footer().getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("GitHub: Continue opens once an active repository is synced", () => {
    const data = onboardingData({ onboarding: { completedSteps: [], currentStep: "github" } });
    data.github.installation = {
      appId: 123,
      id: "installation-1",
      installationId: 456,
      installationUrl: "https://github.com/settings/installations/456",
      permissions: {},
      suspended: false,
      targetName: "acme",
      targetType: "Organization",
      updatedAt: "2026-05-16T18:00:00.000Z",
    };
    data.github.repositories = [repository("repo-a")];
    renderSetup(data);

    expect(footer().getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("Repository: the zero state keeps a disabled Continue with its reason", () => {
    renderSetup(onboardingData({ onboarding: { completedSteps: [], currentStep: "repository" } }));

    expect(screen.getAllByRole("button", { name: "Connect GitHub" })).toHaveLength(1);
    expect(footer().getByRole("button", { name: "Continue" })).toHaveAccessibleDescription(
      "Connect GitHub to continue.",
    );
  });

  it("Linear: Skip and a disabled Continue live in the footer, not above the step", () => {
    renderSetup(stepData("linear"));

    expect(screen.getAllByRole("button", { name: "Skip Linear" })).toHaveLength(1);
    expect(footer().getByRole("button", { name: "Skip Linear" })).toBeEnabled();
    expect(footer().getByRole("button", { name: "Continue" })).toHaveAccessibleDescription(
      "Save a Linear API key to continue.",
    );
  });

  it("Sandbox: explains the disabled Continue until a provider is connected", () => {
    renderSetup(sandboxStepData());

    const next = footer().getByRole("button", { name: "Continue" });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription("Connect a sandbox provider to continue.");
  });

  it("Sandbox: Continue opens with the default provider connected", () => {
    const data = verificationData();
    data.onboarding.currentStep = "sandbox";
    renderSetup(data);

    const next = footer().getByRole("button", { name: "Continue" });
    expect(next).toBeEnabled();
    expect(next).not.toHaveAttribute("aria-describedby");
  });
});
