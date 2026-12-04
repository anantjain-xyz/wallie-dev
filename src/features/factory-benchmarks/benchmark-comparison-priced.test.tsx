// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatUtcDate } from "@/components/insights/format";
import { PortalRootProvider } from "@/components/ui/portal-root";

import {
  buildComparison,
  buildFrontier,
  finishedSpecs,
  fixtureId,
  fixtureKey,
} from "./benchmark-comparison.fixtures";
import {
  ComparisonVerdict,
  GiveUpSection,
  QualityCostSection,
  RouteWorkSection,
  rowId,
} from "./benchmark-comparison-frontier";
import { comparisonIdentities, configurationNames } from "./benchmark-comparison-model";
import {
  MODEL_PRICES_ANCHOR,
  MODEL_PRICES_HEADING,
  modelPriceRows,
} from "./benchmark-model-price-model";
import { BenchmarkModelPrices } from "./benchmark-model-prices";
import { BenchmarkRoutingDraft, DraftRoutingChangeButton } from "./benchmark-routing-draft";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const priceRevision = { id: fixtureId(90), revision: 1, createdAt: "2026-12-01T09:00:00Z" };
const enteredOn = formatUtcDate(priceRevision.createdAt);
const pricedSpecs = finishedSpecs.map((spec) =>
  spec.position === 2 ? { ...spec, pricedTrials: 12, pricedUsd: "3.6", priceRevision } : spec,
);

function setup(specs = pricedSpecs) {
  const frontier = buildFrontier(specs);
  const comparison = buildComparison(specs, "active");
  const names = configurationNames(comparisonIdentities(frontier, comparison));
  return { comparison, frontier, names };
}

describe("priced cost on a finished comparison", () => {
  it("labels the recommendation's cost as priced", () => {
    const { comparison, frontier, names } = setup();
    render(
      <ComparisonVerdict
        comparison={comparison}
        frontier={frontier}
        mode="result"
        names={names}
        routingAvailable
        suiteHref="/suite"
      />,
    );
    expect(
      screen.getByRole("region", {
        name: "Route this work to model-small: 83% pass rate at $0.30 per trial (priced), the cheapest configuration above the 80% floor.",
      }),
    ).toBeVisible();
  });

  it("gives priced and measured cost the same label treatment, with an explanation", () => {
    const { comparison, frontier, names } = setup();
    render(<QualityCostSection comparison={comparison} frontier={frontier} names={names} />);
    expect(
      screen.getByRole("figure", { name: /Pass rate against measured or priced cost per trial/ }),
    ).toBeVisible();
    const table = screen.getByRole("table", { name: "Configurations, ranked on this basis" });
    const priced = table.querySelector(`#${rowId(fixtureKey(2))}`) as HTMLElement;
    expect(within(priced).getByText("Priced", { exact: true })).toBeVisible();
    expect(
      within(priced).getByText(
        `Tokens measured in each trial × the price entered on ${enteredOn}.`,
      ),
    ).toBeVisible();
    const measured = table.querySelector(`#${rowId(fixtureKey(1))}`) as HTMLElement;
    expect(within(measured).getByText("Measured", { exact: true })).toBeVisible();
    expect(within(measured).queryByText("Priced", { exact: true })).toBeNull();
    expect(screen.getByText("Cost measured or priced.")).toBeVisible();
    expect(
      screen.getByText(/1 configuration uses priced cost: tokens measured in each trial/),
    ).toBeVisible();
  });

  it("notes priced run cost in what you give up", () => {
    const { comparison, frontier, names } = setup();
    render(<GiveUpSection comparison={comparison} frontier={frontier} names={names} number={1} />);
    const tiles = screen.getByRole("list", { name: "model-small against the baseline" });
    expect(within(tiles).getAllByRole("listitem")[1]).toHaveTextContent(
      "Run plus scoring, run cost priced",
    );
  });

  it("carries priced evidence into Draft routing change", () => {
    const { comparison, frontier, names } = setup();
    renderInPortal(
      <RouteWorkSection
        comparison={comparison}
        definitionHref="/definition"
        frontier={frontier}
        names={names}
        routingDraft={{
          workspaceId: fixtureId(1),
          workspaceSlug: "delivery-team",
          factoryId: fixtureId(5),
          factoryName: "Product delivery",
        }}
      />,
    );
    expect(screen.getByText("Cost measured or priced for 12 of 12")).toBeVisible();
    expect(screen.getByText("$0.30 per trial, priced")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Draft routing change for model-small/ }));
    expect(
      screen.getByRole("spinbutton", { name: "Maximum mean cost per trial (USD)" }),
    ).toHaveAccessibleDescription("Priced $0.30 per trial");
  });
});

