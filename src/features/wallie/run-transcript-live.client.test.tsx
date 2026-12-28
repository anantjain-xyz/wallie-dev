// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  RunTranscriptEntry,
  RunTranscriptPage,
} from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive, SessionRunTranscript } from "@/features/wallie/run-transcript-live";

type RecoveryEntry = { refresh: (signal: AbortSignal) => Promise<void> };

const mocks = vi.hoisted(() => {
  const router = { refresh: vi.fn() };
  return {
    router,
    registrations: [] as { entry: RecoveryEntry; active: boolean }[],
    recovery: {
      register: vi.fn<(entry: RecoveryEntry) => () => void>(),
      invalidate: vi.fn(),
      retry: vi.fn(),
    },
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));
vi.mock("@/features/wallie/realtime-recovery-context", () => ({
  useRealtimeRecovery: () => ({ recovery: mocks.recovery, connection: "reconnecting" }),
}));

const runId = "selected-run";

function entry(sequence: number): RunTranscriptEntry {
  return {
    id: `event:${sequence}`,
    kind: "text",
    payload: { text: `Recorded item ${sequence}` },
    createdAt: "2026-11-14T00:00:00.000Z",
    sequence,
    causationSequence: null,
    truncated: false,
  };
}

function page(sequences: number[], overrides: Partial<RunTranscriptPage> = {}): RunTranscriptPage {
  return {
    runId,
    runStatus: "running",
    attemptCount: 1,
    expiredAt: null,
    entries: sequences.map(entry),
    newerCursor: String(sequences.at(-1) ?? 0),
    olderCursor: String(sequences.at(0) ?? 0),
    hasOlder: false,
    hasNewer: false,
    ...overrides,
  };
}

function mount(initialPage: RunTranscriptPage) {
  render(
    <RunTranscriptLive initialPage={initialPage} runId={runId} workspaceId="selected-workspace" />,
  );
}

function rows() {
  return within(screen.getByRole("list", { name: "Run activity" }))
    .getAllByRole("listitem")
    .map((row) => within(row).getByText(/Recorded item/).textContent);
}

/**
 * The transcript registers with recovery in a passive effect, which can run
 * after the render that shows it. Wait for the registration that is current.
 */
async function registeredEntry() {
  return waitFor(() => {
    const latest = mocks.registrations.at(-1);
    expect(latest?.active).toBe(true);
    return latest!.entry;
  });
}

async function refresh(entry?: RecoveryEntry) {
  const target = entry ?? (await registeredEntry());
  await act(() => target.refresh(new AbortController().signal));
}

beforeEach(() => {
  mocks.registrations.length = 0;
  mocks.recovery.register.mockImplementation((entry) => {
    const registration = { entry, active: true };
    mocks.registrations.push(registration);
    return () => {
      registration.active = false;
    };
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("exact run transcript", () => {
  it("clears previously displayed activity after an expiry receipt", async () => {
    const expired = page([], {
      expiredAt: "2026-11-15T00:00:00Z",
      runStatus: "success",
    });
    const fetchTranscript = vi.fn().mockResolvedValue(Response.json(expired));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([2], { runStatus: "success", hasOlder: true }));
    const loadEarlier = screen.getByRole("button", { name: "Load earlier activity" });
    await act(async () => fireEvent.click(loadEarlier));
    expect(screen.queryByText("Recorded item 2")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load earlier activity" })).toBeNull();
    expect(
      screen.getByText("This transcript expired under the workspace retention policy."),
    ).toBeTruthy();
  });

  it("keeps the initial page bounded and retains keyboard focus while loading older activity", async () => {
    const fetchTranscript = vi.fn().mockResolvedValue(Response.json(page([1, 2])));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([3, 4], { runStatus: "success", hasOlder: true }));
    expect(rows()).toEqual(["Recorded item 3", "Recorded item 4"]);
    expect(fetchTranscript).not.toHaveBeenCalled();
    const earlier = screen.getByRole("button", { name: "Load earlier activity" });
    earlier.focus();
    await act(async () => fireEvent.click(earlier));
    expect(fetchTranscript).toHaveBeenCalledWith(
      "/api/workspaces/selected-workspace/runs/selected-run/transcript?cursor=3&direction=older",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(rows()).toEqual([1, 2, 3, 4].map((number) => `Recorded item ${number}`));
    expect(screen.getByRole("button", { name: "Beginning of transcript" })).toBe(
      document.activeElement,
    );
  });

  it("catches up in order across pages, deduplicates the tail, and keeps a canceled run terminal", async () => {
    const fetchTranscript = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page([5], { runStatus: "canceled", hasNewer: true })))
      .mockResolvedValueOnce(Response.json(page([6], { runStatus: "running" })))
      .mockResolvedValueOnce(Response.json(page([3, 4, 5, 6], { runStatus: "running" })))
      .mockResolvedValueOnce(Response.json(page([], { newerCursor: "6" })))
      .mockResolvedValueOnce(Response.json(page([5, 6])));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([2, 4]));
    const registration = await registeredEntry();
    await refresh(registration);
    expect(
      fetchTranscript.mock.calls.map(([url]) => new URL(url, "https://test.invalid").search),
    ).toEqual(["?cursor=4&direction=newer", "?cursor=5&direction=newer", ""]);
    expect(rows()).toEqual([2, 3, 4, 5, 6].map((number) => `Recorded item ${number}`));
    const incomplete = "Capture is incomplete. Some activity may be missing or shortened.";
    expect(screen.getByText(incomplete)).toBeTruthy();
    expect(mocks.router.refresh).toHaveBeenCalledTimes(1);
    // The terminal run has left live recovery; a late refresh from its old
    // registration must still keep it terminal.
    expect(mocks.registrations.at(-1)?.active).toBe(false);
    await refresh(registration);
    expect(screen.getByText(incomplete)).toBeTruthy();
    expect(rows()).toEqual([2, 3, 4, 5, 6].map((number) => `Recorded item ${number}`));
    expect(mocks.router.refresh).toHaveBeenCalledTimes(1);
  });

  it("clears a trial page and restores focus if paging returns a different attempt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(page([1], { attemptCount: 2 }))),
    );
    render(
      <RunTranscriptLive
        initialPage={page([3], { runStatus: "success", hasOlder: true })}
        runId={runId}
        workspaceId="selected-workspace"
        trialEndpoint="/api/trials/exact/transcript"
      />,
    );
    const earlier = screen.getByRole("button", { name: "Load earlier activity" });
    earlier.focus();
    await act(async () => fireEvent.click(earlier));
    const message = screen.getByRole("alert");
    expect(message.textContent).toMatch(/Refresh trial evidence/);
    expect(document.activeElement).toBe(message);
    expect(screen.queryByRole("list", { name: "Run activity" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load earlier activity" })).toBeNull();
  });

  it("restores the earlier-page boundary when late records fall outside the refreshed tail", async () => {
    const fetchTranscript = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page([], { newerCursor: "40" })))
      .mockResolvedValueOnce(
        Response.json(
          page(
            Array.from({ length: 30 }, (_, i) => i + 11),
            { hasOlder: true },
          ),
        ),
      )
      .mockResolvedValueOnce(Response.json(page(Array.from({ length: 10 }, (_, i) => i + 1))));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([40]));
    expect(screen.queryByRole("button", { name: "Load earlier activity" })).toBeNull();
    await refresh();
    expect(rows()).toHaveLength(30);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Load earlier activity" })),
    );
    expect(fetchTranscript).toHaveBeenLastCalledWith(
      "/api/workspaces/selected-workspace/runs/selected-run/transcript?cursor=11&direction=older",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(rows()).toEqual(Array.from({ length: 40 }, (_, i) => `Recorded item ${i + 1}`));
  });

  it("keeps the earlier-page control hidden when the full earlier range is already loaded", async () => {
    const original = Array.from({ length: 30 }, (_, i) => i + 1);
    const tail = Array.from({ length: 30 }, (_, i) => i + 2);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(page([31])))
        .mockResolvedValueOnce(Response.json(page(tail, { hasOlder: true }))),
    );
    mount(page(original));
    await refresh();
    expect(rows()).toHaveLength(31);
    expect(screen.queryByRole("button", { name: "Load earlier activity" })).toBeNull();
  });

  it("waits for the first ordered event and catches it up from the empty cursor", async () => {
    const fetchTranscript = vi.fn(async () => Response.json(page([1])));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([], { olderCursor: null }));
    expect(screen.getByText("No activity has been recorded for this run.")).toBeTruthy();
    await refresh();
    expect(fetchTranscript).toHaveBeenCalledWith(
      "/api/workspaces/selected-workspace/runs/selected-run/transcript?cursor=0&direction=newer",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(rows()).toEqual(["Recorded item 1"]);
  });

  it("shows a terminal run with no captured transcript", () => {
    mount(page([], { runStatus: "success", olderCursor: null }));
    expect(screen.getByText("No transcript was recorded for this run.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Run activity" })).toBeNull();
    expect(mocks.recovery.register).not.toHaveBeenCalled();
  });

  it("shows one ending for a stored failed run whose usage was recorded as an incomplete completion", () => {
    const row = { createdAt: "2026-11-14T00:00:00.000Z", truncated: false };
    mount(
      page([], {
        runStatus: "error",
        entries: [
          {
            ...row,
            id: "event:1",
            sequence: 1,
            causationSequence: null,
            kind: "terminal",
            payload: {
              status: "incomplete",
              summary: "Claude Code reported usage before a nonzero exit",
            },
          },
          {
            ...row,
            id: "event:2",
            sequence: 2,
            causationSequence: 1,
            kind: "usage",
            payload: { inputTokens: 12, outputTokens: 8, provenance: "measured" },
          },
          {
            ...row,
            id: "event:3",
            sequence: 3,
            causationSequence: null,
            kind: "terminal",
            payload: { status: "failed", message: "claude CLI exited with code 1" },
          },
        ],
      }),
    );
    const labels = within(screen.getByRole("list", { name: "Run activity" }))
      .getAllByRole("listitem")
      .map((line) => line.querySelector("span")?.textContent);
    expect(labels).toEqual(["Progress", "Usage", "Run stopped"]);
    expect(screen.getByText("Claude Code reported usage before a nonzero exit")).toBeTruthy();
  });

  it("replaces activity after the bound attempt changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(Response.json(page([1], { attemptCount: 2 }))),
    );
    mount(page([8]));
    await refresh();
    expect(rows()).toEqual(["Recorded item 1"]);
  });

  it("clears already-rendered messages if authorization is revoked during reconnect", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    mount(page([1]));
    expect(screen.getByText("Recorded item 1")).toBeTruthy();
    await refresh();
    expect(screen.getByRole("alert").textContent).toMatch(/transcript is no longer available here/);
    expect(screen.queryByText("Recorded item 1")).toBeNull();
  });
  it("re-reads only itself as a run advances, wherever it is placed", async () => {
    const fetchTranscript = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page([3], { hasNewer: true })))
      .mockResolvedValueOnce(Response.json(page([4], { hasNewer: true })))
      .mockResolvedValueOnce(Response.json(page([5], { hasNewer: true })));
    vi.stubGlobal("fetch", fetchTranscript);
    mount(page([2]));
    await refresh();
    expect(mocks.recovery.invalidate).toHaveBeenCalledExactlyOnceWith(`transcript:${runId}`);
  });
});

