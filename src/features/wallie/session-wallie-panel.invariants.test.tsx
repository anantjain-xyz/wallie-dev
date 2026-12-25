// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SessionWalliePanel } from "@/features/wallie/session-wallie-panel";
import type { WallieRun, WallieSessionData } from "@/features/wallie/types";

vi.mock("@/lib/supabase/deferred-browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/deferred-browser")>()),
  loadSupabaseBrowserClient: () => new Promise(() => undefined),
}));

const now = "2026-07-18T13:30:00.000Z";
const PHASES = ["in_progress", "awaiting_review", "approved", "rejected"] as const;
const STATUSES = ["queued", "started", "running", "success", "error", "canceled"] as const;
const repository = {
  defaultBranch: "main",
  defaultProgrammingLanguage: "TypeScript",
  fullName: "acme/wallie",
  htmlUrl: "https://github.com/acme/wallie",
  id: "repository-1",
  isArchived: false,
  isPrivate: true,
};
const connection = {
  connected: false,
  lastValidationError: null,
  projectId: null,
  projectName: null,
  status: "missing",
  teamId: null,
} as const;

function runOf(status: WallieRun["status"], overrides: Partial<WallieRun> = {}): WallieRun {
  const isActive = ["queued", "started", "running"].includes(status);
  return {
    attemptCount: 1,
    branchName: null,
    canCancel: isActive,
    canRetry: status === "error" || status === "canceled",
    captureAttemptCount: 1,
    createdAt: "2026-07-18T12:50:00.000Z",
    finishedAt: isActive ? null : "2026-07-18T13:00:00.000Z",
    id: "current",
    isActive,
    isTerminal: !isActive,
    lastActivityAt: "2026-07-18T13:29:00.000Z",
    messages: [],
    modelName: "gpt-5",
    modelProvider: "codex",
    requestedByMember: null,
    requestedByMemberId: null,
    runType: "code",
    sandboxId: null,
    sandboxProvider: null,
    startedAt: "2026-07-18T12:55:00.000Z",
    stageId: "build",
    stageName: "Build",
    stageSlug: "build",
    status,
    updatedAt: "2026-07-18T13:00:00.000Z",
    usage: {
      inputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
      tokenProvenance: "unavailable",
      costProvenance: "unavailable",
      finalized: true,
    },
    ...overrides,
  };
}

function withPanel(
  input: {
    runs: WallieRun[];
    phaseStatus: (typeof PHASES)[number];
    retryUnavailableReason?: string;
    archivedAt?: string | null;
    data?: Partial<WallieSessionData>;
  },
  read: (container: HTMLElement) => void,
) {
  const view = render(
    <SessionWalliePanel
      initialData={{
        blockingReasons: [],
        canEnqueue: true,
        loadedMessageRunIds: [],
        mode: "code",
        nextRunCursor: null,
        repository,
        requiresVercelSandbox: false,
        runs: input.runs,
        stallTimeoutMs: 900_000,
        vercelSandboxConnection: connection,
        workspaceMembers: [],
        ...input.data,
      }}
      initialNow={now}
      presentation={{
        currentStage: { id: "build", name: "Build", phaseStatus: input.phaseStatus },
        retryUnavailableReason: input.retryUnavailableReason,
        stopControl: undefined,
      }}
      session={{
        archivedAt: input.archivedAt ?? null,
        id: "session-1",
        workspaceId: "workspace-1",
      }}
      workspaceSlug="acme"
    />,
  );
  try {
    read(view.container);
  } finally {
    view.unmount();
  }
}

describe("session run panel retry copy", () => {
  // Fix: 047cf51d (#973)
  it("explains why retry is unavailable only inside the card of a failed or canceled run", () => {
    const given = "Only the session creator can retry.";
    const reasons = [
      given,
      "Wait for it to finish before retrying",
      "There is nothing left to run",
      "Historical attempts are read-only",
    ];
    for (const phaseStatus of PHASES)
      for (const status of STATUSES)
        for (const retryUnavailableReason of [undefined, given])
          for (const archivedAt of [null, now])
            withPanel(
              {
                runs: [
                  runOf(status),
                  runOf("error", { id: "older", createdAt: "2026-07-18T11:00:00.000Z" }),
                ],
                phaseStatus,
                retryUnavailableReason,
                archivedAt,
              },
              (container) => {
                const shownFor = new Set<string>();
                const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                  const node = walker.currentNode;
                  if (!reasons.some((reason) => node.textContent?.includes(reason))) continue;
                  const id = node.parentElement
                    ?.closest("[data-run-id]")
                    ?.getAttribute("data-run-id");
                  shownFor.add(id === "current" ? status : (id ?? "the page"));
                }
                const failed = status === "error" || status === "canceled";
                const blocked = Boolean(retryUnavailableReason) || phaseStatus === "approved";
                expect({ phaseStatus, status, archivedAt, shownFor: [...shownFor] }).toEqual({
                  phaseStatus,
                  status,
                  archivedAt,
                  shownFor: failed && blocked && !archivedAt ? [status] : [],
                });
              },
            );
  });

  // Fix: 047cf51d (#973)
  it("describes Retry by its effect when it is enabled and by what blocks it when it is disabled", () => {
    const repositories = [null, repository, { ...repository, isArchived: true }];
    const connections = [
      connection,
      { ...connection, status: "error" as const, lastValidationError: "Key was revoked." },
      { ...connection, status: "connected" as const, connected: true },
    ];
    for (const status of ["error", "canceled"] as const)
      for (const phaseStatus of ["rejected", "awaiting_review"] as const)
        for (const runType of ["code", "project"] as const)
          for (const repositoryState of repositories)
            for (const vercelSandboxConnection of connections)
              withPanel(
                {
                  runs: [runOf(status, { runType })],
                  phaseStatus,
                  data: {
                    repository: repositoryState,
                    requiresVercelSandbox: true,
                    vercelSandboxConnection,
                  },
                },
                () => {
                  const retry = screen.getByRole("button", { name: "Retry Build" });
                  const description =
                    document.getElementById(retry.getAttribute("aria-describedby") ?? "")
                      ?.textContent ?? "";
                  const repositoryBlocks =
                    runType === "code" && (!repositoryState || repositoryState.isArchived);
                  const blocked = !vercelSandboxConnection.connected || repositoryBlocks;
                  expect(retry.hasAttribute("disabled")).toBe(blocked);
                  expect({
                    unavailable: description.includes("Retry is unavailable."),
                    effect: /Queues another attempt|review closes when the retry/.test(description),
                    sandbox: /sandbox provider|Key was revoked/.test(description),
                    repository: /linked repository|archived repository/.test(description),
                  }).toEqual({
                    unavailable: blocked,
                    effect: !blocked,
                    sandbox: !vercelSandboxConnection.connected,
                    repository: repositoryBlocks,
                  });
                },
              );
  });
});
