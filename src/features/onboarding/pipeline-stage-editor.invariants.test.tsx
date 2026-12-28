// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OnboardingPipelineEditor } from "@/features/onboarding/onboarding-pipeline-editor";
import type { DraftPipelineStage, StageFieldErrors } from "@/features/onboarding/pipeline-draft";
import { StageRowEditor } from "@/features/onboarding/pipeline-stage-editor";
import type { WorkspaceMemberSummary } from "@/features/pipeline/editor-primitives";

afterEach(cleanup);

function member(
  index: number,
  fullName: string | null,
  email: string | null,
  role: WorkspaceMemberSummary["role"] = "member",
): WorkspaceMemberSummary {
  return { avatarUrl: null, email, fullName, id: `member-id-${index}`, role };
}

/** Members with distinct addresses whose names repeat, differ in spacing, are blank or are missing. */
const members = fc
  .array(
    fc.tuple(
      fc.constantFrom("Ana Li", " Ana Li ", "Bo", "", "  ", null),
      fc.constantFrom("address", "address", "blank", "none"),
      fc.constantFrom("owner", "member"),
    ),
    { maxLength: 6 },
  )
  .map((rows) =>
    rows.map(([name, email, role], index) =>
      member(
        index,
        name,
        email === "address" ? `person${index}@example.com` : email === "blank" ? " " : null,
        role,
      ),
    ),
  );

function stageRow({
  canManage = true,
  errors,
  stage = {},
}: {
  canManage?: boolean;
  errors?: StageFieldErrors;
  stage?: Partial<DraftPipelineStage>;
}) {
  const noop = vi.fn();
  cleanup();
  return render(
    <StageRowEditor
      approverOptions={[]}
      canManage={canManage}
      errors={errors}
      index={0}
      isFirst
      isLast
      onChange={noop}
      onChangeName={noop}
      onMoveDown={noop}
      onMoveUp={noop}
      onRemove={noop}
      onRemoveRequest={noop}
      priorStages={[]}
      stage={{
        anyoneCanApprove: false,
        approverMemberIds: [],
        description: "",
        id: null,
        key: "new-1",
        name: "Plan",
        promptTemplateMd: "Plan it.",
        slug: "plan",
        ...stage,
      }}
      totalStages={1}
    />,
  );
}

function renderEditor({
  canManage = true,
  name = "Default",
  stages,
  workspaceMembers,
}: {
  canManage?: boolean;
  name?: string;
  stages: Pick<
    DraftPipelineStage,
    "anyoneCanApprove" | "approverMemberIds" | "description" | "name" | "promptTemplateMd"
  >[];
  workspaceMembers: WorkspaceMemberSummary[];
}) {
  return render(
    <OverlayProvider>
      <OnboardingPipelineEditor
        canManage={canManage}
        onSaved={vi.fn()}
        pipeline={{
          id: "pipeline-1",
          isDefault: true,
          name,
          operatingRulesMd: "",
          stages: stages.map((stage, index) => ({
            ...stage,
            id: `stage-${index}`,
            pipelineId: "pipeline-1",
            position: index + 1,
            slug: `stage-${index}`,
          })),
        }}
        workspaceId="workspace-1"
        workspaceMembers={workspaceMembers}
      />
    </OverlayProvider>,
  );
}

describe("onboarding pipeline editor controls", () => {
  const text = fc.constantFrom("", "Plan", "Ship it");
  const stage = fc.record({
    anyoneCanApprove: fc.boolean(),
    description: text,
    name: text,
    promptTemplateMd: text,
  });

  // Fix: cdbc87c0 (#254)
  it("names every field, button and group without relying on its placeholder, before and after a save attempt", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stage, { maxLength: 3, minLength: 1 }),
        members,
        fc.constantFrom("Default", ""),
        fc.boolean(),
        async (stages, workspaceMembers, name, canManage) => {
          cleanup();
          const { container } = renderEditor({
            canManage,
            name,
            // The last stage has no name, so a save attempt always finds something to fix.
            stages: [
              ...stages,
              { anyoneCanApprove: false, description: "", name: "", promptTemplateMd: "" },
            ].map((row) => ({
              ...row,
              approverMemberIds: workspaceMembers.slice(0, 2).map(({ id }) => id),
            })),
            workspaceMembers,
          });
          const unnamed = () => {
            for (const field of container.querySelectorAll("[placeholder]")) {
              field.removeAttribute("placeholder");
            }
            const named = new Set(
              ["textbox", "checkbox", "radio", "button", "group"].flatMap((role) =>
                within(container).queryAllByRole(role, { hidden: true, name: /\S/u }),
              ),
            );
            const controls = container.querySelectorAll<HTMLElement>(
              "input, textarea, select, button, fieldset",
            );
            expect(controls.length).toBeGreaterThan(stages.length * 5);
            return [...controls]
              .filter((control) => !named.has(control))
              .map(({ id, tagName }) => `${tagName.toLowerCase()}#${id}`);
          };
          expect(unnamed()).toEqual([]);
          if (canManage) {
            await act(async () => {
              fireEvent.click(screen.getByRole("button", { name: "Save pipeline" }));
            });
            expect(screen.getByText(/^Fix .* before saving$/u)).toBeTruthy();
            expect(unnamed()).toEqual([]);
          }
        },
      ),
      { numRuns: 10 },
    );
  });
});

