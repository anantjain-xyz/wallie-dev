import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reviewArtifactLink } from "./artifact-review-link";

afterEach(() => vi.unstubAllGlobals());

describe("reviewArtifactLink", () => {
  // Fix: 46518f72 (#806)
  it("drops the review decision target, carries exactly the requested artifact, and keeps every other parameter", () => {
    const value = fc.string({ maxLength: 12, minLength: 1, unit: "grapheme" });
    const decision = ["reviewStageId", "reviewRevision", "clarificationId"];
    const artifact = ["artifactId", "artifactVersion", "artifactStage", "reviewThread"];
    const parameters = fc.uniqueArray(
      fc.tuple(
        fc.oneof(
          fc.constantFrom(...decision, ...artifact, "factory", "q"),
          fc.stringMatching(/^[a-z]{1,8}$/),
        ),
        value,
      ),
      { maxLength: 8, selector: ([name]) => name },
    );
    fc.assert(
      fc.property(
        parameters,
        fc.subarray(decision, { minLength: 1 }),
        fc.record({ id: value, stage: value, thread: fc.option(value), version: fc.nat() }),
        (current, target, { id, stage, thread, version }) => {
          const search = new URLSearchParams(current);
          for (const name of target) search.set(name, "stale");
          vi.stubGlobal("window", { location: { search: `?${search}` } });

          const link = reviewArtifactLink(id, version, stage, thread ?? undefined);

          const expected = new Map([...search].filter(([name]) => !decision.includes(name)));
          expected.set("artifactId", id).set("artifactVersion", String(version));
          expected.set("artifactStage", stage).delete("reviewThread");
          if (thread) expected.set("reviewThread", thread);
          const actual = new URLSearchParams(link);
          expect([...actual].sort()).toEqual([...expected].sort());
        },
      ),
      { numRuns: 200 },
    );
  });
});
