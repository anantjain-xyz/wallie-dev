import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";
import { packRunContext } from "@/lib/run-context/packing";
import { escapeSpecificationScopeMarkdown } from "@/lib/sessions/specification-contracts";

import { InvalidTriageOutcomeError, renderTriageOutcome, triageOutputPrompt } from "./triage-stage";

const manifest = packRunContext({
  requiredInputs: Array.from({ length: 20 }, (_, index) => ({
    key: `session/input-${index}`,
    body: "Export one daily report.",
  })),
  retrieval: { documents: [], receipts: [] },
  conversation: { throughSequence: 0, olderOmitted: 0, messages: [] },
}).manifest;

const prompt = triageOutputPrompt(manifest, true);
const instructions = verifyPromptBoundary(prompt.instructions);
const references = manifest.required.map(({ key }) => `required:${key}`);

function accepts(decision: object) {
  const outcome = renderTriageOutcome({
    canAskClarification: true,
    finalOutput: JSON.stringify({ version: 1, decision }),
    manifest,
  });
  return !(outcome instanceof InvalidTriageOutcomeError);
}

const scope = {
  kind: "scope",
  scope: "Export the report every Friday.",
  acceptanceCriteria: ["The export uses UTC dates."],
  evidenceReferences: references.slice(0, 1),
};
const distinct = (length: number) => Array.from({ length }, (_, index) => `Criterion ${index}`);

const LIMITS: Record<string, { decision: (value: number) => object; stated: RegExp }> = {
  "clarification question": {
    decision: (value) => ({ kind: "clarification", question: "q".repeat(value) }),
    stated: /"question" has at most (\d+) characters/,
  },
  "criterion length": {
    decision: (value) => ({ ...scope, acceptanceCriteria: ["c".repeat(value)] }),
    stated: /different criteria of at most (\d+) characters each/,
  },
  "number of criteria": {
    decision: (value) => ({ ...scope, acceptanceCriteria: distinct(value) }),
    stated: /"acceptanceCriteria" has 1–(\d+) different criteria/,
  },
  "number of evidence references": {
    decision: (value) => ({ ...scope, evidenceReferences: references.slice(0, value) }),
    stated: /"evidenceReferences" has 1–(\d+) different references/,
  },
  "scope length": {
    decision: (value) => ({ ...scope, scope: "s".repeat(value) }),
    stated: /"scope" has at most (\d+) characters/,
  },
  "unsupported reason": {
    decision: (value) => ({ kind: "unsupported", reason: "r".repeat(value) }),
    stated: /"reason" has at most (\d+) characters/,
  },
};
const limit = (name: keyof typeof LIMITS) => Number(LIMITS[name]!.stated.exec(instructions)?.[1]);

describe("the triage instructions", () => {
  it.each(Object.entries(LIMITS))(
    "state the largest %s that Wallie accepts",
    (name, { decision }) => {
      fc.assert(
        fc.property(fc.nat(), fc.integer({ max: 12, min: 1 }), (within, beyond) => {
          const most = limit(name);
          expect(most).toBeGreaterThan(0);
          expect([
            accepts(decision(most)),
            accepts(decision(1 + (within % most))),
            accepts(decision(most + beyond)),
          ]).toEqual([true, true, false]);
        }),
      );
    },
  );

  it("say that a text with a line break is refused", () => {
    expect(instructions).toContain("Write every text on one line");
    expect(accepts({ ...scope, scope: "First line.\nSecond line." })).toBe(false);
    expect(accepts({ ...scope, acceptanceCriteria: ["First\nSecond"] })).toBe(false);
  });

  it("give a refusal reason that is shown as text, not as Markdown", () => {
    const reason = "See [the plan](https://example.test) <b>now</b>";
    const artifact = renderTriageOutcome({
      canAskClarification: true,
      finalOutput: JSON.stringify({ version: 1, decision: { kind: "unsupported", reason } }),
      manifest,
    });
    expect(artifact).toBe(`## Scope needs revision\n\n${escapeSpecificationScopeMarkdown(reason)}`);
  });

  it("describe only scopes that Wallie accepts, whatever characters they hold", () => {
    const bytes = Number(/scope decision at most (\d+) bytes/.exec(instructions)?.[1]);
    expect(bytes).toBeGreaterThan(0);
    // Markdown punctuation is escaped in the saved artifact and wide characters take more bytes.
    const text = (maxLength: number) =>
      fc.oneof(
        fc.string({ maxLength, minLength: 1, unit: fc.constantFrom(...'a_*`<"\\é漢') }),
        fc
          .tuple(fc.constantFrom("a", "_", "é", "漢"), fc.integer({ max: maxLength, min: 1 }))
          .map(([character, length]) => character.repeat(length)),
      );
    const decision = fc.record({
      kind: fc.constant("scope"),
      scope: text(limit("scope length")),
      acceptanceCriteria: fc.uniqueArray(text(limit("criterion length")), {
        maxLength: limit("number of criteria"),
        minLength: 1,
      }),
      evidenceReferences: fc.uniqueArray(fc.constantFrom(...references), {
        maxLength: limit("number of evidence references"),
        minLength: 1,
      }),
    });
    fc.assert(
      fc.property(decision, (value) => {
        fc.pre(Buffer.byteLength(JSON.stringify({ version: 1, decision: value })) <= bytes);
        expect(accepts(value)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
