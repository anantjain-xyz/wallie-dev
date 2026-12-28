// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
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
        onDraftStateChange={onDraftStateChange}
        onSaved={vi.fn()}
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

  it("shows the pipeline name only when it needs fixing", async () => {
    vi.useFakeTimers();
    renderEditor({ pipeline: { ...pipeline(), name: "" } });
    expect(document.getElementById("pipeline-name")).toBeNull();

    // An edit lets Save run validation; the blank saved name surfaces its field.
    fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await act(async () => vi.runAllTimers());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: /Pipeline name/ })).toHaveFocus();
  });

  it("retries an unconfirmed save with the same id for the new stage", async () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "+ Add stage" }));
    fireEvent.change(promptField(2), { target: { value: "Check it." } });
    const anyone = document.querySelectorAll<HTMLInputElement>('input[value="anyone"]');
    fireEvent.click(anyone[anyone.length - 1]!);
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await screen.findByText(/Couldn’t confirm the pipeline was saved/);
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const newStageIds = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(String(init!.body)).stages[2].id,
    );
    expect(newStageIds[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/);
    expect(newStageIds[1]).toBe(newStageIds[0]);
  });

  it.each([
    ["removed in the same save", false],
    ["already archived", true],
  ])("saves a new stage that reuses the name of a stage %s", async (_, archived) => {
    const base = pipeline();
    const build = base.stages[1]!;
    renderEditor({
      pipeline: archived
        ? {
            ...base,
            archivedStages: [{ ...build, archivedAt: "2026-12-01T00:00:00Z" }],
            stages: [base.stages[0]!],
          }
        : base,
    });
    if (!archived) {
      fireEvent.click(document.getElementById("pipeline-stage-1-remove")!);
      fireEvent.click(await screen.findByRole("button", { name: "Mark for archive" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "+ Add stage" }));
    fireEvent.change(document.getElementById("pipeline-stage-1-name")!, {
      target: { value: "Build" },
    });
    fireEvent.change(promptField(1), { target: { value: "Build it again." } });
    const anyone = document.querySelectorAll<HTMLInputElement>('input[value="anyone"]');
    fireEvent.click(anyone[anyone.length - 1]!);
    fetchMock.mockResolvedValue(Response.json({ pipeline: base }));
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const saved = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(saved.stages[1]).toMatchObject({ name: "Build", slug: "build-2" });
  });

  it("asks for a rename when another editor archived a stage with the same slug", async () => {
    renderEditor();
    fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
    fetchMock.mockResolvedValue(
      Response.json({ archivedStageSlugs: ["review"], error: "conflict" }, { status: 409 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
    await screen.findByText(
      "An archived stage already uses the slug “review”. Rename the new stage, then save again.",
    );
  });

  describe("footer Continue", () => {
    function renderReporting(props: Partial<Parameters<typeof OnboardingPipelineEditor>[0]> = {}) {
      const reports: Array<OnboardingStepActionState | null> = [];
      const onSaved = vi.fn();
      renderEditor({
        continueLabel: "Continue with Plan → Build",
        onSaved,
        onStepActionStateChange: (state) => reports.push(state),
        ...props,
      });
      return { latest: () => reports.at(-1), onSaved };
    }

    it("keeps the saved stages until something is edited, then saves before continuing", async () => {
      const { latest, onSaved } = renderReporting();
      expect(latest()).toEqual({
        continueBlockedReason: null,
        continueLabel: "Continue with Plan → Build",
      });

      fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
      expect(latest()).toMatchObject({ continueLabel: "Save and continue" });
      const saved = { ...pipeline(), operatingRulesMd: "Be honest." };
      saved.stages[0]!.promptTemplateMd = "Plan it differently.";
      fetchMock.mockResolvedValueOnce(Response.json({ pipeline: saved }));

      let continued: boolean | undefined;
      await act(async () => {
        continued = await latest()!.onBeforeContinue!();
      });

      expect(continued).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/workspaces/workspace-1/pipeline",
        expect.objectContaining({ method: "PUT" }),
      );
      expect(onSaved).toHaveBeenCalledWith(saved);
    });

    it("stays on the step with a reason while validation fails", async () => {
      vi.useFakeTimers();
      const { latest, onSaved } = renderReporting();
      fireEvent.change(promptField(1), { target: { value: "   " } });

      let continued: boolean | undefined;
      await act(async () => {
        continued = await latest()!.onBeforeContinue!();
        vi.runAllTimers();
      });

      expect(continued).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
      expect(latest()).toMatchObject({
        continueBlockedReason: "Fix the highlighted pipeline fields to continue.",
        continueLabel: "Save and continue",
      });
      expect(promptField(1)).toHaveFocus();

      fireEvent.change(promptField(1), { target: { value: "Build it." } });
      expect(latest()).toMatchObject({ continueBlockedReason: null });
    });

    it("stays on the step when the save fails", async () => {
      const { latest, onSaved } = renderReporting();
      fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
      fetchMock.mockResolvedValueOnce(Response.json({ error: "Nope" }, { status: 500 }));

      let continued: boolean | undefined;
      await act(async () => {
        continued = await latest()!.onBeforeContinue!();
      });

      expect(continued).toBe(false);
      expect(onSaved).not.toHaveBeenCalled();
      expect(latest()).toMatchObject({ continueLabel: "Save and continue" });
    });

    it("asks for a stage before continuing with none", () => {
      const { latest } = renderReporting({ pipeline: { ...pipeline(), stages: [] } });
      expect(latest()).toMatchObject({ continueBlockedReason: "Add a stage to continue." });
    });
  });

  describe("a saved stage whose listed approvers all left", () => {
    const ada = {
      avatarUrl: null,
      email: "ada@example.com",
      fullName: "Ada",
      id: "member-1",
      role: "member",
    } as const;

    function emptiedPipeline(): SessionPipeline {
      const saved = pipeline();
      saved.stages[0] = { ...saved.stages[0]!, anyoneCanApprove: false, approversLeft: true };
      return saved;
    }

    it("saves an unrelated edit and says that owners and admins approve", async () => {
      const saved = emptiedPipeline();
      fetchMock.mockResolvedValue(Response.json({ pipeline: saved, success: true }));
      renderEditor({ pipeline: saved, workspaceMembers: [ada] });
      fireEvent.change(promptField(0), { target: { value: "Plan it differently." } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save pipeline" })));

      expect(screen.queryByText("Plan needs at least one approver.")).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledOnce();
      const { stages } = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
      expect(stages[0]).toMatchObject({
        anyoneCanApprove: false,
        approverMemberIds: [],
        promptTemplateMd: "Plan it differently.",
      });
      expect(
        screen.getByText(
          "Owners and admins approve, because everyone chosen for this stage left the workspace.",
          { exact: false },
        ),
      ).toBeVisible();
    });

    it("still asks for an approver on a stage the person switched to specific members", async () => {
      renderEditor({ pipeline: emptiedPipeline(), workspaceMembers: [ada] });

      fireEvent.click(screen.getAllByRole("radio", { name: "Specific members" })[1]!);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save pipeline" })));

      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getAllByText("Build needs at least one approver.")).not.toHaveLength(0);
      expect(screen.queryByText("Plan needs at least one approver.")).not.toBeInTheDocument();
    });
  });
});
