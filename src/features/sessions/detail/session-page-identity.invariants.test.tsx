// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import type { DisplayedArtifactIdentity } from "./artifact-panel";
import type { SessionReviewData } from "./data";
import { SessionActivityPlaceholder } from "./session-activity-presentation";
import { SessionDetailPageClient } from "./session-detail-page-client";

const page = vi.hoisted(() => ({
  displayed: null as DisplayedArtifactIdentity | null,
  handlers: new Map<string, (payload: unknown) => void>(),
}));

vi.mock("@/features/sessions/detail/use-approval-review", () => {
  const review = {
    confirmedRevision: 7,
    error: null,
    refresh: () => undefined,
    value: { blockingCount: 0, reviewRevision: 7 },
  };
  return { useApprovalReview: () => review };
});
vi.mock("@/features/sessions/detail/use-review-evidence", () => ({
  useReviewEvidence: () => ({ error: null, loading: false, refresh: () => undefined, value: null }),
}));
vi.mock("@/features/sessions/detail/use-session-pr-merge", () => ({
  useSessionPrMerge: () => null,
}));
vi.mock("next/navigation", () => {
  const router = { prefetch: () => undefined, refresh: () => undefined, replace: () => undefined };
  return {
    usePathname: () => "/w/acme/sessions/7",
    useRouter: () => router,
    useSearchParams: () => new URLSearchParams(),
  };
});
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: () => () => undefined,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({
    channel: () => {
      const channel = {
        on(_event: string, config: { table: string }, callback: (payload: unknown) => void) {
          page.handlers.set(config.table, callback);
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: () => undefined,
  }),
}));
// The panel reports which artifact it is showing; here the test decides which one that is.
vi.mock("@/features/sessions/detail/artifact-panel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./artifact-panel")>()),
  ArtifactPanel: function ArtifactPanel(props: {
    onDisplayedArtifactChange?: (artifact: DisplayedArtifactIdentity | null) => void;
  }) {
    const { onDisplayedArtifactChange } = props;
    useEffect(() => onDisplayedArtifactChange?.(page.displayed), [onDisplayedArtifactChange]);
    return null;
  },
}));

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const STAGES = [
  { description: "", id: "stage-1", name: "Plan", position: 0, slug: "plan" },
  { description: "", id: "stage-2", name: "Build", position: 1, slug: "build" },
];
const UPDATED_AT = "2026-12-01T11:00:00.000Z";

function review(over: Partial<SessionReviewData["session"]> = {}): SessionReviewData {
  return {
    creatorDisplayName: null,
    session: {
      archivedAt: null,
      artifacts: [],
      attachments: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      currentArtifactId: "artifact-1",
      currentArtifactVersion: 1,
      currentStageId: "stage-1",
      currentStageSlug: "plan",
      id: SESSION_ID,
      linearIssueId: null,
      linearIssueUrl: null,
      number: 7,
      phaseCompletions: [],
      phaseStatus: "awaiting_review",
      pipeline: { stages: STAGES },
      promptMd: "Build it",
      pullRequests: [],
      title: "Session",
      updatedAt: UPDATED_AT,
      ...over,
    },
    workspaceSlug: "acme",
  };
}

type Sent = { body: Record<string, unknown> | null; path: string };

/** Answers every request from the page and records the ones that change something. */
function server(answer: (path: string) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname.split("/").at(-1)!;
    if (init?.method === "POST") {
      const body = init.body ? (JSON.parse(String(init.body)) as Sent["body"]) : null;
      sent.push({ body, path });
    }
    return answer(path);
  });
  return sent;
}

type PageProps = Partial<Parameters<typeof SessionDetailPageClient>[0]>;
const show = (props: PageProps) =>
  render(
    <OverlayProvider>
      <SessionDetailPageClient
        activity={null}
        initialData={review()}
        initialFormattedArtifact={null}
        initialFormattedArtifactKey={null}
        {...props}
      />
    </OverlayProvider>,
  );
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  });

