import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({ context: {}, ok: true }),
}));
vi.mock("@/lib/pipeline/stages", () => ({
  loadDefaultPipelineConfigurationForWorkspace: async () => ({ id: "pipeline-1" }),
}));

import { PUT } from "@/app/api/workspaces/[workspaceId]/pipeline/route";
import {
  submittedStageId,
  validatePipelineDraft,
  type DraftPipelineStage,
  type PipelineDraftValidationCode,
} from "@/features/onboarding/pipeline-draft";

const blank = fc.constantFrom("", " ", "\n\t ");
const filled = (maxLength: number) =>
  fc.string({ maxLength, minLength: 1 }).filter((value) => value.trim().length > 0);
const slug = fc.stringMatching(/^[a-z0-9]{1,12}(-[a-z0-9]{1,12}){0,2}$/);

const validStage: fc.Arbitrary<DraftPipelineStage> = fc
  .record({
    anyoneCanApprove: fc.boolean(),
    approverMemberIds: fc.uniqueArray(fc.uuid(), { maxLength: 2, minLength: 1 }),
    description: fc.string({ maxLength: 500 }),
    key: fc.uuid(),
    name: filled(80),
    promptTemplateMd: filled(200),
    saved: fc.boolean(),
    slug,
  })
  .map(({ key, saved, ...stage }) => ({
    ...stage,
    id: saved ? key : null,
    key: saved ? key : `new-${key}`,
    slugManual: saved,
  }));
const validDraft = fc.record({
  name: filled(80),
  stages: fc.uniqueArray(validStage, { maxLength: 5, minLength: 1, selector: ({ slug }) => slug }),
});

type Defect = Exclude<PipelineDraftValidationCode, "empty-stage-list" | "missing-pipeline-name">;
/** Ways to break one stage; the two slug defects exclude each other. */
const BREAK: Record<
  Exclude<Defect, "duplicate-stage-slug" | "invalid-stage-ordering">,
  (stage: DraftPipelineStage, blank: string) => DraftPipelineStage
> = {
  "invalid-stage-slug": (stage, blank) => ({ ...stage, slug: `${stage.slug}-${blank}` }),
  "missing-stage-approver": (stage) => ({
    ...stage,
    anyoneCanApprove: false,
    approverMemberIds: [],
  }),
  "missing-stage-name": (stage, blank) => ({ ...stage, name: blank }),
  "missing-stage-prompt": (stage, blank) => ({ ...stage, promptTemplateMd: blank }),
};
const breakable = Object.keys(BREAK) as Array<keyof typeof BREAK>;

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
});

describe("validatePipelineDraft", () => {
  // Fix: cdbc87c0 (#254)
  it("a draft with any mix of missing names, prompts and approvers and bad or repeated slugs lists every one of them at once", () => {
    fc.assert(
      fc.property(
        validDraft,
        blank,
        fc.option(blank),
        fc.array(fc.subarray(breakable), { maxLength: 5, minLength: 5 }),
        fc.boolean(),
        (draft, empty, blankName, defects, repeatLast) => {
          const seeded = blankName === null ? [] : ["pipeline: missing-pipeline-name"];
          const stages = draft.stages.map((stage, index) =>
            defects[index]!.reduce((broken, code) => {
              seeded.push(`${index}: ${code}`);
              return BREAK[code](broken, empty);
            }, stage),
          );
          if (repeatLast) {
            stages.push({ ...draft.stages[0]!, id: null, slug: stages[0]!.slug });
            seeded.push(`${stages.length - 1}: duplicate-stage-slug`);
            if (defects[0]!.includes("invalid-stage-slug")) {
              seeded.push(`${stages.length - 1}: invalid-stage-slug`);
            }
          }

          const result = validatePipelineDraft({ name: blankName ?? draft.name, stages });

          const listed = result.ok
            ? []
            : result.issues.map(({ code, stageIndex }) => `${stageIndex ?? "pipeline"}: ${code}`);
          expect(listed.sort()).toEqual(seeded.sort());
        },
      ),
    );
  });

  // Fix: 62084b10 (#284)
  it("a draft within the fields' length limits that the editor accepts is accepted by the pipeline API, and each stage it saves has a prompt and someone who can approve it", async () => {
    const anyStage = fc
      .tuple(
        validStage,
        fc.option(fc.integer({ max: 70, min: 60 }), { freq: 2 }),
        fc.option(fc.constantFrom(...breakable), { freq: 2 }),
        blank,
      )
      .map(([stage, slugLength, defect, empty]) => {
        const sized = slugLength === null ? stage : { ...stage, slug: "s".repeat(slugLength) };
        return defect === null ? sized : BREAK[defect](sized, empty);
      });
    await fc.assert(
      fc.asyncProperty(
        fc.record({ name: filled(80), stages: fc.array(anyStage, { maxLength: 3 }) }),
        async (draft) => {
          if (!validatePipelineDraft(draft).ok) return;
          rpc.mockClear();
          const response = await PUT(
            new Request("https://wallie.test/api", {
              body: JSON.stringify({
                ...draft,
                stages: draft.stages.map((stage) => ({ ...stage, id: submittedStageId(stage) })),
              }),
              method: "PUT",
            }),
            { params: Promise.resolve({ workspaceId: "workspace-1" }) },
          );
          expect(await response.json()).toEqual({ pipeline: { id: "pipeline-1" }, success: true });
          const saved = rpc.mock.calls[0]![1].stage_payload as DraftPipelineStage[];
          expect(saved).toHaveLength(draft.stages.length);
          for (const stage of saved) {
            expect(stage.promptTemplateMd.trim()).not.toBe("");
            expect(stage.anyoneCanApprove || stage.approverMemberIds.length > 0).toBe(true);
          }
        },
      ),
      { numRuns: 400 },
    );
  });
});
