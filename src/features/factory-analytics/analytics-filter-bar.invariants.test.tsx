// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import { AnalyticsFilterBar } from "./analytics-filter-bar";
import type { AnalyticsFilterChanges } from "./analytics-filter-model";
import { analyticsFieldsHref, applyAnalyticsFields } from "./analytics-navigation";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const action = "/w/demo/analytics";
const core = { factory: "factory", from: "2026-11-01", to: "2026-11-08", dimension: "model" };
const scorer = { scorerRevision: "revision", scoreSnapshot: "snapshot" };
const hrefOf = (changes: AnalyticsFilterChanges) =>
  analyticsFieldsHref(action, applyAnalyticsFields(changes, core, {}, scorer));
const period = { from: "2026-10-09", to: "2026-11-08" };

afterEach(cleanup);

type Choice = { changes: AnalyticsFilterChanges; choose: () => void };
const environment = (name: string, value: string | undefined): Choice => ({
  changes: { environment: value },
  choose: () => {
    fireEvent.click(screen.getByRole("combobox", { name: /Deploy environment/ }));
    fireEvent.click(screen.getByRole("option", { name }));
  },
});
const choices: Choice[] = [
  {
    changes: { compare: "previous" },
    choose: () => fireEvent.click(screen.getByRole("button", { name: /^Compare to previous/ })),
  },
  environment("staging", "staging"),
  environment("All", undefined),
  {
    changes: { from: "2026-10-01", to: "2026-11-01" },
    choose: () => {
      if (!screen.queryByRole("form", { name: "Custom dates" }))
        fireEvent.click(screen.getByRole("button", { name: "Custom" }));
      fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2026-10-01" } });
      fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2026-10-31" } });
      fireEvent.submit(screen.getByRole("form", { name: "Custom dates" }));
    },
  },
];

it("keeps every filter chosen while the page is still loading the previous one", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...choices), { minLength: 2, maxLength: 4 }),
      async (chosen) => {
        cleanup();
        push.mockReset();
        const loads: (() => void)[] = [];
        push.mockImplementation(() => new Promise<void>((loaded) => loads.push(loaded)));
        render(
          <AnalyticsFilterBar
            action={action}
            comparing={false}
            core={core}
            days={7}
            environments={["production", "staging"]}
            preset="custom"
            presets={[
              {
                value: "30d",
                label: "30d",
                href: hrefOf(period),
                days: 30,
                changes: period,
                rangeLabel: "9 Oct to 7 Nov 2026, UTC",
              },
            ]}
            rangeLabel="1 to 7 Nov 2026, UTC"
            scorer={scorer}
          />,
        );
        let changes: AnalyticsFilterChanges = {};
        for (const { changes: next, choose } of chosen) {
          choose();
          await act(async () => {});
          changes = { ...changes, ...next };
          expect(push.mock.lastCall![0]).toBe(hrefOf(changes));
          // A period link leaves with the same filters, and changes only the dates.
          expect(screen.getByRole("link", { name: "30d" }).getAttribute("href")).toBe(
            hrefOf({ ...changes, ...period }),
          );
        }

        // Once the page has loaded, its own filters are the only starting point.
        await act(async () => loads.forEach((loaded) => loaded()));
        choices[1].choose();
        expect(push.mock.lastCall![0]).toBe(hrefOf(choices[1].changes));
        await act(async () => loads.forEach((loaded) => loaded()));
      },
    ),
    { numRuns: 25 },
  );
});
