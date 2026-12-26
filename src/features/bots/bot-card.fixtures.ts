import type { BotSessionCardAction } from "@/lib/bots/contracts";

import type {
  BotCardResolution,
  BotNewSessionCard,
  BotSessionCard,
} from "@/lib/bots/message-payload";
import type { BotThreadMessage } from "./bot-thread-contracts";

/** Test fixtures for parsed action cards, shared by the bot chat tests. */

/** Feedback with tabs, blank lines, quotes and Markdown-looking text, kept as typed. */
export const TEST_FEEDBACK =
  'Split the migration into two steps:\n\n\t1. add the column\n\t2. backfill it\n\nKeep **this** as typed, with <b>tags</b> & "quotes".';
export const TEST_QUESTION = "Which database should the export read from: Postgres or the replica?";
export const TEST_ANSWER = "The replica.\nThe export must never load the primary.";
export const TEST_PROMPT =
  "# Add CSV export\n\nExport the weekly report as CSV.\n- keep the column order\n- *no* HTML";

const EXPECTED: Record<BotSessionCardAction, Partial<BotSessionCard["expected"]>> = {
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
  request_changes: {
    stageId: "b0730000-0000-4000-8000-0000000000a1",
    stageName: "Plan",
    artifactId: "b0730000-0000-4000-8000-0000000000a2",
    artifactVersion: 2,
    reviewRevision: 4,
  },
  answer_clarification: {
    stageId: "b0730000-0000-4000-8000-0000000000a5",
    stageName: "Specification",
    artifactId: "b0730000-0000-4000-8000-0000000000a6",
    artifactVersion: 1,
    reviewRevision: 3,
    clarificationId: "b0730000-0000-4000-8000-0000000000a7",
    question: TEST_QUESTION,
  },
};

const TEXT: Partial<Record<BotSessionCardAction, string>> = {
  request_changes: TEST_FEEDBACK,
  answer_clarification: TEST_ANSWER,
};

export function testCard(
  action: BotSessionCardAction,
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
    text: TEXT[action] ?? null,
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
      clarificationId: null,
      question: null,
      ...EXPECTED[action],
      ...overrides.expected,
    },
  };
}

export function testNewSessionCard(overrides: Partial<BotNewSessionCard> = {}): BotNewSessionCard {
  return {
    kind: "new_session",
    action: "create_session",
    sentence: "Start a new session in Platform: “CSV export”.",
    requestId: "b0730000-0000-4000-8000-0000000000c1",
    resolutionRequestId: "b0730000-0000-4000-8000-0000000000c2",
    expiresAt: "2099-01-01T00:00:00.000Z",
    workspace: { id: "b0730000-0000-4000-8000-0000000000b4", slug: "acme" },
    factory: {
      id: "b0730000-0000-4000-8000-0000000000c3",
      slug: "platform",
      name: "Platform",
      isDefault: false,
    },
    expected: { scope: "factory", definitionDigest: "d".repeat(64) },
    input: { title: "CSV export", prompt: TEST_PROMPT },
    ...overrides,
  };
}

export function testCardMessage(
  card: BotSessionCard | BotNewSessionCard,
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
  sentText: string | null = null,
): Extract<BotThreadMessage, { view: "card_resolution" }> {
  return {
    id: `b0730000-0000-4000-a000-${String(sequence).padStart(12, "0")}`,
    sequence,
    requestId: `b0730000-0000-4000-b000-${String(sequence).padStart(12, "0")}`,
    turnId: null,
    createdAt: "2026-12-19T10:05:00.000Z",
    view: "card_resolution",
    resolution: {
      cardMessageId,
      outcome,
      resultCode,
      sentText,
      sessionPath: null,
      sessionNumber: null,
    },
  };
}
