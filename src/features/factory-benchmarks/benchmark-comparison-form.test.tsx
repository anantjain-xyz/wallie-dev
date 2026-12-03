// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { BenchmarkAxisCatalog } from "@/lib/factory-benchmarks/experiment-axes-contracts";

import { BenchmarkComparisonForm } from "./benchmark-comparison-form";

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const id = (part: number) => `61900000-0000-4000-8000-${String(part).padStart(12, "0")}`;
const modelKey = "openai/gpt-4.1-2025-04-14";
const profile: BenchmarkAxisCatalog["profiles"][number] = {
  id: id(10),
  modelKey,
  harness: "codex",
  harnessModel: "gpt-4.1-2025-04-14",
  workerRuntime: "workerd",
  sandboxProvider: "vercel",
  sandboxConnectionRevision: id(11),
  toolchain: "Codex 0.88.0",
  toolchainDigest: "a".repeat(64),
  connectionName: "Benchmark project",
  checkedAt: "2026-11-24T08:00:00Z",
  definitionIds: [id(7), id(8)],
  unavailableReason: null,
};
const options: BenchmarkAxisCatalog = {
  definitions: [
    {
      id: id(7),
      digest: "b".repeat(64),
      label: "First activated as 7 · Plan → Review",
      isCurrent: true,
    },
    {
      id: id(8),
      digest: "c".repeat(64),
      label: "First activated as 2 · Plan → Validate",
      isCurrent: false,
    },
  ],
  policies: [{ id: id(9), profile: "blocked", revisionNumber: 2 }],
  profiles: [profile],
  scorerRevisions: [],
};
const scope = {
  workspaceId: id(1),
  workspaceSlug: "acme",
  factoryId: id(2),
  suiteId: id(3),
  suiteRevisionId: id(4),
  suiteRevisionNumber: 5,
  taskCount: 2,
  replayableTaskCount: 1,
};

afterEach(() => {
  cleanup();
  push.mockClear();
  refresh.mockClear();
  vi.unstubAllGlobals();
});

function choose(picker: HTMLElement, label: string | RegExp) {
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: label }));
}

function chooseCandidateRevision() {
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  choose(candidate.getByRole("combobox", { name: "Factory revision" }), /Plan → Validate/);
}

it("retains the reviewable suite revision and blocks a changed digest until intentionally reselected", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    const command = JSON.parse(String(init?.body));
    return Response.json({
      experimentId: command.experimentId,
      suiteRevisionId: scope.suiteRevisionId,
      policyRevisionId: options.policies[0].id,
      repetitions: 3,
      taskCount: scope.taskCount,
      candidateCount: 2,
      expectedTrialCount: 12,
      materializedTrialCount: 12,
      eligibleTrialCount: 6,
      ineligibleTrialCount: 6,
    });
  });
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<BenchmarkComparisonForm {...scope} options={options} />);
  const baseline = within(screen.getByRole("group", { name: "Baseline" }));
  expect(baseline.getByText(/^Capability check passed · Codex 0.88.0/)).toBeVisible();
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  expect(candidate.queryByRole("combobox", { name: "Model" })).toBeNull();
  chooseCandidateRevision();
  expect(screen.getByText("Suite revision 5 · 2 tasks, 1 replayable")).toBeVisible();
  expect(screen.getByRole("img", { name: "Planned trials: eligible 6, left out 6" })).toBeVisible();
  const freeze = screen.getByRole("button", { name: "Save plan" });
  expect(freeze).toBeEnabled();

  const changed = { ...profile, toolchainDigest: "d".repeat(64) };
  rerender(<BenchmarkComparisonForm {...scope} options={{ ...options, profiles: [changed] }} />);
  expect(freeze).toBeDisabled();
  expect(screen.getAllByText(/The selected toolchain changed or is unavailable/)).toHaveLength(2);
  fireEvent.submit(screen.getByRole("form", { name: "Benchmark comparison" }));
  expect(fetch).not.toHaveBeenCalled();

  // Reselecting the baseline's toolchain carries the unchanged axes over to the candidate.
  choose(
    within(screen.getByRole("group", { name: "Baseline" })).getByRole("combobox", {
      name: "Toolchain",
    }),
    /Codex 0.88.0 · Vercel · Benchmark project · Checked/,
  );
  expect(
    within(screen.getByRole("group", { name: "Candidate" })).getByText(/^Capability check passed/),
  ).toBeVisible();
  fireEvent.click(freeze);
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const command = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  expect(command).toMatchObject({
    suiteRevisionId: scope.suiteRevisionId,
    candidates: [id(7), id(8)].map((definitionRevisionId) => ({
      definitionRevisionId,
      qualificationId: profile.id,
      workerRuntime: "workerd",
      expectedToolchainDigest: changed.toolchainDigest,
    })),
  });
  expect(await screen.findByText("Plan saved. Nothing is running yet.")).toBeVisible();
  expect(screen.getByText("6 trials will run · 6 left out")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start trials" })).toHaveAttribute(
    "href",
    `/w/acme/benchmarks/${scope.suiteId}/comparisons/${command.experimentId}?factory=${scope.factoryId}`,
  );
  expect(push).not.toHaveBeenCalled();
  // The suite's Results re-read the history so they include the saved plan.
  expect(refresh).toHaveBeenCalledOnce();
});

