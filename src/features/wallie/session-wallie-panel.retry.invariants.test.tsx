// @vitest-environment jsdom
import { act, cleanup, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/wallie/run-transcript-live", () => ({ SessionRunTranscript: () => null }));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));

import { Constants, type Enums } from "@/lib/supabase/database.types";
import { retryWallieRun } from "@/lib/wallie/service";

import {
  card,
  fakeRealtimeClient,
  open,
  panelRun,
  renderPanel,
  runRow,
  SESSION_ID,
  sessionData,
  STAGE,
} from "./session-wallie-panel.fixtures";
import type { WallieRunMode, WallieSessionData } from "./types";

type Status = Enums<"agent_run_status">;
const { agent_run_status: STATUSES, pipeline_phase_status: PHASES } = Constants.public.Enums;
const FINISHED = ["success", "error", "canceled"] as const satisfies readonly Status[];
const ARCHIVED_AT = "2026-07-18T13:00:00Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Renders a panel on a clean document whose own reads never answer. */
function show(props: Parameters<typeof renderPanel>[0]) {
  cleanup();
  return renderPanel({ supabase: fakeRealtimeClient().client, ...props });
}

const inPhase = (phaseStatus: Enums<"pipeline_phase_status">) => ({
  currentStage: { ...STAGE, phaseStatus },
  stopControl: undefined,
});
const session = (archivedAt: string | null) => ({
  archivedAt,
  id: SESSION_ID,
  workspaceId: "workspace-1",
});

const retryButton = (runId: string) =>
  within(card(runId)).queryByRole<HTMLButtonElement>("button", { name: /^Retry/ });
const offersRetry = (runId: string) => retryButton(runId)?.disabled === false;

/** Whether the retry service accepts a run of a session in this state. */
async function serverAccepts(input: {
  archivedAt: string | null;
  phase: Enums<"pipeline_phase_status">;
  status: Status;
}) {
  const client = (rows: Record<string, unknown>) => ({
    from(table: string) {
      const query = {
        eq: () => query,
        in: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        order: () => query,
        select: () => query,
      };
      return query;
    },
  });
  return retryWallieRun({
    // Work that is already active answers an accepted retry, so it needs no further setup.
    admin: client({ agent_runs: { agent_job_id: "job-2", id: "run-2" } }),
    requestedByMemberId: "member-1",
    runId: "run-1",
    supabase: client({
      agent_runs: { ...runRow(1), status: input.status },
      sessions: {
        archived_at: input.archivedAt,
        id: SESSION_ID,
        phase_status: input.phase,
        workspace_id: "workspace-1",
      },
    }),
    workspace: { id: "workspace-1" },
  } as unknown as Parameters<typeof retryWallieRun>[0]).then(
    () => true,
    (error: { code?: string }) => {
      if (error.code === "session_archived" || error.code === "session_not_runnable") return false;
      throw error;
    },
  );
}

const connection = sessionData([]).vercelSandboxConnection;
const repository = sessionData([]).repository!;
/** Every way the project behind a run can be set up. */
const SETUPS = [null, repository, { ...repository, isArchived: true }].flatMap((repository) =>
  (["not required", "missing", "error", "connected"] as const).map((sandbox) => ({
    repository,
    sandbox,
    data: {
      repository,
      requiresVercelSandbox: sandbox !== "not required",
      vercelSandboxConnection: {
        ...connection,
        connected: sandbox === "connected",
        status: sandbox === "not required" ? ("missing" as const) : sandbox,
      },
    } satisfies Partial<WallieSessionData>,
  })),
);
const isSetUp = ({ repository, sandbox }: (typeof SETUPS)[number], mode: WallieRunMode) =>
  (mode === "project" || repository?.isArchived === false) &&
  (sandbox === "not required" || sandbox === "connected");

describe("SessionWalliePanel retries", () => {
  // Fix: a9e0b14b (#616)
  it("offers Retry on a failed or canceled run exactly when the retry service accepts its session", async () => {
    for (const phase of PHASES)
      for (const archivedAt of [null, ARCHIVED_AT])
        for (const status of FINISHED) {
          // One attempt is the latest of the current stage, the other an earlier one.
          show({
            initialData: sessionData([1, 2].map((index) => panelRun(runRow(index, { status })))),
            presentation: inPhase(phase),
            session: session(archivedAt),
          });
          open("run-1");
          const accepted = await serverAccepts({ archivedAt, phase, status });
          const offered = [offersRetry("run-1"), offersRetry("run-2")];
          const expected = accepted && status !== "success";
          expect({ archivedAt, offered, phase, status }).toEqual({
            archivedAt,
            offered: [expected, expected],
            phase,
            status,
          });
        }
  });

  // Fix: a9e0b14b (#616)
  it("enables Retry on each run by the setup its own type needs, whatever the session's mode", () => {
    for (const setup of SETUPS)
      for (const mode of ["code", "project"] as const)
        for (const latest of ["code", "project"] as const) {
          const earlier = latest === "code" ? "project" : "code";
          show({
            initialData: sessionData(
              [
                panelRun(runRow(1, { run_type: earlier, status: "error" })),
                panelRun(runRow(2, { run_type: latest, status: "canceled" })),
              ],
              { ...setup.data, mode },
            ),
          });
          open("run-1");
          expect({
            [earlier]: offersRetry("run-1"),
            [latest]: offersRetry("run-2"),
            mode,
            setup,
          }).toEqual({
            code: isSetUp(setup, "code"),
            mode,
            project: isSetUp(setup, "project"),
            setup,
          });
        }
  });

  // Fix: a9e0b14b (#616)
  it("sends one retry request for any clicks made before that request settles", async () => {
    const outcomes = {
      failed: () => Promise.reject(new TypeError("Failed to fetch")),
      queued: async () =>
        Response.json({
          created: true,
          jobId: "job-3",
          run: panelRun(runRow(3, { status: "queued" })),
        }),
      refused: async () => Response.json({ code: "run_not_retryable" }, { status: 409 }),
    };
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("run-1", "run-2"), { maxLength: 6, minLength: 2 }),
        fc.constantFrom(...(Object.keys(outcomes) as (keyof typeof outcomes)[])),
        async (clicks, outcome) => {
          const requests: string[] = [];
          let settle = () => {};
          vi.stubGlobal("fetch", (url: string) => {
            requests.push(url);
            return new Promise((resolve) => (settle = () => resolve(outcomes[outcome]())));
          });
          show({
            initialData: sessionData([
              panelRun(runRow(1, { status: "error" })),
              panelRun(runRow(2, { status: "canceled" })),
            ]),
          });
          open("run-1");

          act(() => {
            for (const runId of clicks) retryButton(runId)?.click();
          });
          expect(requests).toEqual([`/api/agent-runs/${clicks[0]}/retry`]);
          await act(async () => settle());
          expect(requests).toHaveLength(1);

          // A settled request that queued nothing gives the retry back.
          if (outcome === "queued") {
            expect(retryButton("run-2")).toBeNull();
            return;
          }
          act(() => retryButton("run-2")!.click());
          expect(requests).toHaveLength(2);
        },
      ),
      { numRuns: 20 },
    );
  });

  // Fix: f70cf2b7 (#418)
  it("lists missing setup only for a session without runs that is neither archived nor complete", () => {
    for (const setup of SETUPS)
      for (const phase of PHASES)
        for (const archivedAt of [null, ARCHIVED_AT])
          for (const status of [null, ...STATUSES]) {
            const { container } = show({
              initialData: sessionData(status ? [panelRun(runRow(1, { status }))] : [], setup.data),
              presentation: inPhase(phase),
              session: session(archivedAt),
            });
            const warned = screen.queryByText(/^Setup needed before/) !== null;
            const expected =
              !archivedAt && phase !== "approved" && status === null && !isSetUp(setup, "code");
            expect({ archivedAt, phase, setup, status, warned }).toEqual({
              archivedAt,
              phase,
              setup,
              status,
              warned: expected,
            });
            if (archivedAt)
              expect(container.textContent).not.toMatch(/repository|sandbox|connection/i);
          }
  });

  // Fix: be8e3b34 (#379)
  it("shows every loaded run exactly once, whichever run is current or open", () => {
    const history = fc.array(
      fc.record({
        stage_id: fc.constantFrom(STAGE.id, "plan", null),
        status: fc.constantFrom(...STATUSES),
      }),
      { maxLength: 8 },
    );
    fc.assert(
      fc.property(
        history,
        fc.constantFrom(STAGE.id, "plan", undefined),
        fc.nat(7),
        (runs, currentStage, opened) => {
          show({
            initialData: sessionData(runs.map((run, index) => panelRun(runRow(index, run)))),
            presentation: currentStage
              ? {
                  currentStage: { id: currentStage, name: "Current", phaseStatus: "in_progress" },
                  stopControl: undefined,
                }
              : undefined,
          });
          if (runs[opened]) open(`run-${opened}`);
          const shown = [...document.querySelectorAll<HTMLElement>("[data-run-id]")];
          expect(shown.map((run) => run.dataset.runId).sort()).toEqual(
            runs.map((_, index) => `run-${index}`).sort(),
          );
        },
      ),
      { numRuns: 30 },
    );
  });
});
