// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";

import {
  buildComparison,
  buildFrontier,
  finishedSpecs,
  fixtureKey,
  runningSpecs,
} from "./benchmark-comparison.fixtures";
import {
  comparisonMode,
  ComparisonVerdict,
  GiveUpSection,
  hasGiveUp,
  ProgressNextSteps,
  ProgressSection,
  QualityCostSection,
  RouteWorkSection,
  rowId,
  scoringPending,
} from "./benchmark-comparison-frontier";
import { comparisonIdentities, configurationNames } from "./benchmark-comparison-model";
import {
  BenchmarkComparisonRunDetails,
  BenchmarkComparisonTrials,
} from "./benchmark-comparison-results";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

function setup(
  specs = finishedSpecs,
  scheduleState: "active" | "paused" | "unconfigured" = "active",
) {
  const frontier = buildFrontier(specs);
  const comparison = buildComparison(specs, scheduleState);
  const names = configurationNames(comparisonIdentities(frontier, comparison));
  return { comparison, frontier, names };
}

function renderInPortal(node: ReactNode) {
  return render(<PortalRootProvider>{node}</PortalRootProvider>);
}

describe("finished comparison", () => {
  const { comparison, frontier, names } = setup();

  it("leads with the recommendation, the baseline trade-off and one routing action", () => {
    expect(comparisonMode(frontier, comparison, false)).toBe("result");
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
    const verdict = screen.getByRole("region", {
      name: "Route this work to model-small: 83% pass rate at $0.30 per trial, the cheapest configuration above the 80% floor.",
    });
    expect(verdict).toHaveAttribute("data-tone", "good");
    expect(verdict).toHaveTextContent(
      "Against the baseline model-large it passed 10 of 12 trials to the baseline’s 11 and costs 67% less.",
    );
    expect(verdict).toHaveTextContent(
      "The ranges overlap, so this run does not show a quality difference either way.",
    );
    expect(within(verdict).getByRole("link", { name: "Draft routing change" })).toHaveAttribute(
      "href",
      "#route-work",
    );
  });

  it("offers no routing action to members who cannot draft", () => {
    render(
      <ComparisonVerdict
        comparison={comparison}
        frontier={frontier}
        mode="result"
        names={names}
        routingAvailable={false}
        suiteHref="/suite"
      />,
    );
    expect(screen.queryByRole("link", { name: "Draft routing change" })).toBeNull();
  });

  it("shows what the recommendation gives up against the baseline", () => {
    expect(hasGiveUp(frontier)).toBe(true);
    render(<GiveUpSection comparison={comparison} frontier={frontier} names={names} number={1} />);
    const tiles = screen.getByRole("list", { name: "model-small against the baseline" });
    const [rate, cost, duration] = within(tiles).getAllByRole("listitem");
    expect(rate).toHaveTextContent("Pass rate");
    expect(rate).toHaveTextContent("83.3%");
    expect(rate).toHaveTextContent("8.3 pts");
    expect(rate).toHaveTextContent("vs baseline 91.7%");
    expect(rate).toHaveTextContent("10 of 12 trials passed");
    expect(cost).toHaveTextContent("$0.30");
    expect(cost).toHaveTextContent("67%");
    expect(cost).toHaveTextContent("vs baseline $0.90");
    expect(duration).toHaveTextContent("3m 10s");
    expect(duration).toHaveTextContent("vs baseline 4m 40s");
    expect(duration).toHaveTextContent("95th percentile 6m 40s");
  });

  it("puts every configuration on one chart and one table, with honest ranges", () => {
    render(
      <QualityCostSection comparison={comparison} frontier={frontier} names={names} number={2} />,
    );
    expect(screen.getByRole("heading", { name: "Quality against cost" })).toBeVisible();
    expect(
      screen.getByRole("figure", { name: /Pass rate against measured cost per trial/ }),
    ).toBeVisible();
    expect(screen.getByText("Quality difference not established.")).toBeVisible();
    expect(
      screen.getByText("Ranges are the lowest and highest repeat, not confidence intervals."),
    ).toBeVisible();
    const table = screen.getByRole("table", { name: "Configurations, ranked on this basis" });
    const recommended = table.querySelector(`#${rowId(fixtureKey(2))}`) as HTMLElement;
    expect(within(recommended).getByText("Recommended", { exact: true })).toBeVisible();
    expect(within(recommended).getByText("75%–92% across 3 repeats")).toBeVisible();
    expect(within(recommended).getByText("$0.28–$0.32 across 3 repeats")).toBeVisible();
    expect(within(recommended).getByText("3m 10s · 6m 40s")).toBeVisible();
    const tiny = table.querySelector(`#${rowId(fixtureKey(4))}`) as HTMLElement;
    expect(within(tiny).getByText("Not ranked")).toBeVisible();
    expect(within(tiny).getByText("Below the 80% floor")).toBeVisible();
    expect(
      within(table.querySelector(`#${rowId(fixtureKey(3))}`) as HTMLElement).getByText(
        "Beaten by model-small",
      ),
    ).toBeVisible();
  });

  it("drafts for the recommendation first and the other ranked configurations on request", () => {
    renderInPortal(
      <RouteWorkSection
        comparison={comparison}
        definitionHref="/definition"
        frontier={frontier}
        names={names}
        number={3}
        routingDraft={{
          factoryId: "f",
          factoryName: "Factory",
          workspaceId: "w",
          workspaceSlug: "s",
        }}
      />,
    );
    expect(screen.getByRole("list", { name: "Route work" })).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Draft routing change for model-small · Candidate 1 · Codex",
      }),
    ).toHaveTextContent("Draft routing change");
    expect(
      screen.getByRole("button", {
        name: "Draft routing change for model-large · Baseline · Codex",
      }),
    ).toHaveTextContent("model-large");
    expect(screen.getAllByRole("button", { name: /^Draft routing change for / })).toHaveLength(3);
    expect(screen.getByText("Pass rate 83.3%")).toBeVisible();
    expect(screen.getByText("floor 80%")).toBeVisible();
  });

  it("lists trials with their run, score, duration and cost", () => {
    render(
      <BenchmarkComparisonTrials
        comparison={comparison}
        names={names}
        pageKey="page"
        scorerRevisionId={frontier.scorer!.id}
        trialHref={(id) => `/trial/${id}`}
      />,
    );
    const table = screen.getByRole("table", { name: "Frozen trials" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Repeat 1 of 3");
    expect(within(rows[0]).getByText("Failed")).toBeVisible();
    expect(rows[0]).toHaveTextContent("3m 02s");
    expect(rows[0]).toHaveTextContent("$0.30");
    expect(rows[1]).toHaveTextContent("Timed out");
    expect(rows[1]).toHaveTextContent("Not scored · counts as not passed");
    expect(
      within(rows[0]).getByRole("link", { name: /Retry a timed-out sandbox/ }),
    ).toHaveAttribute("id", `trial-${comparison.trialRows[0].trialId}`);
  });

  it("states run costs with their provenance and the frozen inputs", () => {
    render(
      <BenchmarkComparisonRunDetails
        comparison={comparison}
        policyLabel="Revision 1 · Tool calls blocked"
        scheduleSummary="Active · nothing left to run"
        suiteHref="/suite"
      />,
    );
    expect(
      screen.getByRole("img", { name: /Measured cost by part: runs \$40.50, scoring \$6.25/ }),
    ).toBeVisible();
    expect(screen.getByText("$46.75 measured")).toBeVisible();
    expect(screen.getByText(/Budget reserves are not charges\./)).toBeVisible();
    expect(screen.getByText("52 planned · 48 compared · 4 excluded")).toBeVisible();
    expect(screen.getByText("15m")).toBeVisible();
  });

  it("keeps the schedule action and its note while a scorer is still to be chosen", () => {
    render(
      <ComparisonVerdict
        comparison={comparison}
        frontier={frontier}
        mode="choose"
        names={names}
        routingAvailable
        scheduleAction={<button type="button">Resume trials</button>}
        scheduleNote="This comparison is read-only."
        suiteHref="/suite"
      />,
    );
    expect(screen.getByRole("button", { name: "Resume trials" })).toBeVisible();
    expect(screen.getByText("This comparison is read-only.")).toBeVisible();
  });

  it("extends the scale to the lowest repeat so range marks are not clipped", () => {
    const [first, ...rest] = frontier.items;
    const widened = {
      ...frontier,
      items: [{ ...first, spread: { ...first.spread, minPassRateBps: 2500 } }, ...rest],
    };
    render(<QualityCostSection comparison={comparison} frontier={widened} names={names} />);
    expect(screen.getByRole("columnheader", { name: /^Repeat range, 10%–100%/ })).toBeVisible();
  });

  it("never drafts a different configuration than the one the verdict recommends", () => {
    const offPage = {
      ...frontier,
      items: frontier.items.filter(({ isRecommended }) => !isRecommended),
    };
    renderInPortal(
      <RouteWorkSection
        comparison={comparison}
        definitionHref="/definition"
        frontier={offPage}
        names={names}
        routingDraft={{
          factoryId: "f",
          factoryName: "Factory",
          workspaceId: "w",
          workspaceSlug: "s",
        }}
      />,
    );
    expect(
      screen.getByText(/The recommended configuration is on another page of configurations\./),
    ).toBeVisible();
    expect(screen.queryByText("Evidence the rule will carry")).toBeNull();
    for (const button of screen.getAllByRole("button", { name: /^Draft routing change for / })) {
      expect(button).not.toHaveTextContent("Draft routing change");
    }
  });
});

