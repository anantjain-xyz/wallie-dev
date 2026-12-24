// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionDetailPageClient } from "@/features/sessions/detail/session-detail-page-client";
import { SessionActivityPlaceholder } from "@/features/sessions/detail/session-activity-presentation";
import type { SessionReviewData } from "@/features/sessions/detail/data";

vi.mock("@/features/sessions/detail/use-approval-review", () => ({
  useApprovalReview: () => ({
    confirmedRevision: 7,
    value: { reviewRevision: 7, blockingCount: 0 },
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/features/sessions/detail/use-review-evidence", () => ({
  useReviewEvidence: () => ({ value: null, error: null, loading: false, refresh: vi.fn() }),
}));
vi.mock("@/features/sessions/detail/use-session-pr-merge", () => ({
  useSessionPrMerge: () => null,
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    _client: unknown,
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => {};
  },
}));
const mocked = vi.hoisted(() => {
  const channel = { on: vi.fn(), subscribe: vi.fn() };
  channel.on.mockReturnValue(channel);
  return { channel, fetch: vi.fn() };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/1",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({ channel: () => mocked.channel, removeChannel: vi.fn() }),
}));
vi.mock("@/features/sessions/detail/artifact-panel", () => ({
  ARTIFACT_STAGE_PARAM: "artifactStage",
  ARTIFACT_VERSION_PARAM: "artifactVersion",
  ARTIFACT_ID_PARAM: "artifactId",
  ArtifactPanel: () => null,
}));

const T0 = "2026-07-17T11:00:00.000Z";
const T1 = "2026-07-17T11:05:00.000Z";
const T2 = "2026-07-17T11:05:00.050Z";
const sessionId = "11111111-1111-4111-8111-111111111111";
const stage = { description: "Plan", id: "stage-plan", name: "Plan", position: 0, slug: "plan" };

function data(): SessionReviewData {
  return {
    creatorDisplayName: null,
    session: {
      archivedAt: null,
      artifacts: [],
      attachments: [],
      createdAt: T0,
      currentArtifactId: null,
      currentArtifactVersion: 0,
      currentStageId: stage.id,
      currentStageSlug: stage.slug,
      id: sessionId,
      linearIssueId: null,
      linearIssueUrl: null,
      number: 1,
      phaseCompletions: [],
      phaseStatus: "in_progress",
      pipeline: { stages: [stage] },
      promptMd: "Prompt",
      pullRequests: [],
      rejectionCount: 0,
      title: "Original title",
      updatedAt: T0,
    },
    workspaceSlug: "acme",
  } as SessionReviewData;
}

/** The `sessions` row as Postgres publishes it. */
function row(patch: Record<string, unknown>) {
  return {
    archived_at: null,
    created_at: T0,
    current_artifact_id: null,
    current_artifact_version: 0,
    current_stage_id: stage.id,
    id: sessionId,
    linear_issue_id: null,
    linear_issue_url: null,
    number: 1,
    phase_status: "in_progress",
    prompt_md: "Prompt",
    rejection_count: 0,
    title: "Original title",
    updated_at: T0,
    ...patch,
  };
}

async function open() {
  render(
    <OverlayProvider>
      <SessionDetailPageClient
        activity={<SessionActivityPlaceholder>Loading run history…</SessionActivityPlaceholder>}
        initialData={data()}
        initialFormattedArtifact={null}
        initialFormattedArtifactKey={null}
        latestRun={{
          id: "57100000-0000-4000-8000-000000000004",
          stageId: stage.id,
          status: "running",
          createdAt: T0,
          updatedAt: T0,
        }}
      />
    </OverlayProvider>,
  );
  await waitFor(() =>
    expect(mocked.channel.on.mock.calls.some((call) => call[1]?.table === "sessions")).toBe(true),
  );
  expect(await screen.findByRole("button", { name: "Stop run" })).toBeTruthy();
}
const publish = (patch: Record<string, unknown>) =>
  act(async () => {
    const handler = mocked.channel.on.mock.calls.find((call) => call[1]?.table === "sessions")![2];
    handler({ eventType: "UPDATE", new: row(patch) });
  });

/** Every session write is held; other reads answer 404. */
function holdWrites() {
  let respond!: (response: Response | Error) => void;
  mocked.fetch.mockImplementation((_url: string, init?: RequestInit) =>
    init?.method && init.method !== "GET"
      ? new Promise<Response>((resolve, reject) => {
          respond = (value) => (value instanceof Error ? reject(value) : resolve(value));
        })
      : Promise.resolve(Response.json({}, { status: 404 })),
  );
  return (value: Response | Error) => act(async () => respond(value));
}

describe("session detail optimistic writes against Realtime", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        disconnect() {}
        observe() {}
        unobserve() {}
      },
    );
    vi.stubGlobal("fetch", mocked.fetch);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mocked.channel.on.mockReturnValue(mocked.channel);
    vi.unstubAllGlobals();
  });

  it("does not resurrect a run that ended while Stop was refused", async () => {
    const settle = holdWrites();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));

    // The run failed (or a teammate stopped it) first: the server row is already parked.
    await publish({ phase_status: "rejected", updated_at: T1 });
    await settle(Response.json({ error: "This run changed." }, { status: 409 }));

    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
    // A re-delivered authoritative row must not be refused either.
    await publish({ phase_status: "rejected", updated_at: T1 });
    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
  });

  it("keeps a title the server saved when only the response was lost", async () => {
    const settle = holdWrites();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Original title" }));
    const input = screen.getByRole("textbox", { name: "Session #1 title" });
    fireEvent.change(input, { target: { value: "Saved title" } });
    fireEvent.blur(input);

    await publish({ title: "Saved title", updated_at: T1 });
    await settle(new TypeError("Failed to fetch"));

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Saved title");
  });

  it("does not drop a phase change that a later title receipt overtakes", async () => {
    const settle = holdWrites();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Original title" }));
    const input = screen.getByRole("textbox", { name: "Session #1 title" });
    fireEvent.change(input, { target: { value: "Saved title" } });
    fireEvent.blur(input);

    // T1: the run failed. T2: the title saved. The HTTP receipt beats both Realtime rows.
    await settle(Response.json({ id: sessionId, title: "Saved title", updatedAt: T2 }));
    await publish({ phase_status: "rejected", updated_at: T1 });
    await publish({ phase_status: "rejected", title: "Saved title", updated_at: T2 });

    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
  });
});
