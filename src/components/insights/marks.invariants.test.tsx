// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { SuiteTaskSummary } from "@/features/factory-benchmarks/benchmark-suite-view";
import { FailureGroupConfiguration } from "@/features/factory-failures/failure-group-detail-sections";
import type {
  FailureCohortMember,
  FailureCohortSummary,
} from "@/lib/factory-failures/cohort-contracts";

import { RankedBars } from "./marks";

afterEach(cleanup);

const count = fc.nat({ max: 5_000 });
const row = fc.record(
  {
    label: fc.string({ minLength: 1, maxLength: 30 }),
    note: fc.constantFrom("of 58", "13 not merged yet"),
    previous: count,
    value: count,
  },
  { requiredKeys: ["label", "value"] },
);

describe("RankedBars invariants", () => {
  // Fix: 5b040f51 (#1069)
  it("keeps all its screen-reader text inside whatever scrolling wrapper holds the bars", () => {
    fc.assert(
      fc.property(
        fc.array(row, { maxLength: 6 }),
        fc.boolean(),
        fc.constantFrom(undefined, "min-w-[640px]"),
        (rows, showHeader, className) => {
          const { getByTestId, unmount } = render(
            <div className="overflow-x-auto" data-testid="scroller">
              <RankedBars
                className={className}
                label="Failed runs by stage"
                rows={rows}
                showHeader={showHeader}
              />
            </div>,
          );
          const scroller = getByTestId("scroller");
          const hidden = [...scroller.querySelectorAll(".sr-only")];
          // `sr-only` is absolute, so it is laid out against its nearest positioned ancestor.
          const escaping = hidden.filter((element) => {
            const container = element.parentElement?.closest(
              ".relative, .absolute, .fixed, .sticky, .sr-only",
            );
            return !container || !scroller.contains(container);
          });
          const escapingMarkup = escaping.map((element) => element.outerHTML);
          unmount();
          expect(hidden.length).toBeGreaterThan(0);
          expect(escapingMarkup).toEqual([]);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("leaves room for the counts beside any names, in cards of every width on a page without a scroller", async () => {
    const styleOf = await createClassStyler();
    /** A two-digit count with "of 25" or "12 replayable" after it. */
    const VALUE_REM = 6;
    const configuration = (agent: string, runs: number) => (
      <FailureGroupConfiguration
        cohort={{ failure_count: runs, version_count: 2 } as FailureCohortSummary}
        complete
        labels={{
          agentHref: () => "/agent",
          agentName: agent,
          promptRevisionNumbers: new Map([["prompt-0", 11]]),
          revisionHref: () => "/revision",
          revisions: new Map(),
          scorerHref: () => "/scorer",
        }}
        members={Array.from(
          { length: runs },
          (_, index) =>
            ({
              configuration: {
                agent_prompt_revision_id: `prompt-${index % 2}`,
                definition_revision_id: "definition",
                execution_revision_id: "execution",
                model_name: "model",
                model_provider: "provider",
              },
              run_id: `run-${index}`,
              source: { kind: "validation" },
              stage_name: "Build",
            }) as unknown as FailureCohortMember,
        )}
      />
    );
    const suite = (label: string, total: number) => {
      const rows = [{ key: label, label, replayable: total, total, unknown: false }];
      return (
        <SuiteTaskSummary
          coverage={{ byStage: rows, byTag: rows, uncoveredStages: [], uncoveredTags: [] }}
          now="2026-09-06T12:00:00.000Z"
          revisionNumber={1}
          stats={{
            cannotReplay: 0,
            newestSource: null,
            notChecked: 0,
            oldestSource: null,
            replayable: total,
            total,
            withoutSource: 0,
          }}
        />
      );
    };
    fc.assert(
      fc.property(
        fc.constantFrom(configuration, suite),
        fc.stringMatching(/^[A-Za-z]{1,24}( [a-z-]{1,24}){0,4}$/),
        fc.integer({ max: 25, min: 2 }),
        // 254px is what a 320px phone leaves inside a card.
        fc.integer({ max: 900, min: 254 }),
        (page, name, runs, containerPx) => {
          const { container, unmount } = render(page(name, runs));
          const containerRem = containerPx / 16;
          const tables = [...container.querySelectorAll("table")];
          const widths = tables.flatMap((table) =>
            [...table.querySelectorAll("tbody tr")].map((row) => {
              const style = (element: Element) =>
                styleOf(element.className, {
                  containerRem: table.closest('[class~="@container"]') ? containerRem : undefined,
                  coarsePointer: false,
                  widthRem: 90,
                });
              const [cell, bar] = row.children;
              const text = style(cell!.firstElementChild!);
              const cap = /^min\(([\d.]+)rem, 100cqw - ([\d.]+)rem\)$/.exec(
                text["max-width"] ?? "",
              );
              const nameRem = cap
                ? Math.min(Number(cap[1]), containerRem - Number(cap[2])) +
                  lengthInRem(style(cell!)["padding-right"])!
                : lengthInRem(style(cell!)["max-width"])!;
              return {
                needed: nameRem + lengthInRem(style(bar!)["min-width"])! + VALUE_REM,
                // A name narrower than on a desktop is wrapped in full, not cut short.
                whole: !cap || text["white-space"] === "normal",
              };
            }),
          );
          unmount();
          expect(widths.length).toBeGreaterThan(0);
          for (const { needed, whole } of widths) {
            expect(needed).toBeLessThanOrEqual(containerRem);
            expect(whole).toBe(true);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
