// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { onboardingData } from "@/features/onboarding/fixtures";
import { OnboardingPipelineEditor } from "@/features/onboarding/onboarding-pipeline-editor";
import PipelineStep from "@/features/onboarding/steps/pipeline-step";
import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import type { SessionPipeline } from "@/features/sessions/types";

const PLAN_BUILD = ["Plan", "Build"];

/** A saved pipeline; the first two stages are the seeded Plan and Build. */
function savedPipeline(stageCount: number, promptTemplateMd = "Do the work."): SessionPipeline {
  const stages = Array.from({ length: stageCount }, (_, index) => {
    const name = PLAN_BUILD[index] ?? `Stage ${index}`;
    return {
      anyoneCanApprove: true,
      approverMemberIds: [],
      description: "",
      id: `saved-${index}`,
      name,
      pipelineId: "pipeline-1",
      position: index + 1,
      promptTemplateMd,
      slug: name.toLowerCase().replace(" ", "-"),
    };
  });
  return { id: "pipeline-1", isDefault: true, name: "Default", operatingRulesMd: "Rules", stages };
}

const fetchMock = vi.fn<typeof fetch>();
const drafts: OnboardingStepDraftState[] = [];
const report = (draft: OnboardingStepDraftState) => void drafts.push(draft);

function mount(node: React.ReactNode) {
  cleanup();
  drafts.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  render(<OverlayProvider>{node}</OverlayProvider>);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Editor({ initial }: { initial: SessionPipeline }) {
  const [pipeline, setPipeline] = useState(initial);
  return (
    <OnboardingPipelineEditor
      canManage
      onDraftStateChange={report}
      onSaved={setPipeline}
      pipeline={pipeline}
      workspaceId="workspace-1"
      workspaceMembers={[]}
    />
  );
}

const rows = () =>
  [...document.querySelectorAll("fieldset[id^=pipeline-stage-]")].map((row) => row.closest("li")!);
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((element) =>
    element.textContent.trim().endsWith(name),
  );
const click = (element: Element | null | undefined) =>
  act(async () => void (element && fireEvent.click(element)));
const fields = () => [
  ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
];
/** Everything the open editor shows, field by field. */
const values = () =>
  fields().map((field) =>
    field instanceof HTMLInputElement && field.type === "radio" ? field.checked : field.value,
  );

type Edit = {
  at: number;
  kind: "add" | "down" | "name" | "prompt" | "remove" | "up";
  text: string;
};
const edit: fc.Arbitrary<Edit> = fc.record({
  at: fc.nat({ max: 9 }),
  kind: fc.constantFrom("add", "down", "name", "prompt", "remove", "up"),
  text: fc.string({ maxLength: 12, minLength: 1 }),
});

/** Performs one edit through the editor's own controls; resolves the row it was made on. */
async function perform({ at, kind, text }: Edit) {
  if (kind === "add") return void (await click(document.getElementById("pipeline-add-stage")));
  if (rows().length === 0) return;
  const index = at % rows().length;
  if (kind === "name" || kind === "prompt") {
    const field = document.getElementById(`pipeline-stage-${index}-${kind}`)!;
    await act(async () => void fireEvent.change(field, { target: { value: text } }));
  } else if (kind === "remove") {
    await click(document.getElementById(`pipeline-stage-${index}-remove`));
    // A saved stage is archived only after a confirmation.
    await click(button("Mark for archive"));
  } else {
    await click(rows()[index]!.querySelector(`button[aria-label*=" ${kind} to position "]`));
  }
  return index;
}

describe("OnboardingPipelineEditor", () => {
  // Fix: 62084b10 (#284)
  it("through any adding, moving and removing of stages, every stage keeps its own row", async () => {
    const reorder = fc.record({
      at: fc.nat({ max: 9 }),
      kind: fc.constantFrom("add" as const, "add" as const, "up", "down", "remove"),
      text: fc.constant(""),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 2, min: 1 }),
        fc.array(reorder, { maxLength: 7, minLength: 5 }),
        async (stageCount, edits) => {
          mount(<Editor initial={savedPipeline(stageCount)} />);
          // Ends by moving two new stages past each other, whatever came before.
          const last: Edit[] = ["add", "add", "up"].map(
            (kind) => ({ at: 0, kind, text: "" }) as Edit,
          );
          let expected = rows();
          for (const next of [...edits, ...last]) {
            const change = next === last[2] ? { ...next, at: expected.length - 1 } : next;
            const index = await perform(change);
            if (change.kind === "add") {
              const added = rows().at(-1)!;
              expect(expected).not.toContain(added);
              expected = [...expected, added];
            } else if (change.kind === "remove") {
              expected = expected.filter((_, at) => at !== index);
            } else if (index !== undefined) {
              const target = index + (change.kind === "up" ? -1 : 1);
              const [from, to] = [expected[index]!, expected[target]];
              if (to)
                expected = expected.map((row) => (row === from ? to : row === to ? from : row));
            }
            expect(rows().map((row) => expected.indexOf(row))).toEqual(expected.map((_, at) => at));
          }
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: 62084b10 (#284)
  it("while a save is pending every editor control is disabled, and the next save sends the stages the server returned", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 2, min: 1 }),
        fc.integer({ max: 3, min: 1 }),
        fc.uuid(),
        fc.stringMatching(/^[a-z ]{1,10}$/),
        async (stageCount, added, serverId, prompt) => {
          mount(<Editor initial={savedPipeline(stageCount)} />);
          for (let index = stageCount; index < stageCount + added; index += 1) {
            await perform({ at: 0, kind: "add", text: "" });
            await perform({ at: index, kind: "prompt", text: `x${prompt}` });
            await click(rows()[index]!.querySelector("input[value=anyone]"));
          }
          let respond!: (response: Response) => void;
          fetchMock.mockImplementation(() => new Promise((resolve) => (respond = resolve)));
          await click(button("Save pipeline"));

          expect(fetchMock).toHaveBeenCalledTimes(1);
          const controls = document.querySelectorAll("input, textarea, button");
          expect([...controls].filter((control) => !control.matches(":disabled"))).toEqual([]);

          type Sent = Pick<SessionPipeline, "name" | "stages">;
          const sent = (call: number) =>
            JSON.parse(String(fetchMock.mock.calls[call]![1]!.body)) as Sent;
          const stored = savedPipeline(stageCount + added);
          stored.stages = sent(0).stages.map((stage, index) => ({
            ...stored.stages[index]!,
            ...stage,
            // The server names a new stage's id and may have trimmed what was typed.
            id: index < stageCount ? stage.id : `${serverId}-${index}`,
            promptTemplateMd: stage.promptTemplateMd.trim(),
          }));
          await act(async () => {
            respond({ json: async () => ({ pipeline: stored }), ok: true } as Response);
          });
          expect(drafts.at(-1)).toEqual({ dirty: false, pending: false });

          await click(button("Save pipeline"));
          const identity = ({ stages }: Sent) =>
            stages.map(({ id, promptTemplateMd, slug }) => ({ id, promptTemplateMd, slug }));
          expect(identity(sent(1))).toEqual(identity(stored));
        },
      ),
      { numRuns: 12 },
    );
  });

  // Fix: 2de69ba4 (#1258)
  it("a stage editor opened from the summary can always be cancelled: the saved stages return, the draft is clean and focus goes back to the button that opened it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.integer({ max: 3, min: 1 }),
        fc.array(edit, { maxLength: 4 }),
        async (reviewed, stageCount, edits) => {
          // Before its first review only the seeded Plan and Build open on a summary.
          const pipeline = savedPipeline(reviewed ? stageCount : 2);
          const data = onboardingData({
            onboarding: { completedSteps: reviewed ? ["pipeline"] : [], currentStep: "pipeline" },
            pipeline,
          });
          const opener = reviewed ? "Edit stages" : "Customize stages";
          mount(
            <PipelineStep
              data={data}
              isSaving={false}
              onCompleteStep={vi.fn()}
              onDataChange={vi.fn()}
              onDraftStateChange={report}
              onRefresh={vi.fn()}
              onRepositoryOnboardingChange={vi.fn()}
              onRepositorySetupMessage={vi.fn()}
              onSelectGithubRepository={vi.fn()}
              onSelectStep={vi.fn()}
            />,
          );
          await click(button(opener));
          const saved = values();
          for (const next of edits) await perform(next);

          const cancel = button("Cancel");
          expect(cancel?.disabled, "Cancel is offered").toBe(false);
          cancel!.focus();
          await click(cancel);
          await click(button("Discard changes"));

          expect(button("Save pipeline"), "the editor closed").toBeUndefined();
          expect(drafts.at(-1)).toEqual({ dirty: false, pending: false });
          await waitFor(() => expect(document.activeElement?.textContent).toBe(opener));
          await click(button(opener));
          expect(values()).toEqual(saved);
          expect(fetchMock).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: 2de69ba4 (#1258)
  it("in a stage editor with no summary to return to, cancelling unsaved edits restores every saved field and leaves a clean draft", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 3, min: 1 }),
        fc.array(edit, { maxLength: 4 }),
        async (stageCount, edits) => {
          mount(<Editor initial={savedPipeline(stageCount)} />);
          const saved = values();
          for (const next of edits) await perform(next);
          await perform({ at: 0, kind: "add", text: "" });

          await click(button("Cancel"));
          await click(button("Discard changes"));

          expect(values()).toEqual(saved);
          expect(drafts.at(-1)).toEqual({ dirty: false, pending: false });
        },
      ),
      { numRuns: 12 },
    );
  });
});
