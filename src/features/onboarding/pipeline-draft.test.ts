// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  appendDraftStage,
  keepKnownApproverIds,
  moveDraftStage,
  nextUniqueSlug,
  pipelineValidationTargetId,
  removeDraftStage,
  resolveFocusAfterStageRemoval,
  slugifyStageName,
  STAGE_SLUG_MAX_LENGTH,
  STAGE_SLUG_PATTERN,
  updateDraftStage,
  updateDraftStageName,
  validatePipelineDraft,
  type DraftPipelineStage,
} from "@/features/onboarding/pipeline-draft";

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
    ...overrides,
  };
}

function firstIssue(draft: Parameters<typeof validatePipelineDraft>[0]) {
  const result = validatePipelineDraft(draft);
  return result.ok ? null : result.issues[0];
}

describe("onboarding pipeline draft", () => {
  it("picks a mounted survivor or Add stage before removing the row", () => {
    const fixture = document.body.appendChild(document.createElement("div"));
    fixture.innerHTML = [
      '<button id="pipeline-add-stage">Add stage</button>',
      '<input id="pipeline-stage-0-name">',
      '<input id="pipeline-stage-1-name">',
      '<input id="pipeline-stage-2-name">',
    ].join("");
    const [add, , second, third] = fixture.children;
    try {
      expect(resolveFocusAfterStageRemoval(3, 0)).toBe(second);
      expect(resolveFocusAfterStageRemoval(3, 1)).toBe(third);
      expect(resolveFocusAfterStageRemoval(3, 2)).toBe(second);
      third!.remove();
      expect(resolveFocusAfterStageRemoval(3, 1)).toBe(add);
      expect(resolveFocusAfterStageRemoval(1, 0)).toBe(add);
    } finally {
      fixture.remove();
    }
  });

  it("validates required pipeline and stage fields including prompt and approver", () => {
    expect(firstIssue({ name: "", stages: [stage()] })).toMatchObject({
      code: "missing-pipeline-name",
    });
    expect(firstIssue({ name: "Default", stages: [] })).toMatchObject({
      code: "empty-stage-list",
    });
    expect(firstIssue({ name: "Default", stages: [stage({ name: " " })] })).toMatchObject({
      code: "missing-stage-name",
      stageIndex: 0,
    });
    expect(
      firstIssue({
        name: "Default",
        stages: [stage({ promptTemplateMd: "   " })],
      }),
    ).toMatchObject({
      code: "missing-stage-prompt",
      field: "stage-prompt",
      stageIndex: 0,
    });
    expect(
      firstIssue({
        name: "Default",
        stages: [stage({ approverMemberIds: [] })],
      }),
    ).toMatchObject({
      code: "missing-stage-approver",
      field: "stage-approvers",
      stageIndex: 0,
    });
    expect(
      validatePipelineDraft({
        name: "Default",
        stages: [stage({ anyoneCanApprove: true, approverMemberIds: [] })],
      }),
    ).toEqual({ ok: true });

    const multiStage = validatePipelineDraft({
      name: "Default",
      stages: [
        stage(),
        stage({
          approverMemberIds: [],
          id: "stage-2",
          name: "",
          promptTemplateMd: "",
          slug: "Bad Slug",
        }),
      ],
    });
    expect(multiStage.ok).toBe(false);
    if (!multiStage.ok) {
      expect(multiStage.issues[0]?.code).toBe("missing-stage-name");
      expect(multiStage.issues.map((issue) => issue.field)).toEqual([
        "stage-name",
        "stage-slug",
        "stage-prompt",
        "stage-approvers",
      ]);
      expect(multiStage.issues.every((issue) => issue.stageIndex === 1)).toBe(true);
    }
  });

  it("validates kebab-case slugs, duplicate stage slugs, and duplicate stage ids", () => {
    expect(firstIssue({ name: "Default", stages: [stage({ slug: "Bad Slug" })] })).toMatchObject({
      code: "invalid-stage-slug",
      stageIndex: 0,
    });
    expect(
      firstIssue({
        name: "Default",
        stages: [stage(), stage({ id: "stage-copy", name: "Product copy", slug: "product" })],
      }),
    ).toMatchObject({
      code: "duplicate-stage-slug",
      stageIndex: 1,
    });
    expect(
      firstIssue({
        name: "Default",
        stages: [
          stage(),
          stage({ id: "stage-product", name: "Clone", slug: "clone", promptTemplateMd: "x" }),
        ],
      }),
    ).toMatchObject({
      code: "invalid-stage-ordering",
      stageIndex: 1,
    });
    expect(
      validatePipelineDraft({
        name: "Default",
        stages: [
          stage(),
          stage({
            id: "stage-design",
            name: "Design",
            promptTemplateMd: "Design it.",
            slug: "design",
          }),
        ],
      }),
    ).toEqual({ ok: true });
  });

  it("derives unsaved slugs from the name and never changes a saved slug", () => {
    expect(slugifyStageName("Review Gate")).toBe("review-gate");

    const unsaved = [stage({ id: null, key: "draft-1", name: "New stage", slug: "new-stage" })];
    expect(updateDraftStageName(unsaved, 0, "Review Gate")[0]).toMatchObject({
      name: "Review Gate",
      slug: "review-gate",
    });

    const collision = [
      stage({ slug: "review-gate" }),
      stage({ id: null, key: "draft-2", name: "New stage", slug: "new-stage" }),
    ];
    expect(updateDraftStageName(collision, 1, "Review Gate")[1]?.slug).toBe("review-gate-2");

    const saved = [stage({ id: "stage-1", name: "Plan", slug: "plan" })];
    expect(updateDraftStageName(saved, 0, "Planning")[0]).toMatchObject({
      name: "Planning",
      slug: "plan",
    });
  });

  it("updates, appends, moves, reorders, and removes draft stages immutably", () => {
    const initial = [
      stage(),
      stage({
        id: "stage-design",
        name: "Design",
        promptTemplateMd: "Design it.",
        slug: "design",
      }),
    ];

    expect(updateDraftStage(initial, 0, { name: "Product plan" })[0]?.name).toBe("Product plan");
    expect(initial[0]?.name).toBe("Product");

    expect(appendDraftStage(initial).map((item) => item.slug)).toEqual([
      "product",
      "design",
      "new-stage",
    ]);
    expect(moveDraftStage(initial, 0, 1).map((item) => item.slug)).toEqual(["design", "product"]);
    expect(removeDraftStage(initial, 1).map((item) => item.slug)).toEqual(["product"]);
  });

  it("drops approver ids that are no longer in the workspace member picker", () => {
    const stages = [
      stage({ approverMemberIds: ["member-1", "removed-member", "member-2"] }),
      stage({
        id: "stage-design",
        name: "Design",
        promptTemplateMd: "Design it.",
        slug: "design",
      }),
    ];

    expect(
      keepKnownApproverIds(stages, [
        {
          avatarUrl: null,
          email: "one@example.com",
          fullName: "One",
          id: "member-1",
          role: "owner",
        },
        {
          avatarUrl: null,
          email: "two@example.com",
          fullName: "Two",
          id: "member-2",
          role: "member",
        },
      ]),
    ).toEqual([
      stage({ approverMemberIds: ["member-1", "member-2"] }),
      stage({
        id: "stage-design",
        name: "Design",
        promptTemplateMd: "Design it.",
        slug: "design",
      }),
    ]);
  });

  it("bounds auto-generated slugs to the API max length and validates oversize slugs", () => {
    const longName = `Review ${"Gate ".repeat(20)}Final`;
    const slug = slugifyStageName(longName);
    expect(slug.length).toBeLessThanOrEqual(STAGE_SLUG_MAX_LENGTH);
    expect(STAGE_SLUG_PATTERN.test(slug)).toBe(true);

    const withCollision = [
      stage({
        id: null,
        key: "draft-long",
        name: longName,
        slug,
      }),
    ];
    const unique = nextUniqueSlug(slug, withCollision);
    expect(unique.length).toBeLessThanOrEqual(STAGE_SLUG_MAX_LENGTH);
    expect(unique).not.toBe(slug);

    expect(
      firstIssue({
        name: "Default",
        stages: [stage({ slug: `${"a".repeat(STAGE_SLUG_MAX_LENGTH)}x` })],
      }),
    ).toMatchObject({
      code: "invalid-stage-slug",
      stageIndex: 0,
    });
    expect(
      pipelineValidationTargetId({
        code: "invalid-stage-slug",
        field: "stage-slug",
        message: "Product slug must use lowercase letters, numbers, and single hyphens.",
        stageIndex: 0,
      }),
    ).toBe("pipeline-stage-0-name");
  });
});
