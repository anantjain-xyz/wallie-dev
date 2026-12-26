// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import type { ScoreTrend } from "@/lib/factory-evaluations/score-trend-contracts";

import { ScorerTrends } from "./scorer-trends";

const id = (n: number) => `608a0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const cohort = (n: number) =>
  ({
    created_at: "2026-11-19T00:00:00Z",
    policy_id: id(100 + n),
    policy_revision_number: n + 1,
    rate_bps: 10_000,
    scorer_id: id(200 + n),
    scorer_name: `Scorer ${n}`,
    scorer_revision_id: id(n),
    scorer_revision_number: 1,
    scorer_slug: `scorer-${n}`,
    stage_ids: [],
    terminal_statuses: ["success"],
  }) satisfies ScoreTrend["cohort"];

afterEach(cleanup);

describe("scorer trends invariants", () => {
  // Fix: 524ecf6e (#767)
  it("names and submits the charted cohort when the page of cohorts lists it, or when it is only too large for the dates, and otherwise one the page does list", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.nat(6), { minLength: 1, maxLength: 5 }),
        fc.option(fc.nat(6)),
        fc.boolean(),
        async (listed, requested, tooLarge) => {
          await act(async () => {
            render(
              <ScorerTrends
                data={{
                  cohorts: listed.map(cohort),
                  nextCohort: null,
                  nextRevision: null,
                  policyId: requested === null ? undefined : id(100 + requested),
                  revisionId: id(0),
                  revisions: [],
                  trend: null,
                  ...(tooLarge ? { limitExceeded: true } : {}),
                }}
                path="/w/acme/scorers"
                preserved={{}}
                query={{
                  from: "2026-11-19",
                  to: "2026-11-20",
                }}
                workspaceSlug="acme"
              />,
            );
          });
          try {
            const picker = screen.getByRole("combobox", { name: "Sampling cohort" });
            const { form } = screen.getByRole<HTMLButtonElement>("button", {
              name: "Apply scorer filters",
            });
            const submitted = new FormData(form!).get("cohort");
            if (tooLarge && requested !== null && !listed.includes(requested)) {
              // Its policy is not known, but a shorter range must chart the same cohort.
              expect(submitted).toBe(id(100 + requested));
              expect(picker.textContent).toContain("Selected cohort");
              return;
            }
            const shown = listed.find((n) => id(100 + n) === submitted);
            expect(listed).toContain(shown);
            if (requested !== null && listed.includes(requested)) expect(shown).toBe(requested);
            expect(picker.textContent).toContain(`Policy ${shown! + 1} · 100% sampling`);
          } finally {
            cleanup();
          }
        },
      ),
      { examples: [[[1], 0, true]], numRuns: 30 },
    );
  });
});