describe("onboarding stage approvers", () => {
  /** Each option as the person reads it: its label, and the details in parentheses. */
  function optionsFor(workspaceMembers: WorkspaceMemberSummary[], approverMemberIds: string[]) {
    cleanup();
    renderEditor({
      stages: [
        {
          anyoneCanApprove: false,
          approverMemberIds,
          description: "",
          name: "Plan",
          promptTemplateMd: "Plan it.",
        },
      ],
      workspaceMembers,
    });
    return screen.queryAllByRole("checkbox", { hidden: true }).map((option) => {
      const [, label, details] = /^(.*) \((.*)\)$/u.exec(option.getAttribute("aria-label")!)!;
      return { details: details!, label: label! };
    });
  }

  // Fix: be866a24 (#817)
  it("labels every selectable approver with a non-blank name that is never a member id", () => {
    fc.assert(
      fc.property(members, fc.boolean(), (generated, selected) => {
        // Always include one member of each kind that has no usable name.
        const all = [
          ...generated,
          member(10, "  ", "blank-name@example.com"),
          member(11, null, null),
          member(12, "", " "),
        ];
        const ids = all.map(({ id }) => id);
        const options = optionsFor(all, selected ? ids : []);
        const identified = all.filter((row) => row.fullName?.trim() || row.email?.trim());
        // Unidentifiable members stay listed only while they are already approvers.
        expect(options).toHaveLength(selected ? all.length : identified.length);
        for (const { label } of options) {
          expect(label.trim()).not.toBe("");
          expect(ids.filter((id) => label.includes(id))).toEqual([]);
        }
      }),
      { numRuns: 20 },
    );
  });

  // Fix: be866a24 (#817)
  it("tells apart approvers who share a name by their details, unless two of them have no email", () => {
    fc.assert(
      fc.property(members, (generated) => {
        const all = [
          ...generated,
          member(10, "Ana Li", "ana@example.com"),
          member(11, "Ana Li ", "other-ana@example.com"),
        ];
        // Members with no name and no email aren't offered; the others keep their order.
        const offered = all.filter((row) => row.fullName?.trim() || row.email?.trim());
        const options = optionsFor(all, []);
        expect(options).toHaveLength(offered.length);
        for (const [index, row] of offered.entries()) {
          for (const [otherIndex, other] of offered.entries()) {
            if (otherIndex <= index || row.fullName?.trim() !== other.fullName?.trim()) continue;
            if (!row.email?.trim() && !other.email?.trim()) continue;
            expect(options[index], `${row.id} and ${other.id}`).not.toEqual(options[otherIndex]);
          }
        }
      }),
      { numRuns: 20 },
    );
  });
});

describe("onboarding stage prompt", () => {
  // Fix: b941da70 (#1267)
  it("renders a stage with its prompt field in view whenever the prompt is blank or has an error, and only then", () => {
    for (const canManage of [true, false]) {
      for (const promptTemplateMd of ["", " ", "\n\t \n", "Plan it.", "  Two\nlines  "]) {
        for (const prompt of [undefined, "Stage 1 needs a prompt."]) {
          stageRow({ canManage, errors: { prompt }, stage: { promptTemplateMd } });
          const field = document.getElementById("pipeline-stage-0-prompt")!;
          expect(
            field.closest("details")!.open,
            `${JSON.stringify(promptTemplateMd)}, error ${prompt}`,
          ).toBe(promptTemplateMd.trim() === "" || prompt !== undefined);
        }
      }
    }
  });
});

describe("onboarding stage row layout", () => {
  // Fix: b941da70 (#1267)
  it("gives an editable stage's Name every column of its own grid row at each width from 320px up to the sm breakpoint", async () => {
    const styleOf = await createClassStyler();
    stageRow({});
    const name = document.getElementById("pipeline-stage-0-name")!;
    const buttons = document.getElementById("pipeline-stage-0-remove")!.parentElement!;
    let nameCell: HTMLElement = name;
    while (!nameCell.parentElement!.contains(buttons)) nameCell = nameCell.parentElement!;
    const grid = nameCell.parentElement!;
    expect(buttons.parentElement).toBe(grid);

    for (let widthRem = 20; widthRem < 40; widthRem += 0.5) {
      const style = (element: Element) =>
        styleOf(element.className, { coarsePointer: true, widthRem });
      const columns = style(grid)["grid-template-columns"]!.match(/\S+\([^)]*\)|\S+/gu)!.length;
      const place = (element: Element) => {
        const styles = style(element);
        const span = /span (\d+)/u.exec(styles["grid-column"] ?? "")?.[1];
        return { row: Number(styles["grid-row-start"]), span: Number(span ?? 1) };
      };
      expect(place(nameCell).span, `${widthRem}rem`).toBe(columns);
      expect(place(buttons).row, `${widthRem}rem`).not.toBe(place(nameCell).row);
      expect(place(buttons).row).toBeGreaterThan(0);
    }
  });
});
