import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { buildStageBranchName } from "./branch-name";
import { pipelineStageFields } from "./stage-schema";

describe("stage branch names", () => {
  // Fix: b6858fad (#537)
  it("gives any two different session, job and attempt combinations different valid Git branches", () => {
    const letter = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789");
    const word = fc
      .array(letter, { minLength: 1, maxLength: 8 })
      .map((letters) => letters.join(""));
    // Slugs that look like the generated suffix are the ones that could collide.
    const slug = fc
      .array(fc.oneof(word, fc.constantFrom("job", "attempt", "1", "2")), {
        minLength: 1,
        maxLength: 5,
      })
      .map((words) => words.join("-"));
    const ids = [fc.uuid(), fc.uuid()] as const;
    const attempt = fc.integer({ min: 0, max: 12 });
    fc.assert(
      fc.property(
        fc.tuple(slug, slug),
        fc.tuple(...ids),
        fc.tuple(...ids),
        fc.array(fc.record({ stage: fc.nat(1), session: fc.nat(1), job: fc.nat(1), attempt }), {
          minLength: 2,
          maxLength: 12,
        }),
        (slugs, sessions, jobs, executions) => {
          for (const value of slugs)
            expect(pipelineStageFields.slug.safeParse(value).success).toBe(true);
          const branches = new Map<string, string>();
          for (const entry of executions) {
            const identity = [
              sessions[entry.session],
              jobs[entry.job],
              entry.attempt,
              slugs[entry.stage],
            ];
            const branch = buildStageBranchName(sessions[entry.session]!, slugs[entry.stage]!, {
              jobId: jobs[entry.job]!,
              attemptCount: entry.attempt,
            });
            const key = identity.join("|");
            expect(branches.get(branch) ?? key, `two attempts share ${branch}`).toBe(key);
            branches.set(branch, key);
            // git check-ref-format: these characters and shapes are the ones it refuses.
            expect(branch).toMatch(/^[A-Za-z0-9][A-Za-z0-9/-]*[A-Za-z0-9]$/);
            expect(branch).not.toContain("//");
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
