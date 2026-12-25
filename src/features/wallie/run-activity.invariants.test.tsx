// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";
import { executionStateLabel } from "@/features/sessions/detail/execution-summary";
import {
  buildWallieSessionData,
  upsertWallieRunMessages,
  WALLIE_RUN_MESSAGE_LIMIT,
} from "@/features/wallie/data";
import { WallieRunCard } from "@/features/wallie/run-activity";
import type { RunTranscriptPage } from "@/features/wallie/run-transcript-contracts";
import { runStatusLabel } from "@/features/wallie/runs-list-state";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type { WallieRun, WallieRunMessage } from "@/features/wallie/types";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

const STATUSES = ["queued", "started", "running", "success", "error", "canceled"] as const;
const ACTIVE = ["queued", "started", "running"];
const STALL_MS = 900_000;
const now = "2026-09-06T12:00:00.000Z";
const ago = (ms: number) => new Date(Date.parse(now) - ms).toISOString();

function text(id: string, sequence?: number): WallieRunMessage {
  return { id, kind: "text", createdAt: now, messageMd: `Message ${id}`, sequence };
}

function runWith(overrides: Partial<WallieRun> = {}): WallieRun {
  const status = overrides.status ?? "running";
  return {
    attemptCount: 1,
    branchName: null,
    canCancel: false,
    canRetry: false,
    createdAt: ago(60_000),
    finishedAt: null,
    id: "run",
    isActive: ACTIVE.includes(status),
    isTerminal: !ACTIVE.includes(status),
    lastActivityAt: null,
    messages: [],
    modelName: "gpt-5.5",
    modelProvider: "codex",
    requestedByMember: null,
    requestedByMemberId: null,
    runType: "code",
    sandboxId: null,
    sandboxProvider: null,
    stageId: "build",
    stageName: "Build",
    stageSlug: "build",
    startedAt: null,
    status,
    updatedAt: ago(60_000),
    usage: {
      inputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
      tokenProvenance: "unavailable",
      costProvenance: "unavailable",
      finalized: false,
    },
    ...overrides,
  };
}

/** Renders one card, reads it, and unmounts it. */
function withCard<T>(
  run: WallieRun,
  read: (card: HTMLElement) => T,
  props: { isPrimary?: boolean; isExpanded?: boolean; retryStageName?: string } = {},
): T {
  const noop = async () => {};
  const view = render(
    <WallieRunCard
      actionPending={false}
      branchName={null}
      cancelLocked={false}
      connectionState="live"
      isExpanded={props.isExpanded ?? false}
      isPrimary={props.isPrimary ?? true}
      messagesLoaded
      messagesLoadFailed={false}
      nowMs={Date.parse(now)}
      onCancel={noop}
      onRetry={noop}
      onToggle={() => {}}
      renderNow={now}
      retryLocked={false}
      retryStageName={props.retryStageName}
      run={run}
      stallTimeoutMs={STALL_MS}
    />,
  );
  try {
    return read(view.container);
  } finally {
    view.unmount();
  }
}

