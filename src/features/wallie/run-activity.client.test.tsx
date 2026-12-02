// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatWallieRunUsage,
  RunMessageTimeline,
  WallieRunCard,
  type WallieRunCardProps,
} from "./run-activity";
import type { WallieRunMessage } from "./types";
import { parseRunFailure } from "@/lib/pipeline/run-failure";

afterEach(cleanup);

const now = "2026-09-06T12:00:00.000Z";
const tool = (id: string, name: string, input: string): WallieRunMessage => ({
  id,
  kind: "tool_call",
  tool: name,
  createdAt: now,
  messageMd: input,
});

function toggle(summaryText: string | RegExp) {
  const details = screen.getByText(summaryText).closest("details")!;
  details.open = !details.open;
  fireEvent(details, new Event("toggle"));
  return details;
}

function cardProps(): WallieRunCardProps {
  return {
    actionPending: false,
    branchName: null,
    cancelLocked: false,
    connectionState: "live",
    isExpanded: false,
    isPrimary: true,
    messagesLoaded: true,
    messagesLoadFailed: false,
    nowMs: Date.parse(now),
    onCancel: vi.fn(async () => {}),
    onRetry: vi.fn(async () => {}),
    onToggle: vi.fn(),
    renderNow: now,
    retryLocked: false,
    stallTimeoutMs: 900_000,
    run: {
      attemptCount: 1,
      branchName: null,
      canCancel: true,
      canRetry: false,
      createdAt: now,
      finishedAt: null,
      id: "run",
      isActive: true,
      isTerminal: false,
      lastActivityAt: now,
      messages: [tool("shell", "bash", '{"cmd":"pnpm check","id":9007199254740993}')],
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
      startedAt: now,
      status: "running",
      updatedAt: now,
      usage: {
        inputTokens: null,
        outputTokens: null,
        totalCostUsd: null,
        tokenProvenance: "unavailable",
        costProvenance: "unavailable",
        finalized: false,
      },
    },
  };
}