it("does not submit an intentionally saved empty revision", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <BenchmarkComparisonForm {...scope} options={options} replayableTaskCount={0} taskCount={0} />,
  );
  chooseCandidateRevision();
  expect(screen.getByText(/An empty suite can be saved/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  fireEvent.submit(screen.getByRole("form", { name: "Benchmark comparison" }));
  expect(fetch).not.toHaveBeenCalled();
});

it("changes one axis by default and shows every axis when several change", () => {
  render(<BenchmarkComparisonForm {...scope} options={options} />);
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  const changes = within(candidate.getByRole("group", { name: "What changes" }));
  expect(changes.getByRole("button", { name: "Factory revision" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(candidate.getAllByRole("combobox")).toHaveLength(1);
  fireEvent.click(changes.getByRole("button", { name: "Several" }));
  for (const name of ["Model", "Harness", "Worker runtime", "Factory revision"]) {
    expect(candidate.getByRole("combobox", { name })).toBeVisible();
  }
  expect(candidate.getByRole("combobox", { name: "Model" })).toHaveTextContent(modelKey);
  expect(candidate.getByRole("combobox", { name: "Harness" })).toHaveTextContent("Codex");
});

it("warns that a comparison without scorers has no pass rate", () => {
  render(<BenchmarkComparisonForm {...scope} options={options} />);
  expect(screen.getByText(/Without a scorer there is no pass rate/)).toBeVisible();
});

it("keeps the baseline toolchain when only the factory revision changes", () => {
  const shared = { ...profile, definitionIds: [id(7), id(8)] };
  const other = {
    ...profile,
    id: id(12),
    toolchain: "Codex 0.90.0",
    toolchainDigest: "e".repeat(64),
    definitionIds: [id(8)],
  };
  render(
    <BenchmarkComparisonForm {...scope} options={{ ...options, profiles: [shared, other] }} />,
  );
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  chooseCandidateRevision();
  // Two toolchains qualify for the new revision; the baseline's stays selected.
  expect(candidate.getByRole("combobox", { name: "Toolchain" })).toHaveAttribute(
    "aria-required",
    "true",
  );
  expect(candidate.getByText(/^Capability check passed · Codex 0\.88\.0/)).toBeVisible();
  expect(screen.queryByText(/also runs a different toolchain/)).toBeNull();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
});

it("requires Several when the new revision only runs on another toolchain", () => {
  const other = {
    ...profile,
    id: id(12),
    toolchain: "Codex 0.90.0",
    toolchainDigest: "e".repeat(64),
    definitionIds: [id(8)],
  };
  render(
    <BenchmarkComparisonForm
      {...scope}
      options={{ ...options, profiles: [{ ...profile, definitionIds: [id(7)] }, other] }}
    />,
  );
  chooseCandidateRevision();
  expect(
    screen.getByText(
      "This candidate also runs a different toolchain (Codex 0.90.0). Choose Several to compare both changes.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  fireEvent.click(
    within(candidate.getByRole("group", { name: "What changes" })).getByRole("button", {
      name: "Several",
    }),
  );
  expect(screen.getByText(/Results describe the combined configuration change/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeEnabled();
});

it("opens Advanced settings when one of its fields is invalid", () => {
  render(<BenchmarkComparisonForm {...scope} options={options} />);
  const seed = screen.getByRole("spinbutton", { name: "Seed" });
  const details = seed.closest("details");
  expect(details).not.toHaveAttribute("open");
  fireEvent.change(seed, { target: { value: "" } });
  fireEvent.invalid(seed);
  expect(details).toHaveAttribute("open");
});

it("blocks a single-axis candidate whose chosen axis did not change", () => {
  const other = {
    ...profile,
    id: id(12),
    toolchain: "Codex 0.90.0",
    toolchainDigest: "e".repeat(64),
  };
  render(
    <BenchmarkComparisonForm {...scope} options={{ ...options, profiles: [profile, other] }} />,
  );
  const baseline = within(screen.getByRole("group", { name: "Baseline" }));
  choose(baseline.getByRole("combobox", { name: "Toolchain" }), /^Codex 0\.88\.0/);
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  choose(candidate.getByRole("combobox", { name: "Factory revision" }), /Plan → Review/);
  choose(candidate.getByRole("combobox", { name: "Toolchain" }), /^Codex 0\.90\.0/);
  expect(
    screen.getByText(
      "The candidate uses the baseline’s factory revision. Choose a different one, or choose Several to compare another change.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
});

it("offers the comparison, not Start trials, when every trial was left out", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const command = JSON.parse(String(init?.body));
      return Response.json({
        experimentId: command.experimentId,
        suiteRevisionId: scope.suiteRevisionId,
        policyRevisionId: options.policies[0].id,
        repetitions: 3,
        taskCount: scope.taskCount,
        candidateCount: 2,
        expectedTrialCount: 12,
        materializedTrialCount: 12,
        eligibleTrialCount: 0,
        ineligibleTrialCount: 12,
      });
    }),
  );
  render(<BenchmarkComparisonForm {...scope} options={options} />);
  chooseCandidateRevision();
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(await screen.findByText(/this plan has nothing to run/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Start trials" })).toBeNull();
  expect(screen.getByRole("link", { name: "Open the comparison" })).toBeVisible();
});

it("marks a replay policy that is no longer offered as invalid", () => {
  const { rerender } = render(<BenchmarkComparisonForm {...scope} options={options} />);
  const policy = screen.getByRole("combobox", { name: "Replay policy revision" });
  expect(policy).not.toHaveAttribute("aria-invalid");
  rerender(<BenchmarkComparisonForm {...scope} options={{ ...options, policies: [] }} />);
  expect(screen.getByRole("combobox", { name: "Replay policy revision" })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
});

it("blocks a pair split across sandbox connections, which could never start", () => {
  const other = {
    ...profile,
    id: id(12),
    sandboxConnectionRevision: id(13),
    definitionIds: [id(8)],
  };
  render(
    <BenchmarkComparisonForm
      {...scope}
      options={{ ...options, profiles: [{ ...profile, definitionIds: [id(7)] }, other] }}
    />,
  );
  chooseCandidateRevision();
  expect(screen.getByText(/use different sandbox connections/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
});

it("keeps Cancel from leaving while a plan is being saved", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  render(<BenchmarkComparisonForm {...scope} cancelHref="/suite" options={options} />);
  expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/suite");
  chooseCandidateRevision();
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(await screen.findByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(screen.queryByRole("link", { name: "Cancel" })).toBeNull();
});

it("keeps the candidate's toolchain when the baseline revision changes", () => {
  const opencode = (part: number, digest: string) => ({
    ...profile,
    id: id(part),
    harness: "opencode" as const,
    harnessModel: modelKey,
    toolchain: `OpenCode ${part}`,
    toolchainDigest: digest.repeat(64),
  });
  const first = opencode(20, "f");
  const second = opencode(21, "9");
  render(
    <BenchmarkComparisonForm
      {...scope}
      options={{ ...options, profiles: [profile, first, second] }}
    />,
  );
  const baseline = within(screen.getByRole("group", { name: "Baseline" }));
  choose(baseline.getByRole("combobox", { name: "Model" }), modelKey);
  choose(baseline.getByRole("combobox", { name: "Harness" }), "Codex");
  choose(baseline.getByRole("combobox", { name: "Worker runtime" }), "Cloudflare Workers");
  const candidate = within(screen.getByRole("group", { name: "Candidate" }));
  fireEvent.click(
    within(candidate.getByRole("group", { name: "What changes" })).getByRole("button", {
      name: "Harness",
    }),
  );
  choose(candidate.getByRole("combobox", { name: "Harness" }), "OpenCode");
  choose(candidate.getByRole("combobox", { name: "Toolchain" }), /^OpenCode 21/);
  choose(baseline.getByRole("combobox", { name: "Factory revision" }), /Plan → Validate/);
  expect(candidate.getByText(/^Capability check passed · OpenCode 21/)).toBeVisible();
});

it("calls trials eligible and links to the comparison when the page cannot start them", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const command = JSON.parse(String(init?.body));
      return Response.json({
        experimentId: command.experimentId,
        suiteRevisionId: scope.suiteRevisionId,
        policyRevisionId: options.policies[0].id,
        repetitions: 3,
        taskCount: scope.taskCount,
        candidateCount: 2,
        expectedTrialCount: 12,
        materializedTrialCount: 12,
        eligibleTrialCount: 6,
        ineligibleTrialCount: 6,
      });
    }),
  );
  const node = { ...profile, workerRuntime: "node" as const };
  render(<BenchmarkComparisonForm {...scope} options={{ ...options, profiles: [node] }} />);
  chooseCandidateRevision();
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(await screen.findByText("6 trials eligible · 6 left out")).toBeVisible();
  expect(screen.getByText(/every configuration runs on Cloudflare Workers/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Start trials" })).toBeNull();
  expect(screen.getByRole("link", { name: "Open the comparison" })).toBeVisible();
});

it("sends the admin to the baseline when the candidate inherits blank axes", () => {
  const opencode = { ...profile, id: id(20), harness: "opencode" as const };
  render(
    <BenchmarkComparisonForm {...scope} options={{ ...options, profiles: [profile, opencode] }} />,
  );
  chooseCandidateRevision();
  expect(
    within(screen.getByRole("group", { name: "Candidate" })).getByText(
      "Complete the baseline first: choose its model, harness, worker runtime.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Replay policy revision" })).toHaveAttribute(
    "aria-required",
    "true",
  );
});
