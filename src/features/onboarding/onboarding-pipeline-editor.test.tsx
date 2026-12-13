// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OnboardingPipelineEditor } from "@/features/onboarding/onboarding-pipeline-editor";
import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import type { SessionPipeline } from "@/features/sessions/types";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function pipeline(): SessionPipeline {
  const stage = (slug: string, name: string, position: number) => ({
    anyoneCanApprove: true,
    approverMemberIds: [],
    description: `${name} stage`,
    id: `stage-${slug}`,
    name,
    pipelineId: "pipeline-1",
    position,
    promptTemplateMd: `${name} the change.\nKeep it small.`,
    slug,
  });
  return {
    id: "pipeline-1",
    isDefault: true,
    name: "Default",
    operatingRulesMd: "Be honest.",
    stages: [stage("plan", "Plan", 1), stage("build", "Build", 2)],
  };
}

function renderEditor(
  props: Partial<Parameters<typeof OnboardingPipelineEditor>[0]> = {},
): ReturnType<typeof vi.fn<(state: OnboardingStepDraftState) => void>> {
  const onDraftStateChange = vi.fn<(state: OnboardingStepDraftState) => void>();
  render(
    <OverlayProvider>
      <OnboardingPipelineEditor
        canManage
        onCompleted={vi.fn(async () => true)}
        onDraftStateChange={onDraftStateChange}
        onRetryProgress={vi.fn(async () => true)}
        pipeline={pipeline()}
        workspaceId="workspace-1"
        workspaceMembers={[]}
        {...props}
      />
    </OverlayProvider>,
  );
  return onDraftStateChange;
}

function promptField(index: number) {
  return document.getElementById(`pipeline-stage-${index}-prompt`) as HTMLTextAreaElement;
}

function disclosureOf(element: HTMLElement) {
  return element.closest("details")!;
}

describe("OnboardingPipelineEditor", () => {
  it("collapses prompt templates and operating rules by default", () => {
    renderEditor();

    const prompts = screen.getAllByRole("textbox", { name: "Prompt template" });
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(disclosureOf(prompt)).not.toHaveAttribute("open");
      expect(within(disclosureOf(prompt)).getByText("2 lines")).toBeInTheDocument();
    }
    const rules = screen.getByRole("textbox", { name: "Operating rules" });
    expect(disclosureOf(rules)).not.toHaveAttribute("open");
    expect(within(disclosureOf(rules)).getByText("1 line")).toBeInTheDocument();
    // Stage names stay outside the disclosures.
    expect(document.getElementById("pipeline-stage-0-name")!.closest("details")).toBeNull();
    // Long prompts scroll inside a textarea capped at 320px.
    expect(prompts[0]).toHaveStyle({ maxHeight: "320px" });
    expect(rules).toHaveStyle({ maxHeight: "320px" });
  });

  it("opens the prompt template with a validation error and focuses it", async () => {
    vi.useFakeTimers();
    renderEditor();

    fireEvent.change(promptField(1), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await act(async () => vi.runAllTimers());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(disclosureOf(promptField(1))).toHaveAttribute("open");
    expect(disclosureOf(promptField(0))).not.toHaveAttribute("open");
    expect(promptField(1)).toHaveFocus();
    expect(promptField(1)).toHaveAccessibleDescription(/Build needs a prompt template\./);
  });

  it("reopens a closed prompt template when the person follows its validation link", async () => {
    vi.useFakeTimers();
    renderEditor();

    fireEvent.change(promptField(0), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await act(async () => vi.runAllTimers());
    const details = disclosureOf(promptField(0));
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(details).not.toHaveAttribute("open");

    fireEvent.click(screen.getByRole("link", { name: "Plan needs a prompt template." }));

    expect(details).toHaveAttribute("open");
    expect(promptField(0)).toHaveFocus();
  });

  it("shows Cancel only with unsaved edits and keeps the edits when the person keeps editing", async () => {
    const onDraftStateChange = renderEditor();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();

    fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(promptField(0)).toHaveValue("Plan it differently.");
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, pending: false });
  });

  it("reverts every edit when the person discards them", async () => {
    const onDraftStateChange = renderEditor();

    fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
    fireEvent.change(screen.getByRole("textbox", { name: "Operating rules" }), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "+ Add stage" }));
    expect(screen.getAllByRole("textbox", { name: "Prompt template" })).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getAllByRole("textbox", { name: "Prompt template" })).toHaveLength(2);
    expect(promptField(0)).toHaveValue("Plan the change.\nKeep it small.");
    expect(screen.getByRole("textbox", { name: "Operating rules" })).toHaveValue("Be honest.");
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves through onCancel, after confirming only when there are edits", async () => {
    const onCancel = vi.fn();
    renderEditor({ onCancel });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.change(promptField(1), { target: { value: "Build it." } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
