// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceMember } from "@/features/workspace-members/types";

import { mapAgentRunRow } from "./data";
import { WallieRunCard } from "./run-activity";
import type { WallieRun } from "./types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));
afterEach(cleanup);

const NOW = "2026-09-06T12:00:00.000Z";

function requesterOf(
  member: WorkspaceMember | null,
  memberId: string | null,
  requester: Pick<WallieRun, "requesterKind" | "requesterServiceName"> = {},
) {
  render(
    <WallieRunCard
      actionPending={false}
      branchName={null}
      cancelLocked={false}
      connectionState="live"
      isExpanded
      isPrimary
      messagesLoaded
      messagesLoadFailed={false}
      nowMs={Date.parse(NOW)}
      onCancel={async () => undefined}
      onRetry={async () => undefined}
      onToggle={() => undefined}
      renderNow={NOW}
      retryLocked={false}
      run={{
        attemptCount: 1,
        branchName: null,
        canCancel: true,
        canRetry: false,
        createdAt: NOW,
        finishedAt: null,
        id: "run",
        isActive: true,
        isTerminal: false,
        lastActivityAt: NOW,
        messages: [],
        modelName: "gpt-5.5",
        modelProvider: "codex",
        requestedByMember: member,
        requestedByMemberId: memberId,
        ...requester,
        runType: "code",
        sandboxId: null,
        sandboxProvider: null,
        stageId: "build",
        stageName: "Build",
        stageSlug: "build",
        startedAt: NOW,
        status: "running",
        updatedAt: NOW,
        usage: {
          costProvenance: "unavailable",
          finalized: false,
          inputTokens: null,
          outputTokens: null,
          tokenProvenance: "unavailable",
          totalCostUsd: null,
        },
      }}
      stallTimeoutMs={900_000}
    />,
  );
  const shown = screen.getByText("Requester").nextElementSibling?.textContent ?? "";
  cleanup();
  return shown;
}

const blank = fc.constantFrom(null, "", "  ", "\t");
const spaced = (letters: string) =>
  fc
    .tuple(
      fc.constantFrom("", " "),
      fc.string({ maxLength: 12, minLength: 1, unit: fc.constantFrom(...letters) }),
      fc.constantFrom("", " "),
    )
    .map((parts) => parts.join(""));
// Names and usernames share no letter, so the shown text says which one it is.
const member = fc.record({
  avatarUrl: fc.constant(null),
  fullName: fc.oneof(blank, spaced("ABCDÉ")),
  id: fc.constant("member"),
  isActive: fc.boolean(),
  kind: fc.constantFrom("human" as const, "system" as const),
  role: fc.constantFrom("owner" as const, "admin" as const, "member" as const, "agent" as const),
  userId: fc.constant(null),
  username: fc.oneof(blank, spaced("vwxyz")),
});

describe("the requester of a run", () => {
  // Fix: cfa1705e (#125)
  it("is shown by full name, else username, else kind or role, and is never blank or unknown", () => {
    fc.assert(
      fc.property(member, (requester) => {
        const shown = requesterOf(requester, requester.id);
        const name = [requester.fullName, requester.username].find((value) => value?.trim());
        if (name) expect(shown).toBe(name.trim());
        else if (requester.kind === "system") expect(shown).toBe("Wallie");
        else expect(shown).toMatch(/^workspace (?:owner|admin|member)$/);
      }),
      { numRuns: 30, examples: [[blankMember("human")], [blankMember("system")]] },
    );
    expect(requesterOf(null, "a member who is no longer listed")).toBe("workspace member");
  });

  it("is the service account, a former member or Wallie when the run names no member", () => {
    const shown = (kind: string | null, serviceName?: string) => {
      const run = mapAgentRunRow(
        {
          ...memberlessRow,
          requester_kind: kind,
          requester_service_principal_id: kind === "service" ? "principal" : null,
          requesterServiceName: serviceName,
        },
        new Map(),
        [],
      );
      return requesterOf(run.requestedByMember, run.requestedByMemberId, run);
    };
    expect(shown("service", "Release bot")).toBe("Release bot");
    expect(shown("service")).toBe("Service account");
    expect(shown("human")).toBe("Former member");
    expect(shown("system")).toBe("Wallie");
    expect(shown(null)).toBe("Not recorded");
  });
});

const memberlessRow = {
  branch_name: null,
  cost_provenance: "unavailable",
  created_at: NOW,
  finished_at: null,
  id: "run",
  input_tokens: null,
  last_activity_at: NOW,
  model_name: "gpt-5.5",
  model_provider: "codex",
  output_tokens: null,
  run_type: "code",
  sandbox_id: null,
  sandbox_provider: null,
  stage_id: "build",
  stage_name: "Build",
  stage_slug: "build",
  started_at: NOW,
  status: "running" as const,
  token_provenance: "unavailable",
  total_cost_usd: null,
  triggered_by_member_id: null,
  updated_at: NOW,
  usage_finalized_at: null,
};

function blankMember(kind: WorkspaceMember["kind"]) {
  return {
    avatarUrl: null,
    fullName: " ",
    id: "member" as const,
    isActive: true,
    kind,
    role: "member" as const,
    userId: null,
    username: "",
  };
}
