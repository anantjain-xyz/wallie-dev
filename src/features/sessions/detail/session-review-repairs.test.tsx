// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReviewRepair } from "./review-repairs-contracts";
import { SessionReviewRepairs, repairDetail, repairHeading } from "./session-review-repairs";

const repair: ReviewRepair = {
  id: "88888888-8888-4888-8888-888888888888",
  reason: "ci_failure",
  outcome: "started",
  skipReason: null,
  headSha: "f".repeat(40),
  prNumber: 12,
  artifactVersion: 2,
  repairNumber: 1,
  repairLimit: 3,
  attemptsUsed: 1,
  attemptsLimit: 4,
  failedChecks: [
    { kind: "check_run", name: "<img src=x onerror=alert(1)>", conclusion: "failure" },
    ...Array.from({ length: 6 }, (_, index) => ({
      kind: "check_run" as const,
      name: `job ${index}`,
      conclusion: "failure",
    })),
  ],
  runId: null,
  createdAt: "2026-12-08T00:00:00Z",
  finishedAt: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SessionReviewRepairs", () => {
  it("shows a running repair with its commit, attempt, and budget, rendering check names as text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ repairs: [repair] })));
    const { container } = render(<SessionReviewRepairs refreshKey="a" sessionId="session-1" />);
    expect(await screen.findByText("Automatic repair 1 of 3: running")).toBeInTheDocument();
    expect(screen.getByText(/CI failed on commit fffffff of pull request #12/)).toBeInTheDocument();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>, job 0/)).toBeInTheDocument();
    expect(screen.getByText(/and 2 more/)).toBeInTheDocument();
    expect(screen.getByText("Session repair budget: 1 of 4 used.")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders nothing without repairs or on a malformed response", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ repairs: [{ id: "x" }] }));
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<SessionReviewRepairs refreshKey="a" sessionId="session-1" />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [{ outcome: "completed" }, "produced a new version", /published a new version/],
    [{ outcome: "run_failed" }, "the run failed", /Review opened on version 2/],
    [{ outcome: "run_canceled" }, "the run was canceled", /Review opened on version 2/],
    [{ outcome: "superseded" }, "replaced by other work", /took over/],
    [
      { outcome: "skipped", skipReason: "execution_budget_exhausted" },
      "Automatic repair skipped",
      /repair budget is used up/,
    ],
    [
      { outcome: "skipped", skipReason: "repair_limit_reached" },
      "Automatic repair skipped",
      /limit of automatic repairs/,
    ],
    [
      { outcome: "skipped", skipReason: "repair_unsupported" },
      "Automatic repair skipped",
      /specification stage/,
    ],
  ] as const)("describes %o", (overrides, heading, detail) => {
    const value = { ...repair, ...overrides } as ReviewRepair;
    expect(repairHeading(value)).toContain(heading);
    expect(repairDetail(value)).toMatch(detail);
  });
});
