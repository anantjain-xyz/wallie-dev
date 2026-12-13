// @vitest-environment jsdom

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { DraftPipelineStage } from "@/features/onboarding/pipeline-draft";
import {
  PIPELINE_TEXTAREA_MAX_HEIGHT_PX,
  PIPELINE_TEXTAREA_MIN_HEIGHT_PX,
  pipelineTextareaSize,
  StageRowEditor,
} from "@/features/onboarding/pipeline-stage-editor";

function stage(overrides: Partial<DraftPipelineStage> = {}): DraftPipelineStage {
  return {
    anyoneCanApprove: false,
    approverMemberIds: ["member-1"],
    description: "Product requirements",
    id: "stage-product",
    key: "stage-product",
    name: "Product",
    promptTemplateMd: "Write a spec.",
    slug: "product",
    slugManual: true,
    ...overrides,
  };
}

function renderStageRow(overrides: Partial<DraftPipelineStage> = {}, canManage = true) {
  return renderToStaticMarkup(
    createElement(StageRowEditor, {
      canManage,
      index: 0,
      isFirst: true,
      isLast: true,
      onChange: vi.fn(),
      onChangeName: vi.fn(),
      onMoveDown: vi.fn(),
      onMoveUp: vi.fn(),
      onRemove: vi.fn(),
      onRemoveRequest: vi.fn(),
      priorStages: [],
      stage: stage(overrides),
      totalStages: 1,
      workspaceMembers: [],
    }),
  );
}

describe("onboarding stage row editor", () => {
  it("renders the stage row with labelled fields, approval radios, and concrete prior-stage variables", () => {
    const html = renderToStaticMarkup(
      createElement(StageRowEditor, {
        canManage: true,
        index: 1,
        isFirst: false,
        isLast: false,
        onChange: vi.fn(),
        onChangeName: vi.fn(),
        onMoveDown: vi.fn(),
        onMoveUp: vi.fn(),
        onRemove: vi.fn(),
        onRemoveRequest: vi.fn(),
        priorStages: [{ slug: "plan" }],
        stage: stage(),
        totalStages: 2,
        workspaceMembers: [
          {
            avatarUrl: null,
            email: "owner@example.com",
            fullName: "Owner",
            id: "member-1",
            role: "owner",
          },
        ],
      }),
    );

    expect(html).toContain("Product");
    expect(html).toContain("Product requirements");
    expect(html).toContain("Prompt template");
    expect(html).toContain("Who can approve?");
    expect(html).toContain("Anyone in the workspace");
    expect(html).toContain("Specific members");
    expect(html).toContain("Approvers");
    expect(html).toContain("{{artifact.previousStages.plan}}");
    expect(html).not.toContain("{{artifact.previousStages.&lt;slug&gt;}}");
    expect(html).not.toContain("{{artifact.previousStages.<slug>}}");
    expect(html).not.toContain(">Slug<");
    expect(html).not.toContain("Order preview");
    expect(html).toContain("Move Product down to position 3 of 2");
    expect(html).toContain("Archive Product from position 2 of 2");
    expect(html).not.toContain("Drag to reorder Product");
    expect(html).toContain("min-h-[160px]");
    expect(html).toContain("max-h-[640px]");
  });

  it("hides the member picker when Anyone in the workspace is selected", () => {
    const html = renderToStaticMarkup(
      createElement(StageRowEditor, {
        canManage: true,
        index: 0,
        isFirst: true,
        isLast: true,
        onChange: vi.fn(),
        onChangeName: vi.fn(),
        onMoveDown: vi.fn(),
        onMoveUp: vi.fn(),
        onRemove: vi.fn(),
        onRemoveRequest: vi.fn(),
        priorStages: [],
        stage: stage({ anyoneCanApprove: true, approverMemberIds: ["member-1"] }),
        totalStages: 1,
        workspaceMembers: [
          {
            avatarUrl: null,
            email: "owner@example.com",
            fullName: "Owner",
            id: "member-1",
            role: "owner",
          },
        ],
      }),
    );

    expect(html).toContain("Anyone in the workspace");
    expect(html).toContain("Specific members");
    expect(html).not.toContain(">Approvers<");
    expect(html).toContain('value="anyone"');
    expect(html).toContain("checked");
  });

  it("clamps autosized textarea height between 160px and 640px", () => {
    expect(pipelineTextareaSize(80)).toEqual({
      height: PIPELINE_TEXTAREA_MIN_HEIGHT_PX,
      overflowY: "hidden",
    });
    expect(pipelineTextareaSize(240)).toEqual({ height: 240, overflowY: "hidden" });
    expect(pipelineTextareaSize(PIPELINE_TEXTAREA_MAX_HEIGHT_PX)).toEqual({
      height: PIPELINE_TEXTAREA_MAX_HEIGHT_PX,
      overflowY: "hidden",
    });
    expect(pipelineTextareaSize(PIPELINE_TEXTAREA_MAX_HEIGHT_PX + 80)).toEqual({
      height: PIPELINE_TEXTAREA_MAX_HEIGHT_PX,
      overflowY: "auto",
    });
  });

  it("opens the prompt template while it is empty and keeps a written one collapsed", () => {
    const promptDisclosure = (html: string) =>
      /<details[^>]*>(?:(?!<\/summary>)[\s\S])*Prompt template/.exec(html)?.[0] ?? "";

    expect(promptDisclosure(renderStageRow({ promptTemplateMd: "" }))).toMatch(
      /<details[^>]* open=""/,
    );
    expect(promptDisclosure(renderStageRow())).not.toMatch(/<details[^>]* open=""/);
  });

  it("gives the Name field the full row on phones by moving the stage controls beside the number", () => {
    const html = renderStageRow();
    const nameCell =
      /<div class="([^"]*)"><div class="min-w-0 space-y-1\.5"><label[^>]*for="pipeline-stage-0-name"/u.exec(
        html,
      )?.[1];
    expect(nameCell?.split(" ")).toEqual(
      expect.arrayContaining(["col-span-2", "row-start-2", "sm:col-span-1", "sm:row-start-1"]),
    );
    expect(renderStageRow({}, false)).not.toContain("row-start-2");
  });
});