describe("comparison still running", () => {
  const { comparison, frontier, names } = setup(runningSpecs);

  it("says how much is left instead of recommending", () => {
    expect(comparisonMode(frontier, comparison, false)).toBe("progress");
    render(
      <ComparisonVerdict
        comparison={comparison}
        frontier={frontier}
        mode="progress"
        names={names}
        routingAvailable
        suiteHref="/suite"
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "No recommendation yet: 9 of 48 trials are still to run.",
      }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Inspect finished trials" })).toHaveAttribute(
      "href",
      "#comparison-trials",
    );
  });

  it.each([
    {
      scheduleState: "canceled" as const,
      counts: { pending: 0, running: 0, canceled: 9 },
      reason: "no_eligible_candidate" as const,
      headline: "No recommendation: the schedule was canceled with 9 trials not run.",
    },
    {
      scheduleState: "paused" as const,
      counts: { pending: 0, running: 0 },
      reason: "comparison_in_progress" as const,
      headline: "Paused with scores still to come.",
    },
  ])("explains a $scheduleState schedule with nothing left to start", (state) => {
    const stopped = {
      ...comparison,
      counts: { ...comparison.counts, ...state.counts },
      scheduleState: state.scheduleState,
    };
    const unavailable = {
      ...frontier,
      recommendation: { ...frontier.recommendation, reason: state.reason },
    } as typeof frontier;
    render(
      <ComparisonVerdict
        comparison={stopped}
        frontier={unavailable}
        mode={comparisonMode(unavailable, stopped, false)}
        names={names}
        routingAvailable
        suiteHref="/suite"
      />,
    );
    expect(screen.getByRole("heading", { name: state.headline })).toBeVisible();
  });

  it("shows progress and whether each configuration can be ranked", () => {
    render(
      <>
        <ProgressSection
          comparison={comparison}
          frontier={frontier}
          names={names}
          scheduleSentence="Schedule active."
        />
        <ProgressNextSteps
          comparison={comparison}
          frontier={frontier}
          names={names}
          refresh={null}
        />
      </>,
    );
    const table = screen.getByRole("table", { name: "Progress by configuration" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Ready")).toBeVisible();
    expect(within(rows[1]).getByText("Running")).toBeVisible();
    expect(rows[1]).toHaveTextContent("3 trials to go");
    expect(rows[1]).toHaveTextContent("1 running · 2 waiting");
    expect(within(rows[3]).getByText("Not ranked")).toBeVisible();
    expect(rows[3]).toHaveTextContent("2 trials unavailable");
    const steps = screen.getByRole("list", { name: "What to do next" });
    expect(steps).toHaveTextContent("Wait for 9 trials to finish");
    expect(steps).toHaveTextContent("model-tiny will stay unranked");
  });

  it("names the start action when the comparison has not started", () => {
    const pending = runningSpecs.map((spec) => ({
      ...spec,
      pass: 0,
      resolved: 0,
      terminal: 0,
      running: 0,
      pending: 12,
      cost: null,
      range: null,
      costRange: null,
      status: "excluded" as const,
      exclusions: ["incomplete_execution" as const],
    }));
    const fresh = setup(pending, "unconfigured");
    render(
      <ComparisonVerdict
        comparison={fresh.comparison}
        frontier={fresh.frontier}
        mode={comparisonMode(fresh.frontier, fresh.comparison, false)}
        names={fresh.names}
        routingAvailable
        scheduleAction={<button type="button">Start trials</button>}
        suiteHref="/suite"
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "No trials have run: this comparison has not been started.",
      }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Start trials" })).toBeVisible();
  });

  it("counts active runs as running and labels idle configurations as waiting", () => {
    const [first, second, third, fourth] = frontier.items;
    const idle = {
      ...frontier,
      items: [
        first,
        { ...second, counts: { ...second.counts, started: second.counts.terminal + 1 } },
        { ...third, counts: { ...third.counts, started: third.counts.terminal } },
        fourth,
      ],
    };
    const idleRuns = {
      ...comparison,
      candidates: comparison.candidates.map((candidate) =>
        candidate.candidateKey === third.candidateKey
          ? {
              ...candidate,
              counts: {
                ...candidate.counts,
                pending: candidate.counts.pending + candidate.counts.running,
                running: 0,
              },
            }
          : candidate,
      ),
    };
    render(
      <ProgressSection
        comparison={idleRuns}
        frontier={idle}
        names={names}
        scheduleSentence="Schedule active."
      />,
    );
    const rows = within(screen.getByRole("table", { name: "Progress by configuration" }))
      .getAllByRole("row")
      .slice(1);
    expect(within(rows[1]).getByRole("img", { name: /running or scoring 1/ })).toBeVisible();
    expect(within(rows[1]).getByText("Running")).toBeVisible();
    expect(within(rows[2]).getByText("Waiting")).toBeVisible();
    expect(rows[2]).toHaveTextContent("6 trials to go");
  });

  it("still counts running trials when others ended without starting", () => {
    const [first, second, third, fourth] = frontier.items;
    // Two of the third configuration's trials were canceled before they began:
    // they are ended but were never started, while two others are running.
    const canceled = {
      ...frontier,
      items: [
        first,
        second,
        {
          ...third,
          counts: {
            ...third.counts,
            started: third.counts.terminal,
            terminal: third.counts.terminal + 2,
          },
        },
        fourth,
      ],
    };
    render(
      <ProgressSection
        comparison={comparison}
        frontier={canceled}
        names={names}
        scheduleSentence="Schedule active."
      />,
    );
    const row = within(screen.getByRole("table", { name: "Progress by configuration" }))
      .getAllByRole("row")
      .slice(1)[2];
    expect(within(row).getByText("Running")).toBeVisible();
    expect(within(row).getByRole("img", { name: /running or scoring 4/ })).toBeVisible();
  });

  it("offers a refresh while only scoring is left", () => {
    const done = {
      ...comparison,
      counts: { ...comparison.counts, pending: 0, running: 0 },
    };
    const waiting = {
      ...frontier,
      recommendation: { ...frontier.recommendation, reason: "comparison_in_progress" as const },
    };
    expect(scoringPending(waiting, done.counts)).toBe(true);
    render(
      <ProgressNextSteps
        comparison={done}
        frontier={waiting}
        names={names}
        refresh={<button type="button">Refresh</button>}
      />,
    );
    expect(screen.getByText("Wait for scoring to finish")).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();

    render(
      <ComparisonVerdict
        comparison={{ ...done, scheduleState: "paused" }}
        frontier={waiting}
        mode="progress"
        names={names}
        routingAvailable={false}
        suiteHref="/suite"
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Paused with scores still to come." }),
    ).toBeVisible();
  });
});

it("asks for a scorer before anything is ranked", () => {
  const { comparison, frontier, names } = setup();
  expect(comparisonMode(frontier, comparison, true)).toBe("choose");
  render(
    <ComparisonVerdict
      comparison={comparison}
      frontier={frontier}
      mode="choose"
      names={names}
      routingAvailable
      suiteHref="/suite"
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Choose the scorer for this decision" }),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Draft routing change" })).toBeNull();
});
