import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { botTurnContextSchema } from "./contracts";

/** `bots_instructions_md_check`: length(instructions_md) <= 20000, in characters. */
const DATABASE_LIMIT = 20_000;

const context = {
  bot_id: "6a700000-0000-4000-8000-000000000001",
  bot_name: "Wallie",
  workspace_id: "6a700000-0000-4000-8000-000000000002",
  workspace_slug: "acme",
  workspace_name: "Acme",
  owner_member_id: "6a700000-0000-4000-8000-000000000003",
  owner_name: null,
  owner_role: "admin",
  factories: [],
  encrypted_openrouter_api_key: "ciphertext",
  lease_expires_at: "2026-12-19T00:01:30.000Z",
  deadline_at: "2026-12-19T00:15:00.000Z",
};

const character = fc.oneof(
  fc.constantFrom("a", " ", "\n", "é", "漢", "\u200d"),
  fc.constantFrom("😀", "🤖", "𝒳", "🇫"),
);
/** Repeats a short mix of plain and astral characters to exactly `size` characters. */
const textOf = (mix: readonly string[], size: number) =>
  mix
    .join("")
    .repeat(Math.floor(size / mix.length))
    .concat(...mix.slice(0, size % mix.length));

describe("bot turn context invariants", () => {
  // Fix: 6722ccf3 (#1294)
  it("accepts instructions of up to 20,000 characters and refuses longer ones, whatever their UTF-16 length", () => {
    fc.assert(
      fc.property(
        fc.array(character, { minLength: 1, maxLength: 8 }),
        fc.oneof(
          { weight: 3, arbitrary: fc.constantFrom(DATABASE_LIMIT, DATABASE_LIMIT + 1) },
          { weight: 1, arbitrary: fc.integer({ min: 0, max: 2 * DATABASE_LIMIT }) },
        ),
        (mix, size) => {
          const instructions = { instructions_md: textOf(mix, size) };
          expect(botTurnContextSchema.safeParse({ ...context, ...instructions }).success).toBe(
            size <= DATABASE_LIMIT,
          );
        },
      ),
      { numRuns: 80 },
    );
  });
});
