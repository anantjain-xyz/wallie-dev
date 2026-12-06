import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import {
  FAILURE_CHIP_ROW_CLASS,
  FAILURE_SELECT_ROW_CLASS,
  FailureGroupFilters,
} from "./failure-group-filters";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function filters(applied = { symptom: "", revision: "", disposition: "" }) {
  return renderToStaticMarkup(
    <FailureGroupFilters
      applied={applied}
      clearHref="/groups?factory=f"
      factoryId="f"
      path="/groups"
      pinned={[]}
      revisions={{ options: [], next: null }}
    />,
  );
}

it("keeps the state chips and Clear on one sideways-scrolling row below sm", () => {
  const html = filters({ symptom: "", revision: "", disposition: "open" });
  const start = html.indexOf(`<div class="${FAILURE_CHIP_ROW_CLASS}">`);
  expect(start).toBeGreaterThan(-1);
  const row = html.slice(start, html.indexOf("</div>", start));
  expect(row).toContain("overflow-x-auto");
  // From sm the wrapper drops out and the chips join the filter row as before.
  expect(row).toContain("sm:contents");
  expect(row.match(/ui-filter-chip /g)).toHaveLength(3);
  expect(row).toContain('aria-current="true"');
  expect(row).toContain("Clear filters");
  // The selects stay outside the scrolling row.
  expect(row).not.toContain("Failure type");
  expect(html.indexOf("Failure type")).toBeLessThan(start);
});

it("keeps both selects on one sideways-scrolling row below sm", () => {
  const html = filters();
  const start = html.indexOf(`<div class="${FAILURE_SELECT_ROW_CLASS}">`);
  expect(start).toBeGreaterThan(-1);
  expect(FAILURE_SELECT_ROW_CLASS).toContain("overflow-x-auto");
  expect(FAILURE_SELECT_ROW_CLASS).toContain("sm:contents");
  const row = html.slice(start, html.indexOf(`<div class="${FAILURE_CHIP_ROW_CLASS}">`));
  expect(row).toContain("Failure type");
  expect(row).toContain("Factory revision");
  expect(row).not.toContain("ui-filter-chip");
});

it("leaves Clear out until a filter is applied", () => {
  expect(filters()).not.toContain("Clear filters");
});
