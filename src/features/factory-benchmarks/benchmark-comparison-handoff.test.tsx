// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";

import {
  BenchmarkScheduleHandoffNote,
  comparisonScheduleHandoff,
} from "./benchmark-comparison-schedule";
import { BenchmarkComparisonResume, BenchmarkComparisonStart } from "./benchmark-comparison-start";
import { BenchmarkComparisonTrialFocus } from "./benchmark-comparison-trial-focus";

const trialId = "61900000-0000-4000-8000-000000000032";
const otherTrialId = "61900000-0000-4000-8000-000000000033";
const endpoint = "/api/example/schedule";
const pin = {
  qualification_id: "receipt",
  canonical_model_key: "openai/gpt-4.1-2025-04-14",
  live_inference_connection_revision: "connection-at-freeze",
  sandbox_connection_revision: "sandbox-at-freeze",
  worker_runtime: "workerd",
};
const comparison = {
  scheduleState: "unconfigured" as const,
  counts: { eligible: 2 },
  candidateCount: 2,
};

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockReset();
  window.history.replaceState(null, "", "/");
});

it("hands off only the exact authorized schedule pins", () => {
  const input = { comparison, endpoint, policyProfile: "blocked", pins: [pin, pin] };
  expect(comparisonScheduleHandoff({ ...input, canConfigure: true })).toEqual({
    kind: "live",
    endpoint,
    connectionRevision: pin.live_inference_connection_revision,
    runnerRevision: "openai-responses-v1",
  });
  const denied = comparisonScheduleHandoff({ ...input, canConfigure: false });
  expect(denied).toEqual({ kind: "blocked", reason: "This comparison is read-only." });
  const { rerender } = render(<BenchmarkScheduleHandoffNote handoff={denied} />);
  expect(screen.getByText("This comparison is read-only.")).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();

  const fixture = comparisonScheduleHandoff({
    ...input,
    policyProfile: "recorded_fixtures",
    pins: [
      { ...pin, qualification_id: null },
      { ...pin, qualification_id: null },
    ],
    canConfigure: true,
  });
  expect(fixture).toEqual({ kind: "fixture", endpoint });
  rerender(<BenchmarkScheduleHandoffNote handoff={fixture} />);
  expect(screen.getByRole("link", { name: "Scheduling instructions (API)" })).toBeVisible();
  expect(screen.getByText(/not a hard cap on/)).toBeVisible();
  expect(
    comparisonScheduleHandoff({
      ...input,
      comparison: { ...comparison, scheduleState: "paused" },
      canConfigure: true,
    }),
  ).toEqual({ kind: "resume", endpoint });
});