describe("SessionDetailPageClient", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    page.handlers.clear();
  });

  // Fix: 7dbb853a (#440)
  it("offers approval after a capabilities response only if it grants it for the stage on show", async () => {
    for (const shown of STAGES) {
      for (const stageId of ["stage-1", "stage-2", undefined]) {
        for (const granted of [true, false]) {
          for (const canReview of [true, false]) {
            page.displayed = { id: "artifact-2", stageSlug: shown.slug, version: 1 };
            server((path) =>
              path === "review-capabilities"
                ? Response.json({ canApprove: granted, hasFailedRun: false, stageId })
                : Response.json({}, { status: 503 }),
            );
            show({ canReview, initialData: review({ phaseStatus: "in_progress" }) });
            await vi.waitFor(() => expect(page.handlers.has("sessions")).toBe(true));
            // The run finishes on this stage, or the session has already moved to the next one.
            await act(async () => {
              page.handlers.get("sessions")!({
                eventType: "UPDATE",
                new: {
                  archived_at: null,
                  created_at: "2026-12-01T10:00:00.000Z",
                  current_artifact_id: "artifact-2",
                  current_artifact_version: 1,
                  current_stage_id: shown.id,
                  id: SESSION_ID,
                  linear_issue_id: null,
                  linear_issue_url: null,
                  number: 7,
                  phase_status: "awaiting_review",
                  prompt_md: "Build it",
                  rejection_count: 0,
                  title: "Session",
                  updated_at: "2026-12-01T12:00:00.000Z",
                },
              });
            });
            await settle();
            const offered = screen.queryByRole("button", { name: `Approve ${shown.name}` });
            expect({
              granted,
              offered: offered !== null,
              onShow: shown.id,
              stageId,
            }).toEqual({
              granted,
              offered: granted && stageId === shown.id,
              onShow: shown.id,
              stageId,
            });
            expect(screen.getByRole("button", { name: "Request changes" })).toBeDefined();
            cleanup();
            page.handlers.clear();
          }
        }
      }
    }
  });

  // Fix: 954f1450 (#542)
  it("sends an approval only for the artifact on show, and only while that is the current one", async () => {
    const identity = fc.record({
      id: fc.constantFrom("artifact-1", "artifact-2"),
      stageSlug: fc.constantFrom("plan", "build"),
      version: fc.constantFrom(1, 2),
    });
    await fc.assert(
      fc.asyncProperty(identity, fc.option(identity), async (live, other) => {
        cleanup();
        const displayed = other ?? live;
        page.displayed = displayed;
        const sent = server(() => Response.json({}, { status: 503 }));
        const stage = STAGES.find(({ slug }) => slug === live.stageSlug)!;
        show({
          initialData: review({
            currentArtifactId: live.id,
            currentArtifactVersion: live.version,
            currentStageId: stage.id,
            currentStageSlug: stage.slug,
          }),
        });
        await settle();
        fireEvent.click(screen.getByRole("button", { name: `Approve ${stage.name}` }));
        await settle();
        const current = JSON.stringify(displayed) === JSON.stringify(live);
        const decided = sent
          .filter(({ path }) => path === "phase-action")
          .map(({ body }) => ({
            artifactId: body?.artifactId,
            stageId: body?.stageId,
            version: body?.version,
          }));
        expect({ decided, displayed, live }).toEqual({
          decided: current
            ? [{ artifactId: displayed.id, stageId: stage.id, version: displayed.version }]
            : [],
          displayed,
          live,
        });
      }),
      {
        examples: [
          [{ id: "artifact-1", stageSlug: "plan", version: 1 }, null],
          [
            { id: "artifact-2", stageSlug: "plan", version: 1 },
            { id: "artifact-1", stageSlug: "plan", version: 1 },
          ],
        ],
        numRuns: 15,
      },
    );
  });

  // Fix: e2aef8d8 (#680)
  it("asks to stop exactly the run on show, under one request id until the answer is known", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.constantFrom("queued", "started", "running"),
        fc.constantFrom("stage-1", "stage-1", "stage-2"),
        async (runId, status, stageId) => {
          cleanup();
          page.displayed = null;
          const sent = server(() => Response.json({}, { status: 503 }));
          show({
            activity: <SessionActivityPlaceholder>Loading run history…</SessionActivityPlaceholder>,
            initialData: review({ phaseStatus: "in_progress" }),
            latestRun: {
              createdAt: UPDATED_AT,
              id: runId,
              stageId,
              status,
              updatedAt: UPDATED_AT,
            },
          });
          await settle();
          // The first answer is lost, so the user presses Stop again.
          for (let press = 0; press < 2; press += 1) {
            fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
            await settle();
          }
          const stops = sent.filter(({ path }) => path === "cancel").map(({ body }) => body);
          // A run of another stage is not the one this page can stop.
          expect(stops.map((body) => body?.expectedRunId)).toEqual(
            stageId === "stage-1" ? [runId, runId] : [],
          );
          for (const body of stops) {
            expect(body?.requestId).toMatch(/^[0-9a-f-]{36}$/);
            expect(body?.requestId).toBe(stops[0]?.requestId);
          }
        },
      ),
      { examples: [["11111111-2222-4333-8444-555555555555", "running", "stage-1"]], numRuns: 10 },
    );
  });
});
