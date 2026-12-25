// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mapWorkspaceUsageRow } from "@/features/settings/data";
import { UsageSummary } from "@/features/settings/settings-ui";

vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: vi.fn(),
}));

afterEach(cleanup);

const total = fc.option(fc.nat({ max: 5_000_000 }), { freq: 2 });
const flag = fc.option(fc.boolean(), { freq: 5 });
const row = fc.record({
  total_input_tokens: total,
  total_output_tokens: total,
  total_cost_usd: fc.option(
    fc.nat({ max: 9_999_999 }).map((cents) => cents / 100),
    { freq: 2 },
  ),
  // With no runs the page shows its empty state instead of totals.
  total_runs: fc.integer({ min: 1, max: 5000 }),
  tokens_unavailable: flag,
  cost_unavailable: flag,
  has_estimated_tokens: flag,
  has_estimated_cost: flag,
});

function readAmount(text: string) {
  const [, digits, unit] = /^\$?([\d,.]+)([KM]?)\+?$/.exec(text) ?? [];
  return Number(digits?.replaceAll(",", "")) * (unit === "M" ? 1e6 : unit === "K" ? 1e3 : 1);
}

describe("workspace usage totals", () => {
  // Fix: d48bd775 (#601)
  it("shows every missing total as unavailable and every reported total as its number, zero included", () => {
    fc.assert(
      fc.property(fc.option(row, { freq: 10 }), (reported) => {
        cleanup();
        const { container, unmount } = render(
          <UsageSummary usage={mapWorkspaceUsageRow(reported)} />,
        );
        const shown = Object.fromEntries(
          [...container.querySelectorAll("dt")].map((label) => [
            label.textContent,
            label.nextElementSibling?.textContent ?? "",
          ]),
        );
        const totals = {
          "Input tokens": reported?.total_input_tokens ?? null,
          "Output tokens": reported?.total_output_tokens ?? null,
          "Run cost (USD)": reported?.total_cost_usd ?? null,
        };
        for (const [label, amount] of Object.entries(totals)) {
          expect(shown[label] === "Unavailable", `${label}: ${shown[label]}`).toBe(amount === null);
          // Large totals are abbreviated ("1.2M"), so compare to the shown precision.
          if (amount !== null) {
            expect(Math.abs(readAmount(shown[label]!) - amount)).toBeLessThanOrEqual(amount * 0.05);
          }
        }
        unmount();
      }),
      { examples: [[null]] },
    );
  });
});