describe("comparisons without measured or priced cost", () => {
  const unavailableSpecs = finishedSpecs.map((spec) =>
    spec.position === 4
      ? {
          ...spec,
          cost: null,
          unavailableCost: 12,
          exclusions: ["unavailable_cost" as const],
        }
      : spec,
  );

  it("points from cost unavailable to price entry", () => {
    const { comparison, frontier, names } = setup(unavailableSpecs);
    render(
      <QualityCostSection
        comparison={comparison}
        frontier={frontier}
        names={names}
        pricesHref="#model-prices"
      />,
    );
    const row = screen
      .getByRole("table", { name: "Configurations, ranked on this basis" })
      .querySelector(`#${rowId(fixtureKey(4))}`) as HTMLElement;
    expect(within(row).getByText("Cost unavailable")).toBeVisible();
    expect(
      within(row).getByText("No measured or priced cost for one or more trials"),
    ).toBeVisible();
    expect(within(row).getByRole("link", { name: "Enter a model price" })).toHaveAttribute(
      "href",
      "#model-prices",
    );
    expect(
      screen.getByRole("figure", { name: /Pass rate against measured cost per trial/ }),
    ).toBeVisible();
  });

  it("keeps the result readable when model prices could not be loaded", () => {
    const { comparison, frontier, names } = setup(unavailableSpecs);
    render(
      <>
        <QualityCostSection
          comparison={comparison}
          frontier={frontier}
          names={names}
          pricesHref={`#${MODEL_PRICES_ANCHOR}`}
        />
        <BenchmarkModelPrices
          canManage
          loadFailed
          rows={modelPriceRows(frontier.items, new Map())}
          workspaceId={fixtureId(1)}
        />
      </>,
    );
    const table = screen.getByRole("table", { name: "Configurations, ranked on this basis" });
    expect(within(table).getAllByRole("row").length).toBeGreaterThan(1);
    const link = within(table.querySelector(`#${rowId(fixtureKey(4))}`) as HTMLElement).getByRole(
      "link",
      { name: "Enter a model price" },
    );
    const target = document.getElementById(link.getAttribute("href")!.slice(1));
    expect(target).toBe(screen.getByRole("region", { name: "Model prices" }));
    expect(within(target!).getByRole("alert")).toHaveTextContent(
      "Model prices could not be loaded.",
    );
  });

  it("explains why no routing change is offered and where to enter a price", () => {
    const specs = unavailableSpecs.map((spec) => ({
      ...spec,
      recommended: false,
      status: "excluded" as const,
      cost: null,
      unavailableCost: 12,
      exclusions: ["unavailable_cost" as const],
      dominatedBy: undefined,
    }));
    const { comparison, frontier, names } = setup(specs);
    render(
      <ComparisonVerdict
        comparison={comparison}
        frontier={frontier}
        mode="result"
        names={names}
        pricesHref="#model-prices"
        routingAvailable={false}
        suiteHref="/suite"
      />,
    );
    const verdict = screen.getByRole("region", {
      name: "No clear winner: no configuration meets the 80% floor with complete measured or priced cost.",
    });
    expect(verdict).toHaveTextContent(
      "Some configurations have no cost, so Draft routing change isn’t offered for them. A model price applies to comparisons frozen after it is saved.",
    );
    expect(within(verdict).getByRole("link", { name: "Enter a model price" })).toHaveAttribute(
      "href",
      "#model-prices",
    );
  });
});

function renderInPortal(node: ReactNode) {
  return render(<PortalRootProvider>{node}</PortalRootProvider>);
}

it("sends a routing draft rejected for missing cost to price entry", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: "The candidate needs measured or priced cost for all comparable trials." },
          { status: 422 },
        ),
      ),
  );
  renderInPortal(
    <>
      <h2 id={MODEL_PRICES_HEADING} tabIndex={-1}>
        Model prices
      </h2>
      <BenchmarkRoutingDraft
        context={{
          workspaceId: fixtureId(1),
          workspaceSlug: "delivery-team",
          factoryId: fixtureId(2),
          factoryName: "Product delivery",
          experimentId: fixtureId(3),
          suiteRevisionId: fixtureId(4),
          scorerRevisionId: fixtureId(5),
          qualityFloorBps: 8_000,
          minimumResolved: 2,
        }}
      >
        <DraftRoutingChangeButton candidate={{ key: "a".repeat(64), label: "Candidate" }} />
      </BenchmarkRoutingDraft>
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Draft routing change for Candidate" }));
  const dialog = within(screen.getByRole("dialog", { name: "Draft routing change" }));
  fireEvent.change(dialog.getByRole("textbox", { name: "Task class name" }), {
    target: { value: "Bug fix" },
  });
  fireEvent.change(dialog.getByRole("textbox", { name: "Task class slug" }), {
    target: { value: "bug-fix" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create routing draft" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "The candidate needs measured or priced cost for all comparable trials.",
  );
  expect(
    dialog.getByText(
      /Enter a price for this model under Model prices, then freeze a new comparison/,
    ),
  ).toBeVisible();
  fireEvent.click(dialog.getByRole("link", { name: "Go to model prices" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(screen.getByRole("heading", { name: "Model prices" })).toHaveFocus());
});
