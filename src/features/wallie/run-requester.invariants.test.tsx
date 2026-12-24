// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceMember } from "@/features/workspace-members/types";

import { WallieRunCard } from "./run-activity";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));
afterEach(cleanup);

const NOW = "2026-09-06T12:00:00.000Z";

function requesterOf(member: WorkspaceMember | null, memberId: string | null) {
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
    expect(requesterOf(null, null)).toBe("Wallie");
  });
});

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
