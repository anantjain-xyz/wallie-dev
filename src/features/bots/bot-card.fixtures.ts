import type { BotSessionAction } from "@/lib/bots/contracts";

import type { BotCardResolution, BotSessionCard } from "./bot-message-payload";
import type { BotThreadMessage } from "./bot-thread-contracts";

/** Test fixtures for parsed action cards, shared by the bot chat tests. */

const EXPECTED: Record<BotSessionAction, Partial<BotSessionCard["expected"]>> = {
  approve: {
    stageId: "b0730000-0000-4000-8000-0000000000a1",
    stageName: "Plan",
    artifactId: "b0730000-0000-4000-8000-0000000000a2",
    artifactVersion: 2,
    reviewRevision: 4,
  },
  retry: { runId: "b0730000-0000-4000-8000-0000000000a3", runStatus: "error", stageName: "Build" },
  cancel: {
    runId: "b0730000-0000-4000-8000-0000000000a4",
    cancelVia: "session",
    stageName: "Build",
  },
  archive: {},
  unarchive: { archivedAt: "2026-12-18T10:00:00.123456+00:00" },
};

export function testCard(
  action: BotSessionAction,
  overrides: Partial<Omit<BotSessionCard, "expected">> & {
    expected?: Partial<BotSessionCard["expected"]>;
  } = {},
): BotSessionCard {
  return {
    kind: "session_action",
    action,
    sentence: `Proposal to ${action} #12 “Fix the flaky test”.`,
    requestId: "b0730000-0000-4000-8000-0000000000b1",
    resolutionRequestId: "b0730000-0000-4000-8000-0000000000b2",
    // Far ahead: the view compares expiry with the real clock after mounting.
    expiresAt: "2099-01-01T00:00:00.000Z",
    session: {
      id: "b0730000-0000-4000-8000-0000000000b3",
      number: 12,
      title: "Fix the flaky test",
      path: "/w/acme/sessions/12",
      workspaceId: "b0730000-0000-4000-8000-0000000000b4",
    },
    ...overrides,
    expected: {
      stageId: null,
      stageName: null,
      artifactId: null,
      artifactVersion: null,
      reviewRevision: null,
      runId: null,
      runStatus: null,
      cancelVia: null,
      archivedAt: null,
      ...EXPECTED[action],
      ...overrides.expected,
    },
  };
}

export function testCardMessage(
  card: BotSessionCard,
  sequence = 2,
): Extract<BotThreadMessage, { view: "card" }> {
  return {
    id: `b0730000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    sequence,
    requestId: `b0730000-0000-4000-9000-${String(sequence).padStart(12, "0")}`,
    turnId: "b0730000-0000-4000-8000-0000000000f1",
    createdAt: "2026-12-19T10:00:00.000Z",
    view: "card",
    card,
  };
}

export function testResolution(
  cardMessageId: string,
  outcome: BotCardResolution["outcome"],
  sequence: number,
  resultCode: string | null = null,
): Extract<BotThreadMessage, { view: "card_resolution" }> {
  return {
    id: `b0730000-0000-4000-a000-${String(sequence).padStart(12, "0")}`,
    sequence,
    requestId: `b0730000-0000-4000-b000-${String(sequence).padStart(12, "0")}`,
    turnId: null,
    createdAt: "2026-12-19T10:05:00.000Z",
    view: "card_resolution",
    resolution: { cardMessageId, outcome, resultCode },
  };
}
