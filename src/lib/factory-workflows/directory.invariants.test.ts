import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseWorkflowDirectoryQuery } from "./directory";

type Param = { sent: unknown; usable: false } | { sent: unknown; usable: true; value?: string };

const padding = fc.constantFrom("", " ", "\t ");
const longest = 120;
const usableSearch = fc
  .tuple(padding, fc.string({ unit: "grapheme", maxLength: 40 }), padding)
  .filter(([, text]) => text.trim().length <= longest && !text.includes("\0"))
  .map(
    ([before, text, after]): Param => ({
      sent: before + text + after,
      usable: true,
      value: text.trim(),
    }),
  );
const absent = fc.constant<Param>({ sent: undefined, usable: true });
const repeated = (value: fc.Arbitrary<string>) =>
  fc.array(value, { maxLength: 3 }).map((sent): Param => ({ sent, usable: false }));
const unusableText = fc.oneof(
  fc.string({ unit: fc.constantFrom("a", "é", "%"), minLength: longest + 1, maxLength: 200 }),
  fc.tuple(fc.string(), fc.string()).map(([a, b]) => `a${a}\0${b}a`),
  fc
    .tuple(fc.string(), fc.constantFrom("\ud800", "\udbff", "\udc00", "\udfff"), fc.string())
    .map(([a, lone, b]) => `${a}${lone}${b}`),
);
const search = fc.oneof(
  usableSearch,
  absent,
  unusableText.map((sent): Param => ({ sent, usable: false })),
  repeated(fc.string()),
);

const cursor = fc.oneof(
  fc
    .tuple(fc.uuid(), fc.boolean())
    .map(
      ([id, upper]): Param => ({ sent: upper ? id.toUpperCase() : id, usable: true, value: id }),
    ),
  absent,
  fc
    .oneof(
      fc.string(),
      unusableText,
      fc.uuid().map((id) => `${id} `),
      fc.constant("bad-cursor"),
    )
    .map((sent): Param => ({ sent, usable: false })),
  repeated(fc.uuid()),
);

describe("workflow directory query invariants", () => {
  // Fix: 093398cf (#821)
  it("turns every q and after a URL can carry into a safe query or a reset, and never throws", () => {
    fc.assert(
      fc.property(search, cursor, (q, after) => {
        const parsed = (() => {
          try {
            return parseWorkflowDirectoryQuery({ q: q.sent, after: after.sent });
          } catch (error) {
            return `threw ${String(error)}`;
          }
        })();
        expect(parsed).toEqual({
          q: q.usable ? q.value : undefined,
          after: q.usable && after.usable ? after.value : undefined,
          needsReset: !q.usable || !after.usable,
        });
      }),
      { numRuns: 300 },
    );
  });
});