describe("wallie run card invariants", () => {
  it("wraps the retry button of an earlier run below its summary on a phone, never past the card's edge, whatever the stage is called", async () => {
    const styleOf = await createClassStyler();
    fc.assert(
      fc.property(
        fc.integer({ max: 39, min: 18 }),
        fc.constantFrom("error" as const, "canceled" as const),
        fc.stringMatching(/^[A-Z][a-z]{1,12}( [a-z]{1,12}){0,8}$/),
        (widthRem, status, retryStageName) => {
          const style = (element: Element) =>
            styleOf(element.className, { coarsePointer: true, widthRem });
          withCard(
            runWith({ canRetry: true, status }),
            (card) => {
              const retry = within(card).getByRole("button", { name: `Retry ${retryStageName}` });
              const controls = retry.parentElement!;
              const row = controls.parentElement!;
              const summary = within(row).getByRole("button", { expanded: true });
              expect(style(controls)["max-width"]).toBe("100%");
              expect(style(row)["flex-wrap"]).toBe("wrap");
              // A row wraps by its items' bases: a summary with none is squeezed to nothing first.
              expect(lengthInRem(style(summary)["flex-basis"])).toBeGreaterThanOrEqual(8);
            },
            { isExpanded: true, isPrimary: false, retryStageName },
          );
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: 047cf51d (#973)
  it("names every active run status the way the stage rail and the Runs list do", () => {
    const railLabel: Record<string, string> = {
      Queued: "Queued",
      Starting: "Starting the run",
      Working: "Run in progress",
      "No recent activity": "No recent activity",
    };
    for (const status of ["queued", "started", "running"] as const) {
      for (const stalled of [false, true]) {
        for (const isPrimary of [false, true]) {
          const lastActivityAt = ago(stalled ? STALL_MS + 1 : 1_000);
          const run = runWith({ status, lastActivityAt });
          const label = withCard(
            run,
            (card) => card.querySelector("[data-status]")?.textContent ?? "",
            { isPrimary },
          );
          const rail = executionStateLabel(
            "in_progress",
            { sessionId: "s", run, connection: "live", stalled: stalled && status !== "queued" },
            "build",
          );
          expect(`${status}: ${railLabel[label]}`).toBe(`${status}: ${rail}`);
          const listed = runStatusLabel({ status, interrupted: false } as WorkspaceRunCatalogItem);
          if (!stalled) expect(label === "Starting").toBe(listed === "Starting");
        }
      }
    }
  });

  // Fix: 047cf51d (#973)
  it("says nothing about usage exactly while a run is active, not finalized and without counts", () => {
    // Every combination of recorded and missing counts; a recorded zero is still a count.
    const counts = [null, 0, 1_200].flatMap((inputTokens) =>
      [null, 30].flatMap((outputTokens) =>
        [null, 0.25].map((totalCostUsd) => ({ inputTokens, outputTokens, totalCostUsd })),
      ),
    );
    for (const status of STATUSES)
      for (const finalized of [false, true])
        for (const [index, recorded] of counts.entries())
          for (const isPrimary of [false, true]) {
            const run = runWith({ status });
            run.usage = {
              ...recorded,
              tokenProvenance: "measured",
              costProvenance: "measured",
              finalized,
            };
            const shown = withCard(run, (card) => /Usage/.test(card.textContent ?? ""), {
              isPrimary,
              isExpanded: !isPrimary,
            });
            const pending = ACTIVE.includes(status) && !finalized && index === 0;
            expect({ status, finalized, index, shown }).toEqual({
              status,
              finalized,
              index,
              shown: !pending,
            });
          }
  });

  // Fix: 047cf51d (#973)
  it("shows a last-activity time only for a working run that has messages or has stalled", () => {
    for (const status of STATUSES)
      for (const count of [0, 1, 3])
        for (const lastActivityMs of [null, 1_000, STALL_MS + 1]) {
          const run = runWith({
            status,
            createdAt: ago(5_000),
            lastActivityAt: lastActivityMs === null ? null : ago(lastActivityMs),
            messages: Array.from({ length: count }, (_, index) => text(`m${index}`, index + 1)),
          });
          const shown = withCard(run, (card) => /Last activity/.test(card.textContent ?? ""));
          const working = status === "started" || status === "running";
          const stalled = working && lastActivityMs === STALL_MS + 1;
          expect({ status, count, lastActivityMs, shown }).toEqual({
            status,
            count,
            lastActivityMs,
            shown: working && (count > 0 || stalled),
          });
        }
  });

  // Fix: 047cf51d (#973)
  it("gives a finished current run a duration only when it both started and finished, and exactly that long", () => {
    const seconds = fc.integer({ min: 0, max: 20_000 });
    fc.assert(
      fc.property(
        fc.constantFrom("success", "error", "canceled"),
        seconds,
        fc.option(seconds, { freq: 1 }),
        fc.option(seconds, { freq: 3 }),
        (status, queuedFor, ranFor, afterEnd) => {
          const end = Date.parse(now) - (afterEnd ?? 0) * 1_000;
          const start = end - (ranFor ?? 0) * 1_000;
          const run = runWith({
            status,
            createdAt: new Date(start - queuedFor * 1_000).toISOString(),
            startedAt: ranFor === null ? null : new Date(start).toISOString(),
            finishedAt: afterEnd === null ? null : new Date(end).toISOString(),
          });
          const durations = withCard(run, (card) =>
            [...card.querySelectorAll('[data-time-display="elapsed"]')].map(
              (node) => node.textContent ?? "",
            ),
          );
          if (ranFor === null || afterEnd === null) {
            expect(durations).toEqual([]);
            return;
          }
          expect(durations).toHaveLength(1);
          // Hours drop the seconds, so compare at the precision that is shown.
          const units = { h: 3_600, m: 60, s: 1 };
          const shown = [...durations[0]!.matchAll(/(\d+)([hms])/g)].reduce(
            (total, [, value, unit]) => total + Number(value) * units[unit as keyof typeof units],
            0,
          );
          expect(shown).toBe(ranFor >= 3_600 ? ranFor - (ranFor % 60) : ranFor);
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 42bfc8c2 (#617)
  it("names the recorded terminal failure as a failed run's cause, never anything the agent or worker wrote", () => {
    const codes = [
      ["configuration", "credentials"],
      ["agent_exit", "agent_exit"],
      ["timeout", "timeout"],
      ["budget", "budget"],
      ["unknown", "unknown"],
    ] as const;
    const noise = fc.record({
      kind: fc.constantFrom("worker_error", "worker_error", "worker_progress", "worker_completion"),
      message_md: fc
        .constantFrom(
          "tests failed: 2 of 9",
          "**Error:** exit 137",
          '{"version":1,"code":"budget"}',
        )
        .chain((words) => fc.nat(99).map((n) => `${words} #${n}`)),
    });
    fc.assert(
      fc.property(
        fc.array(noise, { minLength: 1, maxLength: 6 }),
        fc.option(fc.constantFrom(...codes), { freq: 2 }),
        fc.nat(6),
        fc.boolean(),
        (messages, recorded, position, arrivesLive) => {
          const rows: { kind: string; message_md: string }[] = [...messages];
          const receipt = recorded
            ? JSON.stringify({ version: 1, category: recorded[0], code: recorded[1] })
            : null;
          if (receipt) rows.splice(position, 0, { kind: "run_failure", message_md: receipt });
          const stored = rows.map((row, index) => ({
            ...row,
            agent_run_id: "run",
            created_at: ago(10_000 - index),
            id: `row-${index}`,
          }));
          const [run] = buildWallieSessionData({
            sessionGithubRepositoryId: null,
            memberIndex: new Map(),
            messages: arrivesLive ? stored.filter((row) => row.kind === "run_failure") : stored,
            repository: null,
            requiresVercelSandbox: false,
            runs: [
              {
                branch_name: null,
                created_at: ago(60_000),
                cost_provenance: "unavailable",
                finished_at: now,
                id: "run",
                input_tokens: null,
                output_tokens: null,
                total_cost_usd: null,
                token_provenance: "unavailable",
                usage_finalized_at: null,
                last_activity_at: now,
                model_name: "gpt-5.5",
                model_provider: "codex",
                run_type: "code",
                sandbox_id: null,
                sandbox_provider: null,
                started_at: ago(50_000),
                stage_id: "build",
                stage_name: "Build",
                stage_slug: "build",
                status: "error",
                triggered_by_member_id: null,
                updated_at: now,
              },
            ],
            vercelSandboxConnection: {
              connected: false,
              lastValidationError: null,
              projectId: null,
              projectName: null,
              status: "missing",
              teamId: null,
            },
          }).runs;
          const live = messages.map((row, index) => ({
            ...text(`live-${index}`),
            kind: row.kind === "worker_error" ? ("error" as const) : ("text" as const),
            messageMd: row.message_md,
          }));
          const shownRun = arrivesLive
            ? upsertWallieRunMessages([run!], { agentRunId: "run", messages: live })[0]!
            : run!;
          const cause = withCard(
            shownRun,
            (card) => card.querySelector("[role=status].text-danger p")?.textContent,
          );
          const failure = receipt ? parseRunFailure(receipt) : null;
          expect(Boolean(failure)).toBe(Boolean(recorded));
          expect(cause).toBe(
            failure
              ? `${failure.categoryLabel}: ${failure.cause}`
              : "Failure cause wasn’t recorded",
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: ebbc20f6 (#988)
  it("pages an opened card back to its first event, showing every recorded event once and in order", async () => {
    const eventCount = fc.oneof(
      { weight: 1, arbitrary: fc.integer({ min: 1, max: WALLIE_RUN_MESSAGE_LIMIT }) },
      {
        weight: 4,
        arbitrary: fc.integer({
          min: WALLIE_RUN_MESSAGE_LIMIT + 1,
          max: WALLIE_RUN_MESSAGE_LIMIT + 60,
        }),
      },
    );
    await fc.assert(
      fc.asyncProperty(eventCount, fc.integer({ min: 25, max: 50 }), async (total, pageSize) => {
        const sequences = Array.from({ length: total }, (_, index) => index + 1);
        // A paged endpoint over the stored events; a cursor is the sequence it stands at.
        vi.stubGlobal("fetch", async (url: string) => {
          const cursor = new URL(url, "https://wallie.test").searchParams.get("cursor");
          const older = sequences.filter((sequence) => !cursor || sequence < Number(cursor));
          const entries = older.slice(-pageSize);
          return Response.json({
            runId: "run",
            runStatus: "success",
            attemptCount: 1,
            expiredAt: null,
            entries: entries.map((sequence) => ({
              id: `event:${sequence}`,
              kind: "text",
              payload: { text: `Event ${sequence}.` },
              createdAt: now,
              sequence,
              causationSequence: null,
              truncated: false,
            })),
            olderCursor: String(entries[0] ?? 0),
            newerCursor: String(entries.at(-1) ?? 0),
            hasOlder: older.length > pageSize,
            hasNewer: false,
          } satisfies RunTranscriptPage);
        });
        const preview = sequences.slice(-WALLIE_RUN_MESSAGE_LIMIT);
        const noop = async () => {};
        const view = render(
          <WallieRunCard
            actionPending={false}
            branchName={null}
            cancelLocked={false}
            connectionState="live"
            isExpanded
            isPrimary
            messagesLoaded
            messagesLoadFailed={false}
            nowMs={Date.parse(now)}
            onCancel={noop}
            onRetry={noop}
            onToggle={() => {}}
            renderNow={now}
            retryLocked={false}
            run={runWith({
              status: "success",
              messages: preview.map((sequence) => ({
                ...text(`event:${sequence}`, sequence),
                messageMd: `Event ${sequence}.`,
              })),
            })}
            stallTimeoutMs={STALL_MS}
            workspaceId="workspace"
          />,
        );
        try {
          const list = await screen.findByRole("list", { name: "Run activity" });
          const shown = () =>
            within(list)
              .getAllByText(/^Event \d+\.$/)
              .map((row) => Number(row.textContent?.match(/\d+/)?.[0]));
          for (;;) {
            const earlier = screen.queryByRole("button", { name: "Load earlier activity" });
            if (!earlier) break;
            const before = shown().length;
            fireEvent.click(earlier);
            await waitFor(() => expect(shown().length).toBeGreaterThan(before));
          }
          expect(shown()).toEqual(sequences);
        } finally {
          view.unmount();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 8 },
    );
  });
});