function mockFetch(ok = true, state = "active") {
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(ok ? { state } : { error: "nope" }), {
        status: ok ? 200 : 409,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("starts trials with the frozen runner, connection and the admin's limits", async () => {
  const fetchMock = mockFetch();
  render(
    <PortalRootProvider>
      <BenchmarkComparisonStart
        connectionRevision="connection-at-freeze"
        endpoint={endpoint}
        eligibleTrials={48}
        runnerRevision="runner-revision"
      />
    </PortalRootProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Start trials" }));
  const dialog = within(screen.getByRole("dialog", { name: "Start trials" }));
  expect(dialog.getByText(/not a hard cap on provider charges/)).toBeVisible();
  expect(dialog.getByRole("spinbutton", { name: "Trial limit" })).toHaveValue(48);
  const fill = (name: string, value: string) =>
    fireEvent.change(dialog.getByRole("spinbutton", { name }), { target: { value } });
  fill("Trials at a time", "4");
  fill("Budget (USD)", "10");
  fill("Reserve per run (USD)", "12");
  fill("Reserve per scoring (USD)", "0.5");
  fireEvent.click(dialog.getByRole("button", { name: "Start trials" }));
  expect(dialog.getByText("The run reserve can’t be more than the budget.")).toBeVisible();
  expect(fetchMock).not.toHaveBeenCalled();

  fill("Reserve per run (USD)", "2");
  fireEvent.click(dialog.getByRole("button", { name: "Start trials" }));
  expect(
    await dialog.findByText("Trials started. The worker admits them as capacity and budget allow."),
  ).toBeVisible();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(endpoint);
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({
    action: "configure",
    runnerRevision: "runner-revision",
    inferenceConnectionRevision: "connection-at-freeze",
    maxAdmittedTrials: 48,
    factoryConcurrencyLimit: 4,
    budgetLimitUsd: 10,
    executionReserveUsd: 2,
    evaluationReserveUsd: 0.5,
  });
  // The page refreshes once the member closes the confirmation.
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});

it("resumes a paused comparison and offers to show progress", async () => {
  const fetchMock = mockFetch();
  render(<BenchmarkComparisonResume endpoint={endpoint} />);
  fireEvent.click(screen.getByRole("button", { name: "Resume trials" }));
  const showProgress = await screen.findByRole("button", { name: "Show progress" });
  // Focus moves in a passive effect, which can run after the button is found.
  await waitFor(() => expect(showProgress).toHaveFocus());
  expect(
    screen.getByText("Schedule resumed. Waiting trials start as capacity and budget allow."),
  ).toBeVisible();
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "resume" });
  fireEvent.click(showProgress);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("reports a refused resume and keeps the control", async () => {
  const fetchMock = mockFetch(false);
  render(<BenchmarkComparisonResume endpoint={endpoint} />);
  fireEvent.click(screen.getByRole("button", { name: "Resume trials" }));
  expect(await screen.findByText(/Could not change the comparison’s schedule|nope/)).toBeVisible();
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ action: "resume" });
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Resume trials" })).toBeEnabled();
});

it("does not offer a setup handoff for mixed, missing, or ineligible pins", () => {
  for (const pins of [
    [pin],
    [pin, { ...pin, live_inference_connection_revision: "another-revision" }],
    [pin, { ...pin, worker_runtime: "node" }],
    // Each candidate runs on its own provider's runner; no runner serves two.
    [pin, { ...pin, canonical_model_key: "fixture-provider/fixture-1" }],
    [
      { ...pin, canonical_model_key: "unregistered/model-1" },
      { ...pin, canonical_model_key: "unregistered/model-1" },
    ],
  ]) {
    expect(
      comparisonScheduleHandoff({
        comparison,
        endpoint,
        policyProfile: "blocked",
        pins,
        canConfigure: true,
      }),
    ).toMatchObject({ kind: "blocked" });
  }
  expect(
    comparisonScheduleHandoff({
      comparison: { ...comparison, counts: { eligible: 0 } },
      endpoint,
      policyProfile: "blocked",
      pins: [pin, pin],
      canConfigure: true,
    }),
  ).toMatchObject({ kind: "blocked" });
});

it.each([true, false])(
  "focuses only a visible trial on the authorized cursor page (visible: %s)",
  (visible) => {
    const hash = `#trial-${visible ? trialId : otherTrialId}`;
    window.history.replaceState(null, "", `/comparison?afterTrialId=${trialId}${hash}`);
    render(
      <>
        <a id={`trial-${otherTrialId}`} href="/outside">
          Unrelated link
        </a>
        <section id="comparison-trials" aria-label="Trials">
          <BenchmarkComparisonTrialFocus pageKey={trialId} />
          <a id={`trial-${trialId}`} href="/evidence">
            Invoice task · Baseline
          </a>
        </section>
      </>,
    );
    expect(
      visible
        ? screen.getByRole("link", { name: /Invoice task/ })
        : screen.getByRole("region", { name: "Trials" }),
    ).toHaveFocus();
    expect(window.location.search).toBe(`?afterTrialId=${trialId}`);
  },
);

it("reports the returned schedule state instead of assuming the command took effect", async () => {
  mockFetch(true, "paused");
  render(<BenchmarkComparisonResume endpoint={endpoint} />);
  fireEvent.click(screen.getByRole("button", { name: "Resume trials" }));
  expect(
    await screen.findByText("The schedule is paused, so no trials were started."),
  ).toBeVisible();
});