describe("concise run activity", () => {
  it("keeps status and cancellation visible while command details stay in the full log", () => {
    const props = cardProps();
    const view = render(<WallieRunCard {...props} />);
    expect(screen.getByText("Working").classList.contains("activity-shimmer")).toBe(true);
    expect(screen.getByText("Running a command")).toBeTruthy();
    expect(screen.queryByText("pnpm check")).toBeNull();
    expect(screen.getByRole("button", { name: "View full log", expanded: false })).toBeVisible();
    expect(screen.queryByLabelText("Tool payload")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    expect(props.onCancel).toHaveBeenCalledWith("run");
    expect(props.onToggle).not.toHaveBeenCalled();
    for (const state of ["queued", "success", "error", "canceled"] as const) {
      view.rerender(
        <WallieRunCard
          {...props}
          run={{ ...props.run, status: state, isActive: state === "queued" }}
        />,
      );
      expect(view.container.querySelector(".activity-shimmer")).toBeNull();
    }
    view.rerender(<WallieRunCard {...props} connectionState="reconnecting" />);
    expect(view.container.querySelector(".activity-shimmer")).toBeNull();
    expect(screen.getByText("Reconnecting to live updates…")).toBeTruthy();
  });

  it("copies the exact run ID from technical details without reading it in the log button name", async () => {
    const props = cardProps();
    const id = "55555555-5555-4555-8555-555555555555";
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(window, "navigator", "get").mockReturnValue(
      Object.create(navigator, {
        clipboard: { value: { writeText } },
      }),
    );
    try {
      render(<WallieRunCard {...props} isExpanded run={{ ...props.run, id }} />);
      expect(screen.getByRole("button", { name: "Hide full log", expanded: true })).toHaveAttribute(
        "aria-controls",
        `wallie-run-details-${id}`,
      );
      fireEvent.click(screen.getByText("Run details"));
      fireEvent.click(screen.getByRole("button", { name: "Copy run ID" }));
      expect(writeText).toHaveBeenCalledExactlyOnceWith(id);
      expect(await screen.findByText("Run ID copied.")).toBeVisible();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("keeps the recorded cause and recovery available with activity collapsed", () => {
    const props = cardProps();
    render(
      <WallieRunCard
        {...props}
        run={{
          ...props.run,
          status: "error",
          isActive: false,
          canCancel: false,
          canRetry: true,
          failure: parseRunFailure(
            '{"version":1,"category":"configuration","code":"sandbox_configuration"}',
          ),
          messages: [
            {
              id: "error",
              createdAt: now,
              kind: "error",
              messageMd: "**Error:** Sandbox could not start.",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText(/Configuration: The sandbox connection/)).toBeTruthy();
    expect(screen.getByText(/Check the sandbox connection and capability check/)).toBeTruthy();
    expect(screen.queryByText("Sandbox could not start.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry run" }));
    expect(props.onRetry).toHaveBeenCalledWith("run");
    expect(screen.queryByRole("list", { name: "Run activity" })).toBeNull();
  });

  it.each([
    ["configuration", "credentials", "Configuration", "Reconnect"],
    ["agent_exit", "agent_exit", "Agent exit", "Inspect the agent activity"],
    ["timeout", "timeout", "Timeout", "timeout settings"],
    ["budget", "budget", "Execution limit", "repair limits"],
    ["publication", "publication", "Publication", "source recovery"],
  ])("shows recorded %s failures before activity has loaded", (category, code, label, recovery) => {
    const props = cardProps();
    render(
      <WallieRunCard
        {...props}
        messagesLoaded={false}
        run={{
          ...props.run,
          status: "error",
          isActive: false,
          canCancel: false,
          failure: parseRunFailure(JSON.stringify({ version: 1, category, code })),
          messages: [],
        }}
      />,
    );
    expect(screen.getByText(new RegExp(`^${label}:`))).toBeTruthy();
    expect(screen.getByText(new RegExp(recovery))).toBeTruthy();
    expect(screen.queryByText(/Expand activity for details/)).toBeNull();
  });

  it("states that legacy causes are unavailable without promoting test output", () => {
    const props = cardProps();
    const view = render(
      <WallieRunCard
        {...props}
        run={{
          ...props.run,
          status: "error",
          isActive: false,
          canCancel: false,
          messages: [
            { id: "test", kind: "error", createdAt: now, messageMd: "Unit tests failed." },
          ],
        }}
      />,
    );
    expect(screen.getByText("Failure cause wasn’t recorded")).toBeTruthy();
    expect(
      screen.getByText(/Check run activity before retrying|Ask a workspace admin before retrying/),
    ).toBeTruthy();
    expect(screen.queryByText("Unit tests failed.")).toBeNull();
    view.rerender(
      <WallieRunCard
        {...props}
        isExpanded
        run={{
          ...props.run,
          status: "success",
          isActive: false,
          canCancel: false,
          messages: [
            { id: "test", kind: "error", createdAt: now, messageMd: "Unit tests failed." },
          ],
        }}
      />,
    );
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.queryByText("Failure cause wasn’t recorded")).toBeNull();
    expect(screen.getByText("Activity error details").closest("details")?.open).toBe(false);
  });

  it("redacts legacy technical diagnostics inside their disclosure", () => {
    render(
      <RunMessageTimeline
        renderNow={now}
        messages={[
          {
            id: "legacy",
            kind: "error",
            createdAt: now,
            messageMd:
              '**Error:** Agent exit: API_KEY="secret-value" https://user:pass@example.com?token=private-value',
          },
        ]}
      />,
    );
    toggle("Activity error details");
    expect(screen.getByText(/Agent exit:/).textContent).toContain("[redacted]");
    expect(document.body.textContent).not.toMatch(/secret-value|user:pass|private-value/);
  });

  it("lazily reveals complete payloads without rounding large numbers or rendering markup", async () => {
    render(
      <RunMessageTimeline
        messages={[
          tool(
            "shell",
            "bash",
            '{"cmd":"pnpm check","id":9007199254740993,"html":"<img src=x onerror=alert(1)>"}',
          ),
        ]}
        renderNow={now}
      />,
    );
    expect(screen.queryByLabelText("Tool payload")).toBeNull();
    toggle("Shell");
    const payload = await screen.findByLabelText("Tool payload");
    expect(payload.textContent).toContain("9007199254740993");
    expect(payload.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(payload.querySelector("img")).toBeNull();
    toggle("Shell");
    await waitFor(() => expect(screen.queryByLabelText("Tool payload")).toBeNull());
  });

  it("preserves an open exploration group and tool when new events append", async () => {
    const read = tool("read", "read_file", '{"path":"src/a.ts","offset":10}');
    const view = render(<RunMessageTimeline messages={[read]} renderNow={now} />);
    const group = toggle("Exploration");
    const row = toggle("Read");
    expect(await screen.findByLabelText("Tool payload")).toBeTruthy();
    view.rerender(
      <RunMessageTimeline
        messages={[
          read,
          tool("search", "grep", '{"pattern":"tool_use"}'),
          tool("shell", "bash", '{"cmd":"pnpm test"}'),
        ]}
        renderNow={now}
      />,
    );
    expect(group.open).toBe(true);
    expect(row.open).toBe(true);
    expect(screen.getByText("1 read, 1 search")).toBeTruthy();
    expect(screen.getByLabelText("Tool payload").textContent).toContain('"offset": 10');
    expect(screen.getByText("Shell").closest("details")?.open).toBe(false);
  });

  it("keeps a plain-text tool result behind disclosure", async () => {
    const raw = "read src/a.ts\nnot JSON";
    const output = "long/path/".repeat(100);
    render(
      <RunMessageTimeline
        messages={[
          tool("bad", "", raw),
          {
            id: "result",
            createdAt: now,
            kind: "tool_result",
            tool: "Read",
            messageMd: output,
            outcome: "success",
          },
        ]}
        renderNow={now}
      />,
    );
    toggle("Tool use");
    expect((await screen.findByLabelText("Tool payload")).textContent).toBe(raw);
    toggle("Tool use");
    await waitFor(() => expect(screen.queryByLabelText("Tool payload")).toBeNull());
    toggle("Read result");
    expect((await screen.findByLabelText("Tool payload")).textContent).toBe(output);
  });

  it("renders unavailable usage explicitly instead of displaying zero", () => {
    const props = cardProps();
    props.run.usage.finalized = true;
    render(<WallieRunCard {...props} />);

    expect(screen.getByText("Usage: tokens unavailable · cost unavailable")).toBeTruthy();
    expect(screen.queryByText(/0 in|0 out|\$0\.000000/)).toBeNull();
  });

  it("reports nothing as missing while a run is only starting", () => {
    const props = cardProps();
    render(<WallieRunCard {...props} run={{ ...props.run, status: "started", messages: [] }} />);

    expect(screen.getByText("Starting")).toBeTruthy();
    expect(screen.getByText("Activity will appear here as the run progresses.")).toBeTruthy();
    // Usage is finalized after the run; its creation time is not activity.
    expect(screen.queryByText("Usage not reported")).toBeNull();
    expect(screen.queryByText(/Last activity/)).toBeNull();
  });

  it("names the last activity once there is some, or once it has gone quiet", () => {
    const props = cardProps();
    const view = render(<WallieRunCard {...props} />);
    expect(screen.getByText(/Last activity/)).toBeTruthy();

    view.rerender(
      <WallieRunCard
        {...props}
        nowMs={Date.parse(now) + 1_000_000}
        run={{ ...props.run, messages: [] }}
      />,
    );
    expect(screen.getByText("No recent activity")).toBeTruthy();
    expect(screen.getByText(/Last activity/)).toBeTruthy();
  });

  it("says what a queued run is waiting for", () => {
    const props = cardProps();
    render(
      <WallieRunCard
        {...props}
        run={{ ...props.run, status: "queued", startedAt: null, messages: [] }}
      />,
    );

    expect(screen.getByText(/Queued for/)).toBeTruthy();
    expect(
      screen.getByText("Waiting to start. Activity will appear here once the run begins."),
    ).toBeTruthy();
    expect(screen.queryByText("Usage not reported")).toBeNull();
    expect(screen.queryByText(/Last activity/)).toBeNull();
  });

  it("states how long a finished run ran, and only when it ran", () => {
    const props = cardProps();
    const finished = {
      ...props.run,
      status: "canceled" as const,
      isActive: false,
      isTerminal: true,
      canCancel: false,
      finishedAt: "2026-09-06T12:04:50.000Z",
    };
    const view = render(<WallieRunCard {...props} run={finished} />);
    expect(screen.getByText(/Ran for/)).toBeTruthy();
    expect(screen.queryByText(/Elapsed/)).toBeNull();
    // A finished run that never reported usage still says so.
    expect(screen.getByText("Usage not reported")).toBeTruthy();

    view.rerender(<WallieRunCard {...props} run={{ ...finished, startedAt: null }} />);
    expect(screen.queryByText(/Ran for|Elapsed|Queued for/)).toBeNull();
  });

  it("gives the failure cause before the retry explanation", () => {
    const props = cardProps();
    const failed = {
      ...props.run,
      status: "error" as const,
      isActive: false,
      isTerminal: true,
      canCancel: false,
      canRetry: true,
      finishedAt: now,
      failure: parseRunFailure(
        JSON.stringify({ version: 1, category: "timeout", code: "timeout" }),
      ),
    };
    render(<WallieRunCard {...props} retryDescription="Queues another attempt." run={failed} />);

    const cause = screen.getByText(/^Timeout:/);
    const retry = screen.getByRole("button", { name: "Retry run" });
    const explanation = document.getElementById(retry.getAttribute("aria-describedby")!)!;
    expect(explanation.textContent).toBe("Queues another attempt.");
    expect(
      cause.compareDocumentPosition(explanation) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("explains a missing retry on the failed or stopped run it belongs to, and nowhere else", () => {
    const props = cardProps();
    const reason = "A run is already queued or running. Wait for it to finish before retrying.";
    const view = render(<WallieRunCard {...props} retryUnavailableReason={reason} />);
    // The running attempt is the reason; it has no retry of its own to explain.
    expect(screen.queryByText(reason)).toBeNull();

    const ended = { ...props.run, isActive: false, isTerminal: true, canCancel: false };
    view.rerender(
      <WallieRunCard
        {...props}
        retryUnavailableReason={reason}
        run={{ ...ended, status: "success", finishedAt: now }}
      />,
    );
    expect(screen.queryByText(reason)).toBeNull();

    for (const status of ["error", "canceled"] as const) {
      view.rerender(
        <WallieRunCard
          {...props}
          retryUnavailableReason={reason}
          run={{ ...ended, status, finishedAt: now }}
        />,
      );
      expect(screen.getByText(reason)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    }

    // History rows stay compact until opened.
    view.rerender(
      <WallieRunCard
        {...props}
        isPrimary={false}
        retryUnavailableReason={reason}
        run={{ ...ended, status: "error", finishedAt: now }}
      />,
    );
    expect(screen.queryByText(reason)).toBeNull();
  });

  it("labels measured and estimated usage provenance", () => {
    expect(
      formatWallieRunUsage({
        inputTokens: 1_200,
        outputTokens: 300,
        totalCostUsd: 0.125,
        tokenProvenance: "measured",
        costProvenance: "estimated",
        finalized: true,
      }),
    ).toBe("Usage: 1.2k in / 300 out tokens (measured) · $0.125000 cost (estimated)");
  });
});
