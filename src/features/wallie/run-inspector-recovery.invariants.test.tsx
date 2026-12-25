// @vitest-environment jsdom

import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import { RunInspector } from "@/features/wallie/run-inspector";
import { runCatalogRecoveryLabel } from "@/features/wallie/runs-list-state";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

type Run = WorkspaceRunCatalogItem;
type Recovery = NonNullable<Run["recovery"]>;

const id = "9633f4f3-0000-4000-8000-000000000001";
const now = "2026-11-14T21:00:00.000Z";
const earlier = "2026-11-14T20:00:00.000Z";

/** Mostly the ordinary value, so that one unusual field at a time is common. */
const mostly = <T,>(usual: T, ...others: T[]) =>
  fc.oneof({ weight: 4, arbitrary: fc.constant(usual) }, fc.constantFrom(...others));

type State = {
  metadataAvailable: boolean;
  source: boolean;
  publication: "none" | NonNullable<Recovery["publication"]>["status"];
  deadlineExpired: boolean;
  queue: Recovery["queue"]["state"];
  worker: Recovery["worker"]["state"];
  activity: Recovery["activity"]["state"];
};

const state: fc.Arbitrary<State> = fc.record({
  metadataAvailable: mostly(true, false),
  source: mostly(false, true),
  publication: mostly<"none" | NonNullable<Recovery["publication"]>["status"]>(
    "none",
    "pending",
    "claimed",
    "adopted",
    "stale",
  ),
  deadlineExpired: fc.boolean(),
  queue: mostly<Recovery["queue"]["state"]>(
    "current",
    "unclaimed",
    "retry_scheduled",
    "superseded",
    "unknown",
  ),
  worker: fc.constantFrom<Recovery["worker"]["state"][]>(
    "deadline_expired",
    "deadline_expired",
    "unobserved",
    "dispatch_pending",
    "dispatched",
    "execution_started",
    "unknown",
  ),
  activity: fc.constantFrom<Recovery["activity"]["state"][]>("stale", "recent", "unknown"),
});

const settled = {
  metadataAvailable: true,
  source: false,
  publication: "none",
  queue: "current",
} as const;
/** States that need several fields to line up; each is drawn often, on top of the free mix. */
const FOCUS: { status?: Run["status"]; state: Partial<State> }[] = [
  { state: { source: true } },
  { state: { ...settled, publication: "pending", deadlineExpired: true } },
  { state: { ...settled, metadataAvailable: false } },
  { status: "running", state: { ...settled, worker: "deadline_expired" } },
  { status: "started", state: { ...settled, worker: "unobserved", activity: "stale" } },
  { status: "error", state: settled },
];

const recoveryOf = (state: State): Recovery => ({
  metadataAvailable: state.metadataAvailable,
  sourceRecoveryRequired: state.source,
  retryCheckpointAvailable: null,
  queue: {
    state: state.queue,
    status: null,
    attemptCount: 1,
    scheduledAt: state.queue === "retry_scheduled" ? now : null,
  },
  publication:
    state.publication === "none"
      ? null
      : {
          status: state.publication,
          deadlineAt: now,
          deadlineExpired: state.deadlineExpired,
          nextAttemptAt: now,
          attemptCount: 1,
          leaseExpiresAt: null,
        },
  worker: {
    state: state.worker,
    deadlineAt: earlier,
    dispatchedAt: earlier,
    executionStartedAt: null,
  },
  activity: { state: state.activity, observedAt: earlier, thresholdMs: 300_000 },
});

