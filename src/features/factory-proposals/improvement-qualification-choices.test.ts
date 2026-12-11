import { expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));

import { firstSharedPair } from "./improvement-qualification-choices";

const suites = [
  { id: "targeted-a", purpose: "regression" },
  { id: "targeted-b", purpose: "regression" },
  { id: "holdout-a", purpose: "holdout" },
];

it("opens with a targeted and held-out pair that shares a runtime", () => {
  expect(
    firstSharedPair(suites, {
      "targeted-a": ["runtime-1"],
      "targeted-b": ["runtime-2"],
      "holdout-a": ["runtime-2"],
    }),
  ).toEqual({ targeted: "targeted-b", holdout: "holdout-a" });
});

it("is not ready when no pair shares a runtime", () => {
  expect(
    firstSharedPair(suites, {
      "targeted-a": ["runtime-1"],
      "targeted-b": ["runtime-1"],
      "holdout-a": ["runtime-2"],
    }),
  ).toBeNull();
});
