import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { runContextRequiredInputsSchema } from "./contracts";
import { requiredRunContextInputs } from "./server";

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