const run: fc.Arbitrary<Run> = fc
  .record({
    focus: fc.oneof(
      { weight: 1, arbitrary: fc.constant(null) },
      { weight: 2, arbitrary: fc.constantFrom(...FOCUS) },
    ),
    status: fc.constantFrom<Run["status"][]>(
      "running",
      "started",
      "running",
      "queued",
      "success",
      "error",
      "canceled",
    ),
    state: fc.option(state, { freq: 12 }),
    newer: mostly(false, true),
    failure: fc.constantFrom(null, "timeout", "credentials"),
  })
  .map(({ focus, state, ...rest }) => ({
    ...rest,
    status: focus?.status ?? rest.status,
    newer: rest.newer && !focus,
    recovery: state && recoveryOf({ ...state, ...focus?.state }),
  }))
  .map(({ status, recovery, newer, failure }) => ({
    id,
    factoryId: id,
    sessionId: id,
    sessionNumber: 42,
    sessionTitle: "Harden the endpoint",
    sessionRunHref: "/w/acme/sessions/42",
    attemptCount: 1,
    stageOrdinal: 1,
    newerRunId: newer ? id : null,
    stageId: id,
    stageName: "Build",
    modelProvider: "codex",
    modelName: "gpt-5.5",
    status,
    interrupted: status === "error" && failure === "timeout",
    failure:
      status === "error" && failure
        ? parseRunFailure(
            JSON.stringify({
              version: 1,
              category: failure === "timeout" ? "timeout" : "configuration",
              code: failure,
            }),
          )
        : null,
    createdAt: earlier,
    startedAt: earlier,
    finishedAt: ["success", "error", "canceled"].includes(status) ? now : null,
    lastActivityAt: earlier,
    usage: {
      inputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
      tokenProvenance: "unavailable",
      costProvenance: "unavailable",
      finalized: false,
    },
    transcript: { expiredAt: null, hasEvents: true, captureEnded: true, captureInterrupted: false },
    recovery,
  }));

function runPage(run: Run, archivedFactory: boolean) {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(
    <RunInspector
      archivedFactory={archivedFactory}
      artifact={{ kind: "none" }}
      initialNow={now}
      newerRunHref={run.newerRunId ? "/w/acme/runs/newer" : undefined}
      run={run}
      skills={{ kind: "unrecorded" }}
      transcript={null}
      workspaceId={id}
      workspaceSlug="acme"
    />,
  );
  return page;
}

/** The recovery notice on the run page: its own heading and the sentence under it. */
function recoveryNotice(run: Run, archivedFactory: boolean) {
  const page = runPage(run, archivedFactory);
  const heading = [...page.querySelectorAll("#next-steps h3")].find(
    (node) => !["Why it stopped", "What to do next"].includes(node.textContent ?? ""),
  );
  return heading
    ? { title: heading.textContent ?? "", text: heading.nextElementSibling?.textContent ?? "" }
    : null;
}

describe("run page recovery notice", () => {
  // Fix: 9633f4f3 (#879)
  it("appears whenever the runs list shows a recovery label, and names the same state once recovery details are loaded", () => {
    fc.assert(
      fc.property(run, (item) => {
        const label = runCatalogRecoveryLabel(item);
        if (!label) return;
        const notice = recoveryNotice(item, false);
        expect(notice?.title ?? null).not.toBeNull();
        if (item.recovery?.metadataAvailable)
          expect(notice?.title).toBe(
            label === "Newer attempt exists" ? "A newer attempt exists" : label,
          );
      }),
      { numRuns: 120 },
    );
  });

  // Fix: 1c52a740 (#928)
  it("never tells the reader to act or retry when the factory is archived", () => {
    fc.assert(
      fc.property(run, (item) => {
        // The verdict at the top of the page, and the recovery notice when there is one.
        const verdict = runPage(item, true).querySelector("[data-tone] p")?.textContent ?? "";
        const notice = recoveryNotice(item, true);
        const sentences = `${verdict} ${notice?.title ?? ""}. ${notice?.text ?? ""}`.split(
          /(?<=\.)\s+/,
        );
        expect(
          sentences.filter((sentence) =>
            /^(Check|Review|Open|Use|Retry(?! scheduled)|Inspect|Reconnect)\b|recovery options/.test(
              sentence,
            ),
          ),
        ).toEqual([]);
      }),
      { numRuns: 120 },
    );
  });
});
