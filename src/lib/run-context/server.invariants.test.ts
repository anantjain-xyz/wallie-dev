import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { runContextRequiredInputsSchema } from "./contracts";
import { packRunContext, RunContextRequiredInputTooLargeError } from "./packing";
import { artifactRunContextOverflow, requiredRunContextInputs } from "./server";

const finding = fc.record({ name: fc.string(), summary: fc.string() });
/** What the job's feedback loader adds for automatic repairs, and fields no reader knows yet. */
const metadata = fc.oneof(
  { weight: 1, arbitrary: fc.constant({}) },
  {
    weight: 2,
    arbitrary: fc.record({
      ciRepair: fc.record({
        failedChecks: fc.array(finding, { maxLength: 3 }),
        trigger: fc.string(),
      }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.dictionary(
      fc.string({ minLength: 1 }).filter((key) => !["key", "body", "__proto__"].includes(key)),
      fc.jsonValue(),
      { maxKeys: 3 },
    ),
  },
);

describe("requiredRunContextInputs", () => {
  // Fix: 7815c691 (#1128)
  it("builds inputs the strict run context schema accepts from any feedback, with or without extra fields", () => {
    fc.assert(
      fc.property(
        fc.record({ title: fc.string(), promptMd: fc.string() }),
        fc.constantFrom("batch", "ci-repair", "review-repair"),
        fc.uuid(),
        fc.string(),
        metadata,
        (sessionPrompt, kind, id, body, extra) => {
          const feedback = { ...extra, key: `feedback/${kind}/${id}`, body };
          const required = requiredRunContextInputs({
            feedback,
            predecessors: [],
            predecessorText: {},
            sessionPrompt,
          });
          expect(runContextRequiredInputsSchema.safeParse(required).error?.issues).toBeUndefined();
          expect(required).toContainEqual({ key: feedback.key, body });
        },
      ),
    );
  });
});

describe("artifactRunContextOverflow", () => {
  const text = fc.string({ maxLength: 200, unit: "grapheme" });
  const repository = fc.record({
    commitSha: fc.stringMatching(/^[a-f0-9]{40}$/),
    fullName: fc.string({ minLength: 3, maxLength: 60 }),
    repositoryId: fc.uuid(),
    snapshotPath: fc.constant("/tmp/snapshot"),
    upstreamRepositoryId: fc.integer({ min: 1, max: 2 ** 31 }),
  });
  const uuid = "b5800000-0000-4000-8000-000000000001";

  it("accepts an artifact exactly when the next stage's required inputs, repositories and accepted scope included, still pack with it", () => {
    fc.assert(
      fc.property(
        fc.record({ title: text, promptMd: text }),
        fc.uniqueArray(repository, { maxLength: 3, selector: ({ repositoryId }) => repositoryId }),
        fc.option(text.map((body) => ({ key: "approved-scope/1", body }))),
        // How far the artifact is from the budget that title and prompt leave.
        fc.integer({ min: -1_500, max: 20 }),
        (sessionPrompt, repositoryContexts, acceptedScope, distance) => {
          const used = Buffer.byteLength(sessionPrompt.title + sessionPrompt.promptMd);
          const artifactMarkdown = "p".repeat(128 * 1024 - used + distance);
          const overflow = artifactRunContextOverflow({
            acceptedScope,
            artifactMarkdown,
            predecessors: [],
            predecessorText: {},
            repositoryContexts,
            sessionPrompt,
            stage: { id: uuid, name: "Plan" },
          });
          const packNextStage = () =>
            packRunContext({
              conversation: { messages: [], olderOmitted: 0, throughSequence: 0 },
              requiredInputs: [
                ...requiredRunContextInputs({
                  feedback: null,
                  predecessors: [
                    {
                      approvalReceiptId: uuid,
                      artifactDigest: "a".repeat(64),
                      artifactId: uuid,
                      artifactVersion: 1,
                      stageId: uuid,
                      stageSlug: "plan",
                      status: "approved",
                    },
                  ],
                  predecessorText: { plan: artifactMarkdown },
                  repositoryContexts,
                  sessionPrompt,
                }),
                ...(acceptedScope ? [acceptedScope] : []),
              ],
              retrieval: { documents: [], receipts: [] },
            });
          if (overflow) expect(packNextStage).toThrow(RunContextRequiredInputTooLargeError);
          else expect(packNextStage).not.toThrow();
        },
      ),
      { numRuns: 200 },
    );
  });
});