describe("session run card transcript", () => {
  function mountInCard() {
    render(<SessionRunTranscript runId={runId} workspaceId="selected-workspace" />);
  }

  it("reads the transcript when opened and leaves status and connection to the card", async () => {
    const fetchTranscript = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page([1, 2])))
      .mockResolvedValueOnce(Response.json(page([3], { runStatus: "success" })))
      .mockResolvedValueOnce(Response.json(page([1, 2, 3], { runStatus: "success" })));
    vi.stubGlobal("fetch", fetchTranscript);
    mountInCard();
    expect(screen.getByRole("heading", { level: 3, name: "Transcript" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading transcript…");
    await screen.findByRole("list", { name: "Run activity" });
    expect(fetchTranscript.mock.calls[0]?.[0]).toBe(
      "/api/workspaces/selected-workspace/runs/selected-run/transcript",
    );
    expect(rows()).toEqual(["Recorded item 1", "Recorded item 2"]);
    expect(screen.getAllByRole("heading", { name: "Transcript" })).toHaveLength(1);
    // The card already reports this connection state.
    expect(screen.queryByText("Reconnecting to live updates…")).toBeNull();

    await refresh();
    expect(rows()).toEqual([1, 2, 3].map((number) => `Recorded item ${number}`));
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it("offers a reload after a failed read and says when the transcript is gone", async () => {
    const fetchTranscript = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchTranscript);
    mountInCard();
    expect((await screen.findByText("Couldn’t load the transcript.")).textContent).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload transcript" }));
    await screen.findByText("This transcript is no longer available here.");
    expect(screen.queryByRole("button", { name: "Reload transcript" })).toBeNull();
    expect(fetchTranscript).toHaveBeenCalledTimes(2);
  });
});
