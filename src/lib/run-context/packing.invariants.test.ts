import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { runContextManifestSchema } from "./contracts";
import { packRunContext, RunContextRequiredInputTooLargeError } from "./packing";

const KIB = 1024;

/** Text of exactly `bytes` UTF-8 bytes, most of them in multi-byte characters when `wide`. */
function text(bytes: number, wide: boolean) {
  return wide ? "€".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3) : "x".repeat(bytes);
}

const total = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 32 * KIB - 2, max: 128 * KIB }) },
  { weight: 2, arbitrary: fc.integer({ min: 128 * KIB - 2, max: 128 * KIB + 2 }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 32 * KIB }) },
  { weight: 1, arbitrary: fc.integer({ min: 128 * KIB + 1, max: 256 * KIB }) },
);

describe("packRunContext required inputs", () => {
  // Fix: ab549b49 (#1031)
  it("packs required inputs into a valid manifest exactly when they total at most 128 KiB of UTF-8, however they are split", () => {
    fc.assert(
      fc.property(
        total,
        fc.array(fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean()), {
          maxLength: 4,
        }),
        fc.boolean(),
        (bytes, cuts, lastIsWide) => {
          let left = bytes;
          const requiredInputs = [...cuts, [1, lastIsWide] as const].map(([share, wide], index) => {
            const size = index === cuts.length ? left : Math.floor(left * share);
            left -= size;
            return { key: `predecessor/${index}`, body: text(size, wide) };
          });
          const pack = () =>
            packRunContext({
              conversation: { messages: [], olderOmitted: 0, throughSequence: 0 },
              requiredInputs,
              retrieval: { documents: [], receipts: [] },
            });
          if (bytes > 128 * KIB) {
            expect(pack).toThrow(RunContextRequiredInputTooLargeError);
            return;
          }
          const { manifest } = pack();
          expect(runContextManifestSchema.safeParse(manifest).success).toBe(true);
          expect(manifest.required).toHaveLength(requiredInputs.length);
          expect(manifest.budget.usedUtf8Bytes).toBe(bytes);
        },
      ),
      { numRuns: 100 },
    );
  });
});
