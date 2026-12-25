// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";

import type { WorkspaceRunCatalogItem } from "./run-catalog";
import { RunInspector } from "./run-inspector";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const id = "65690000-0000-4000-8000-000000000001";
const now = "2026-11-23T12:00:00.000Z";
const run: WorkspaceRunCatalogItem = {
  id,
  factoryId: id,
  sessionId: id,
  sessionNumber: 41,
  sessionTitle: "Harden the endpoint",
  sessionRunHref: "/w/acme/sessions/41",
  attemptCount: 1,
  stageOrdinal: 1,
  newerRunId: null,
  stageId: id,
  stageName: "Build",
  modelProvider: "codex",
  modelName: "gpt-5.5",
  status: "success",
  interrupted: false,
  failure: null,
  createdAt: now,
  startedAt: now,
  finishedAt: now,
  lastActivityAt: now,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: true,
  },
  transcript: { expiredAt: null, hasEvents: false, captureEnded: true, captureInterrupted: false },
  recovery: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const states = ["running", "paused", "canceled"] as const;

// Fix: 4bdd67f9 (#944)
it.each(states.flatMap((state) => [true, false].map((archived) => ({ state, archived }))))(
  "offers workflow controls and settings on a run page only outside an archived factory ($state, archived: $archived)",
  async ({ state, archived }) => {
    const header: WorkflowInspectionHeader = {
      root: {
        sessionId: id,
        sessionNumber: 41,
        workspaceId: id,
        factoryId: id,
        workflowId: id,
        graphRevisionId: id,
        workflowDigest: "a".repeat(64),
        generation: 1,
        lifecycleStatus: state,
        canManage: true,
      },
      subject: { sessionId: id, sessionNumber: 41, runId: id },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...header, events: [], budget: null, nextCursor: null })),
    );
    render(
      <RunInspector
        archivedFactory={archived}
        artifact={{ kind: "none" }}
        initialNow={now}
        run={run}
        skills={{ kind: "unrecorded" }}
        transcript={null}
        workflowInspection={header}
        workspaceId={id}
        workspaceSlug="acme"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Workflow" }));
    await screen.findByText("Workflow root · Session #41");
    expect({
      controls: screen.queryAllByRole("button", { name: /^(Pause|Resume|Cancel) workflow$/ })
        .length,
      settings: screen.queryAllByRole("link", { name: "Open workflow settings" }).length,
    }).toEqual({
      controls: archived || state === "canceled" ? 0 : 2,
      settings: archived ? 0 : 1,
    });
  },
);
