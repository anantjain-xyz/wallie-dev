// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { jsxSites, loadStylesheet, toPixels, type Stylesheet } from "@/app/stylesheet.fixtures";
import { PortalRootProvider } from "@/components/ui/portal-root";
import { Constants } from "@/lib/supabase/database.types";

import { RunsList } from "./runs-list";
import { RunsListFilters } from "./runs-list-filters";
import { catalogRun, NOW, uuid, WORKSPACE_ID } from "./runs-list.fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }) }));

let styles: Stylesheet;

beforeAll(async () => {
  styles = await loadStylesheet(
    new Set(jsxSites().flatMap((site) => site.classVariants.join(" ").split(/\s+/))),
  );
}, 60_000);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The value of an inherited property on an element at a viewport width. */
function inherited(element: Element, prop: string, width: number): string | null {
  for (let scope: Element | null = element; scope; scope = scope.parentElement) {
    const value = styles.value(scope, prop, { height: 844, width });
    if (value && value !== "inherit") return value;
  }
  return null;
}

/** Whether the element or anything around it is not displayed at a viewport width. */
function isHidden(element: Element, width: number) {
  for (let scope: Element | null = element; scope; scope = scope.parentElement)
    if (styles.value(scope, "display", { height: 844, width }) === "none") return true;
  return false;
}

const seconds = fc.option(fc.integer({ max: 900_000, min: 0 }));
const runArbitrary = fc
  .record({
    cost: fc.option(fc.double({ max: 99_999, min: 0, noNaN: true })),
    finalized: fc.boolean(),
    provenance: fc.constantFrom("reported" as const, "estimated" as const, "unavailable" as const),
    startedAgo: seconds,
    status: fc.constantFrom(...Constants.public.Enums.agent_run_status),
    title: fc.string({ maxLength: 60, minLength: 1 }),
    took: seconds,
  })
  .map(({ cost, finalized, provenance, startedAgo, status, title, took }) => {
    const at = (ago: number) => new Date(Date.parse(NOW) - ago * 1000).toISOString();
    const startedAt = startedAgo === null ? null : at(startedAgo);
    return {
      createdAt: startedAt ?? NOW,
      finishedAt: startedAgo === null || took === null ? null : at(Math.max(0, startedAgo - took)),
      sessionTitle: title,
      startedAt,
      status,
      usage: {
        costProvenance: provenance,
        finalized,
        inputTokens: null,
        outputTokens: null,
        tokenProvenance: "unavailable" as const,
        totalCostUsd: cost,
      },
    };
  });

describe("Runs list on its real stylesheet", () => {
  // Fix: 09b8baf4 (#1000)
  it("never lets a duration, cost or start time in the All runs table break across lines from md up", () => {
    fc.assert(
      fc.property(
        fc.array(runArbitrary, { maxLength: 5, minLength: 1 }),
        fc.integer({ max: 2560, min: 768 }),
        (items, width) => {
          cleanup();
          const runs = items.map((item, index) => catalogRun(index, item));
          render(
            <PortalRootProvider>
              <RunsList
                data={{
                  query: {},
                  state: {
                    kind: "ready",
                    page: { nextCursor: null, runs },
                  },
                  workspaceId: WORKSPACE_ID,
                  workspaceSlug: "acme",
                }}
                initialNow={NOW}
              />
            </PortalRootProvider>,
          );
          const table = screen.getByRole("table", { name: "Runs" });
          const headings = [...table.querySelectorAll("thead th")].map((cell) => cell.textContent);
          const rows = [...table.querySelectorAll("tbody tr")];
          expect(rows).toHaveLength(runs.length);
          const breakable = rows.flatMap((row) =>
            ["Duration", "Cost", "Started"].flatMap((heading) => {
              const cell = row.children[headings.indexOf(heading)]!;
              return [cell, ...cell.querySelectorAll("*")]
                .filter((element) => inherited(element, "white-space", width) !== "nowrap")
                .map((element) => `${heading}: ${element.textContent}`);
            }),
          );
          expect(breakable).toEqual([]);
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: 0feef036 (#1076)
  it("lists sessions below 640px only inside a sheet that scrolls within the screen, never in a popup", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ max: 12, min: 0 }),
        fc.array(
          fc.record({
            height: fc.integer({ max: 1000, min: 320 }),
            width: fc.integer({ max: 639, min: 280 }),
          }),
          { maxLength: 6, minLength: 2 },
        ),
        fc.integer({ max: 2000, min: 640 }),
        async (sessions, phones, wide) => {
          cleanup();
          const options = Array.from({ length: sessions }, (_, index) => ({
            id: uuid("b", index),
            label: `#${index + 1} Session`,
          }));
          vi.stubGlobal("fetch", async () => Response.json(options));
          render(
            <PortalRootProvider>
              <RunsListFilters
                invalidQuery={false}
                query={{}}
                stages={[]}
                workspaceId={WORKSPACE_ID}
                workspaceSlug="acme"
              />
            </PortalRootProvider>,
          );
          // The picker with the popup list belongs to wider screens.
          const popupPicker = screen.getByRole("combobox", { name: "Session" });
          expect(phones.filter(({ width }) => !isHidden(popupPicker, width))).toEqual([]);
          expect(isHidden(popupPicker, wide)).toBe(false);

          fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
          const sheet = await screen.findByRole("dialog", { name: "Filters" });
          const list = await within(sheet).findByRole("list", { name: "Session matches" });
          await within(list).findAllByRole("radio");
          if (sessions) await within(list).findByRole("radio", { name: `#${sessions} Session` });
          expect(within(list).getAllByRole("radio")).toHaveLength(sessions + 1);

          for (const phone of phones) {
            let scroller: Element = list;
            while (scroller !== sheet) {
              // In normal flow, so the list grows the scrolling body and not the page.
              expect(styles.value(scroller, "position", phone) ?? "static").toMatch(
                /^(?:static|relative)$/,
              );
              if (styles.value(scroller, ["overflow-y", "overflow"], phone) === "auto") break;
              scroller = scroller.parentElement!;
            }
            expect(scroller).not.toBe(sheet);
            const height = styles
              .value(sheet, "max-height", phone)!
              .replaceAll("100dvh", `${phone.height}px`);
            expect(toPixels(height, phone)).toBeLessThanOrEqual(phone.height);
            // The sheet is a column at most that tall, and its scrolling body gives way first.
            expect(scroller.parentElement).toBe(sheet);
            expect(styles.value(sheet, "display", phone)).toBe("flex");
            expect(styles.value(sheet, "flex-direction", phone)).toBe("column");
            expect(styles.value(scroller, "min-height", phone)).toBe("0");
            expect(styles.value(scroller, ["flex", "flex-shrink"], phone)).toBe("1 1 auto");
          }
        },
      ),
      { numRuns: 8 },
    );
  });
});
