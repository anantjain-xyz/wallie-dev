import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { BotSessionEventNotice } from "@/lib/bots/message-payload";

import type { BotSessionReviewState, BotThreadMessage } from "./bot-thread-contracts";
import {
  BOT_EVENT_WAITING_MS,
  botOpenEventKeys,
  botOpenEventSessionIds,
  botWaitingItems,
} from "./bot-thread-layout";
import { botThreadReducer, buildBotThreadRows, initialBotThreadState } from "./bot-thread-state";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const SESSIONS = ["session-1", "session-2", "session-3", "session-4"];
const artifactId = fc.constantFrom("artifact-1", "artifact-2");
const clarificationIds = fc.subarray(["question-1", "question-2"]);

/** One notice of each session: asking for a review, an answer or a retry, or only telling. */
const notice = fc.record({
  age: fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0, max: BOT_EVENT_WAITING_MS - 1 }) },
    {
      weight: 1,
      arbitrary: fc.integer({ min: BOT_EVENT_WAITING_MS, max: BOT_EVENT_WAITING_MS * 3 }),
    },
  ),
  artifactId: fc.option(artifactId),
  clarificationId: fc.option(fc.constantFrom("question-1", "question-2")),
  event: fc.constantFrom<BotSessionEventNotice["event"]>(
    "review_ready",
    "review_ready",
    "clarification_asked",
    "clarification_asked",
    "run_failed",
    "session_done",
  ),
});
const reviewState = fc.record({
  pendingClarificationIds: clarificationIds,
  reviewArtifactId: fc.option(artifactId),
});
const optional = <T>(value: fc.Arbitrary<T>) => fc.option(value, { freq: 4, nil: undefined });

describe("bot waiting tray invariants", () => {
  // Fix: d5033077 (#1330)
  it("lists a review or question as waiting only while its session's newest known state is still at that artifact or question", () => {
    fc.assert(
      fc.property(
        fc.array(notice, { minLength: 1, maxLength: SESSIONS.length }),
        fc.array(optional(reviewState), { minLength: 4, maxLength: 4 }),
        fc.array(optional(reviewState), { minLength: 4, maxLength: 4 }),
        (notices, first, later) => {
          const messages = notices.map(
            ({ age, artifactId, clarificationId, event }, index): BotThreadMessage => ({
              createdAt: new Date(NOW - age).toISOString(),
              event: {
                artifactId:
                  event === "review_ready" || event === "clarification_asked" ? artifactId : null,
                clarificationId: event === "clarification_asked" ? clarificationId : null,
                event,
                reason: event === "run_failed" ? "run_error" : null,
                sentence: "Something changed.",
                session: {
                  id: SESSIONS[index]!,
                  number: index + 1,
                  path: `/w/paper/sessions/${index + 1}`,
                  title: "Export",
                },
                stageName: "Plan",
              },
              id: `message-${index + 1}`,
              requestId: `request-${index + 1}`,
              sequence: index + 1,
              turnId: null,
              view: "session_event",
            }),
          );
          const read = (states: typeof first): BotSessionReviewState[] =>
            states.flatMap((state, index) =>
              state ? [{ ...state, sessionId: SESSIONS[index]! }] : [],
            );
          const page = {
            bot: {
              color: "indigo",
              id: "bot",
              isDefault: true,
              job: "",
              look: "classic",
              name: "Wallie",
              status: "active",
            },
            hasMoreNewer: false,
            hasOlder: false,
            turns: [],
          } as const;
          const opened = initialBotThreadState({
            ...page,
            messages,
            sessionStates: read(first),
            turns: [],
          });
          const state = botThreadReducer(opened, {
            botRevision: opened.botRevision,
            page: { ...page, messages: [], sessionStates: read(later), turns: [] },
            type: "newer-loaded",
          });

          const expected = notices.flatMap((item, index) => {
            const known = later[index] ?? first[index];
            const asks = item.event !== "session_done" && item.age < BOT_EVENT_WAITING_MS;
            const atArtifact =
              known?.reviewArtifactId != null &&
              (item.artifactId === null || item.artifactId === known.reviewArtifactId);
            const atQuestion =
              item.clarificationId === null ||
              Boolean(known?.pendingClarificationIds.includes(item.clarificationId));
            const stillThere =
              !known ||
              item.event === "run_failed" ||
              (atArtifact && (item.event === "review_ready" || atQuestion));
            return asks && stillThere ? [index] : [];
          });

          const input = {
            cards: state.cards,
            closed: false,
            now: NOW,
            rows: buildBotThreadRows(state),
            sessions: state.sessionStates,
          };
          const waiting = botWaitingItems(input);
          expect(waiting.map(({ label }) => label.split("#")[1])).toEqual(
            expected.map((index) => String(index + 1)),
          );
          expect([...botOpenEventKeys(input)]).toEqual(waiting.map(({ key }) => key));
          expect(botOpenEventSessionIds(input)).toEqual(
            expected
              .filter((index) => notices[index]!.event !== "run_failed")
              .map((index) => SESSIONS[index]),
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
