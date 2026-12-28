// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import type { WallieRun } from "@/features/wallie/types";
import { usePublishExecution } from "./execution-summary";
import { reviewDelivery } from "./review-delivery.fixtures";
import {
  minute,
  openPage,
  reviewableSession,
  settle,
  sessionId,
  sessionPage,
} from "./session-detail-page.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: () => () => undefined,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = { on: () => channel };
    return { channel: () => channel, removeChannel: () => undefined };
  },
}));

setUpOverlayDom();

const session = { ...reviewableSession, phaseStatus: "in_progress" as const };
const pr = {
  baseSha: null,
  draft: false,
  headSha: null,
  number: 592,
  observedAt: null,
  repositoryFullName: "acme/web",
  repositoryUrl: null,
  state: "open",
  url: "https://github.com/acme/web/pull/592",
};
const hold = {
  blockers: [{ class: "wait", code: "github_check_pending", resolved: false }],
  deadlineAt: minute(30),
  observedAt: minute(2),
  outcome: null as string | null,
  releasedAt: null as string | null,
  startedAt: minute(1),
  status: "held",
};

/** Stands in for the activity panel, which reports the stage's latest run. */
function Activity({ rerun }: { rerun?: "running" | "success" }) {
  const status: WallieRun["status"] = rerun ?? "success";
  const createdAt = minute(rerun ? 4 : 0);
  usePublishExecution({
    connection: "live",
    nowMs: Date.parse(createdAt),
    run: {
      attemptCount: 1,
      branchName: null,
      canCancel: false,
      canRetry: false,
      createdAt,
      finishedAt: null,
      id: rerun ? "rerun" : "run",
      isActive: status === "running",
      isTerminal: status === "success",
      lastActivityAt: createdAt,
      messages: [],
      modelName: "model",
      modelProvider: "provider",
      requestedByMember: null,
      requestedByMemberId: null,
      runType: "project",
      sandboxId: null,
      sandboxProvider: null,
      stageId: session.currentStageId,
      stageName: "Plan",
      stageSlug: session.currentStageSlug,
      startedAt: createdAt,
      status,
      updatedAt: createdAt,
      usage: {
        costProvenance: "unavailable",
        finalized: false,
        inputTokens: null,
        outputTokens: null,
        tokenProvenance: "unavailable",
        totalCostUsd: null,
      },
    },
    sessionId,
    stallTimeoutMs: 60_000,
  });
  return null;
}

const text = () => screen.getByRole("region", { name: "Stage status" }).textContent;

async function openWith(delivery: Record<string, unknown>) {
  await import("./session-stage-status");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    String(input).endsWith("/review-evidence")
      ? Response.json({ delivery: reviewDelivery({ pr, ...delivery }) })
      : Response.json({}, { status: 503 }),
  );
  const view = await openPage(session, { activity: <Activity /> });
  await settle(2);
  return view;
}

describe("stage status while review is held for checks", () => {
  it("says it is waiting on checks, not pushing the branch, when the pull request is already open", async () => {
    await openWith({ reviewHold: hold });

    expect(screen.getByRole("heading", { name: "Waiting on CI checks" })).toBeTruthy();
    expect(text()).toContain("Plan · Waiting on CI checks");
    expect(text()).not.toMatch(/publishing|pushing the branch|creating the pull request/i);
  });

  it.each([
    ["no hold has started", null],
    [
      "the hold has ended",
      { ...hold, outcome: "review_ready", releasedAt: minute(3), status: "released" },
    ],
  ])("still says the pull request is being published when %s", async (_, reviewHold) => {
    await openWith({ reviewHold });

    expect(text()).toContain("Plan · Publishing pull request…");
  });

  it("follows the run again as soon as a new one starts", async () => {
    const view = await openWith({ reviewHold: hold });
    view.rerender(sessionPage(session, { activity: <Activity rerun="running" /> }));
    await settle(2);

    expect(text()).toContain("Plan · Run in progress");
  });

  it.each([
    ["the evidence cannot be read again", () => Response.json({}, { status: 503 })],
    [
      "the evidence still names the earlier hold",
      () => Response.json({ delivery: reviewDelivery({ pr, reviewHold: hold }) }),
    ],
  ])("does not reuse an earlier run's hold for a repair when %s", async (_, answer) => {
    const view = await openWith({ reviewHold: hold });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input).endsWith("/review-evidence") ? answer() : Response.json({}, { status: 503 }),
    );
    view.rerender(sessionPage(session, { activity: <Activity rerun="running" /> }));
    await settle(2);
    view.rerender(sessionPage(session, { activity: <Activity rerun="success" /> }));
    await settle(2);

    expect(text()).toContain("Plan · Publishing pull request…");
  });
});
