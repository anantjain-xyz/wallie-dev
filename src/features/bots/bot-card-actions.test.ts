// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  botCardOutcomeStore,
  botCardResolutionPath,
  confirmBotCardOnce,
  performBotCardAction,
  recordBotCardResolution,
} from "./bot-card-actions";
import {
  TEST_ANSWER,
  TEST_FEEDBACK,
  TEST_PROMPT,
  testCard,
  testNewSessionCard,
} from "./bot-card.fixtures";

const sessionId = testCard("approve").session.id;
const workspaceId = testCard("approve").session.workspaceId;
const phaseResult = (overrides: Record<string, unknown> = {}) => ({
  id: sessionId,
  archivedAt: null,
  artifactVersion: 2,
  currentArtifactId: null,
  currentStage: { id: "next", slug: "build", name: "Build", position: 2, description: "" },
  currentStageId: "next",
  currentStageSlug: "build",
  phaseStatus: "in_progress",
  rejectionCount: 0,
  updatedAt: "2026-12-19T10:01:00.000Z",
  ...overrides,
});

const fetchMock = vi.fn();
const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const latestRun = vi.fn();
const deps = { latestRun };

function sent() {
  return fetchMock.mock.calls.map((call) => {
    const [url, init] = call as [string, RequestInit | undefined];
    return {
      url,
      method: init?.method,
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    };
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  latestRun.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("performBotCardAction", () => {
  it("approves through the phase-action route with the card's review identities", async () => {
    fetchMock.mockReturnValueOnce(json(200, phaseResult()));
    const card = testCard("approve");
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
    expect(sent()).toEqual([
      {
        url: `/api/sessions/${sessionId}/phase-action`,
        method: "POST",
        body: {
          action: "approve",
          artifactId: card.expected.artifactId,
          expectedReviewRevision: 4,
          stageId: card.expected.stageId,
          version: 2,
        },
      },
    ]);
  });

  it("maps a stale approval to its route's code", async () => {
    fetchMock.mockReturnValueOnce(json(409, { code: "stale_version", error: "Stale." }));
    await expect(performBotCardAction(testCard("approve"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "stale_version",
    });
    fetchMock.mockReturnValueOnce(
      json(409, { code: "invalid_state", reason: "unanswered_clarification" }),
    );
    await expect(performBotCardAction(testCard("approve"), deps)).resolves.toMatchObject({
      resultCode: "unanswered_clarification",
    });
  });

  it("reports an answer it cannot read as unconfirmed, and never sends twice", async () => {
    fetchMock.mockReturnValueOnce(json(200, { ok: true }));
    await expect(performBotCardAction(testCard("approve"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
    fetchMock.mockReturnValueOnce(json(502, {}));
    await expect(performBotCardAction(testCard("approve"), deps)).resolves.toMatchObject({
      resultCode: "unconfirmed",
    });
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(performBotCardAction(testCard("approve"), deps)).resolves.toMatchObject({
      resultCode: "unconfirmed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("treats an approval answer that left the stage under review as unconfirmed", async () => {
    const card = testCard("approve");
    fetchMock.mockReturnValueOnce(
      json(
        200,
        phaseResult({ currentStageId: card.expected.stageId, phaseStatus: "awaiting_review" }),
      ),
    );
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({
      resultCode: "unconfirmed",
    });
  });

  it("retries only while the failed run is still the session's latest", async () => {
    const card = testCard("retry");
    latestRun.mockResolvedValueOnce({ id: card.expected.runId, status: "error" });
    fetchMock.mockReturnValueOnce(json(200, { created: true, run: { id: "new" } }));
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
    expect(latestRun).toHaveBeenCalledWith(sessionId);
    expect(sent()).toEqual([
      {
        url: `/api/agent-runs/${card.expected.runId}/retry`,
        method: "POST",
        body: { workspaceId },
      },
    ]);

    latestRun.mockResolvedValueOnce({ id: "newer", status: "succeeded" });
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "stale",
    });
    latestRun.mockRejectedValueOnce(new Error("rls"));
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({
      resultCode: "check_failed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    latestRun.mockResolvedValueOnce({ id: card.expected.runId, status: "canceled" });
    fetchMock.mockReturnValueOnce(json(200, { created: false, run: { id: "active" } }));
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({
      resultCode: "run_active",
    });
  });

  it("stops a generating session through the session route with the card's request id", async () => {
    const card = testCard("cancel");
    fetchMock.mockReturnValueOnce(json(200, phaseResult({ phaseStatus: "rejected" })));
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({ outcome: "confirmed" });
    expect(sent()).toEqual([
      {
        url: `/api/sessions/${sessionId}/cancel`,
        method: "POST",
        body: { expectedRunId: card.expected.runId, requestId: card.requestId },
      },
    ]);
  });

  it("stops a re-run queued after a rejection through the run route", async () => {
    const card = testCard("cancel", { expected: { cancelVia: "run" } });
    const runId = card.expected.runId!;
    fetchMock.mockReturnValueOnce(json(200, { canceled: true, run: { id: runId } }));
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({ outcome: "confirmed" });
    expect(sent()).toEqual([
      { url: `/api/agent-runs/${runId}/cancel`, method: "POST", body: { workspaceId } },
    ]);
    fetchMock.mockReturnValueOnce(json(200, { canceled: false, run: { id: runId } }));
    await expect(performBotCardAction(card, deps)).resolves.toMatchObject({
      resultCode: "already_finished",
    });
  });

  it("archives and unarchives with the existing client helpers", async () => {
    fetchMock.mockReturnValueOnce(
      json(200, {
        id: sessionId,
        archivedAt: "2026-12-19T10:02:00.000Z",
        phaseStatus: "rejected",
        updatedAt: "2026-12-19T10:02:00.000Z",
      }),
    );
    await expect(performBotCardAction(testCard("archive"), deps)).resolves.toMatchObject({
      outcome: "confirmed",
    });
    const unarchive = testCard("unarchive");
    fetchMock.mockReturnValueOnce(
      json(200, {
        id: sessionId,
        archivedAt: null,
        phaseStatus: "rejected",
        updatedAt: "2026-12-19T10:03:00.000Z",
      }),
    );
    await expect(performBotCardAction(unarchive, deps)).resolves.toMatchObject({
      outcome: "confirmed",
    });
    expect(sent()).toEqual([
      { url: `/api/sessions/${sessionId}/archive`, method: "POST", body: undefined },
      {
        url: `/api/sessions/${sessionId}/archive`,
        method: "DELETE",
        body: { expectedArchivedAt: unarchive.expected.archivedAt },
      },
    ]);
  });

  it("fails an unarchive whose archive time no longer matches", async () => {
    // The route answers 200 and leaves the session archived.
    fetchMock.mockReturnValueOnce(
      json(200, {
        id: sessionId,
        archivedAt: "2026-12-19T09:00:00.000Z",
        phaseStatus: "rejected",
        updatedAt: "2026-12-19T09:00:00.000Z",
      }),
    );
    await expect(performBotCardAction(testCard("unarchive"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "stale",
    });
  });
});

describe("recordBotCardResolution", () => {
  const botId = "b0730000-0000-4000-8000-0000000000e1";
  const messageId = "b0730000-0000-4000-8000-0000000000e2";

  it("posts the outcome and returns the stored notice", async () => {
    const message = { id: "n", view: "card_resolution" };
    fetchMock.mockReturnValueOnce(json(200, { message }));
    await expect(recordBotCardResolution(botId, messageId, "failed", "stale")).resolves.toEqual({
      ok: true,
      message,
    });
    expect(sent()).toEqual([
      {
        url: botCardResolutionPath(botId, messageId),
        method: "POST",
        body: { outcome: "failed", resultCode: "stale" },
      },
    ]);
  });

  it.each([
    [409, { code: "already_resolved" }, "conflict"],
    [404, { code: "not_found" }, "unavailable"],
    [409, { code: "archived" }, "unavailable"],
    [429, {}, "retryable"],
    [500, { code: "server" }, "retryable"],
  ])("maps %i %o to %s", async (status, body, error) => {
    fetchMock.mockReturnValueOnce(json(status, body));
    await expect(recordBotCardResolution(botId, messageId, "dismissed", null)).resolves.toEqual({
      ok: false,
      error,
    });
  });

  it("treats a network failure as retryable", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(recordBotCardResolution(botId, messageId, "confirmed", null)).resolves.toEqual({
      ok: false,
      error: "retryable",
    });
  });
});

describe("confirmBotCardOnce", () => {
  it("sends the action once, and reports a started card with no outcome as unconfirmed", async () => {
    const card = testCard("archive");
    fetchMock.mockReturnValueOnce(
      json(200, {
        id: sessionId,
        archivedAt: "2026-12-19T10:02:00.000Z",
        phaseStatus: "rejected",
        updatedAt: "2026-12-19T10:02:00.000Z",
      }),
    );

    await expect(confirmBotCardOnce("m", card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(botCardOutcomeStore.started("m")).toBe(true);

    // A reload before the outcome was stored: the mark is all this browser knows.
    await expect(confirmBotCardOnce("m", card, deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not treat a stored outcome as a started action", () => {
    botCardOutcomeStore.start("m");
    expect(botCardOutcomeStore.read("m")).toBeNull();
    botCardOutcomeStore.write("m", { outcome: "confirmed", resultCode: null });
    expect(botCardOutcomeStore.started("m")).toBe(false);
    botCardOutcomeStore.clear("m");
    expect(botCardOutcomeStore.started("m")).toBe(false);
  });
});

describe("botCardOutcomeStore", () => {
  it("keeps an outcome until it is recorded and ignores junk", () => {
    botCardOutcomeStore.write("m", { outcome: "confirmed", resultCode: null });
    expect(botCardOutcomeStore.read("m")).toEqual({ outcome: "confirmed", resultCode: null });
    botCardOutcomeStore.clear("m");
    expect(botCardOutcomeStore.read("m")).toBeNull();
    window.localStorage.setItem("wallie.bot-card-outcome:x", '{"outcome":"exploded"}');
    expect(botCardOutcomeStore.read("x")).toBeNull();
    window.localStorage.setItem("wallie.bot-card-outcome:y", "not json");
    expect(botCardOutcomeStore.read("y")).toBeNull();
  });

  it("keeps where the thread stood when the action finished, and drops a bad value", () => {
    const outcome = { outcome: "confirmed" as const, resultCode: null };
    botCardOutcomeStore.write("m", { ...outcome, afterSequence: 41 });
    expect(botCardOutcomeStore.read("m")).toEqual({ ...outcome, afterSequence: 41 });
    window.localStorage.setItem(
      "wallie.bot-card-outcome:z",
      '{"outcome":"confirmed","afterSequence":"41"}',
    );
    expect(botCardOutcomeStore.read("z")).toEqual(outcome);
  });
});

describe("text cards", () => {
  const receipt = {
    feedbackBatchId: "b0730000-0000-4000-8000-0000000000e1",
    revisionJobId: "b0730000-0000-4000-8000-0000000000e2",
    revisionRunId: "b0730000-0000-4000-8000-0000000000e3",
    revisionGeneration: "b0730000-0000-4000-8000-0000000000e2",
  };

  it("requests changes with the exact feedback and the card's request id", async () => {
    const card = testCard("request_changes");
    fetchMock.mockReturnValueOnce(
      json(200, { ...phaseResult({ phaseStatus: "rejected" }), ...receipt }),
    );
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
    expect(sent()).toEqual([
      {
        url: `/api/sessions/${sessionId}/phase-action`,
        method: "POST",
        body: {
          action: "reject",
          artifactId: card.expected.artifactId,
          feedbackSubmission: {
            expectedReviewRevision: 4,
            requestId: card.requestId,
            selectedThreadIds: [],
          },
          feedbackText: TEST_FEEDBACK,
          stageId: card.expected.stageId,
          version: 2,
        },
      },
    ]);
    // Byte for byte: tabs, blank lines, Markdown and markup are sent as shown.
    const body = String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body);
    expect((JSON.parse(body) as { feedbackText: string }).feedbackText).toBe(TEST_FEEDBACK);
  });

  it("accepts the 202 receipt of feedback still being reconciled", async () => {
    fetchMock.mockReturnValueOnce(json(202, { ...receipt, reconciliationRequired: true }));
    await expect(performBotCardAction(testCard("request_changes"), deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
  });

  it.each([
    ["a phase result without a feedback receipt", () => json(200, phaseResult())],
    [
      "a receipt for another session",
      () => json(200, { ...phaseResult({ id: "other" }), ...receipt }),
    ],
    [
      "a mismatched revision generation",
      () => json(200, { ...phaseResult(), ...receipt, revisionGeneration: "x" }),
    ],
    ["a lost answer", () => Promise.reject(new TypeError("offline"))],
  ])("reports %s as unconfirmed", async (_label, reply) => {
    fetchMock.mockImplementationOnce(reply);
    await expect(performBotCardAction(testCard("request_changes"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps a request-changes refusal to the route's reason or code", async () => {
    fetchMock.mockReturnValueOnce(json(409, { code: "stale_version", error: "Stale." }));
    await expect(performBotCardAction(testCard("request_changes"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "stale_version",
    });
    fetchMock.mockReturnValueOnce(json(409, { code: "mutation_conflict", error: "Conflict." }));
    await expect(performBotCardAction(testCard("request_changes"), deps)).resolves.toMatchObject({
      resultCode: "mutation_conflict",
    });
  });

  it("answers the clarification with the exact answer and the card's identities", async () => {
    const card = testCard("answer_clarification");
    fetchMock.mockReturnValueOnce(
      json(200, {
        clarificationId: card.expected.clarificationId,
        feedbackBatchId: null,
        jobId: null,
        runId: null,
        executionExhausted: false,
        replayed: false,
      }),
    );
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
    });
    expect(sent()).toEqual([
      {
        url: `/api/sessions/${sessionId}/specification`,
        method: "POST",
        body: {
          answer: TEST_ANSWER,
          artifactId: card.expected.artifactId,
          artifactVersion: 1,
          clarificationId: card.expected.clarificationId,
          requestId: card.requestId,
          reviewRevision: 3,
        },
      },
    ]);
  });

  it("treats an answer receipt for another clarification as unconfirmed", async () => {
    fetchMock.mockReturnValueOnce(
      json(200, {
        clarificationId: "b0730000-0000-4000-8000-0000000000ff",
        feedbackBatchId: null,
        jobId: null,
        runId: null,
        executionExhausted: false,
        replayed: true,
      }),
    );
    await expect(performBotCardAction(testCard("answer_clarification"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
  });

  it("maps a changed clarification (409 without a code) to stale", async () => {
    fetchMock.mockReturnValueOnce(json(409, { error: "Changed." }));
    await expect(performBotCardAction(testCard("answer_clarification"), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "stale",
    });
  });

  it("starts a session in a factory with its definition digest and returns the new page", async () => {
    const card = testNewSessionCard();
    fetchMock.mockReturnValueOnce(
      json(201, { canonicalUrl: "/w/acme/sessions/41", number: 41, processScheduled: true }),
    );
    await expect(performBotCardAction(card, deps)).resolves.toEqual({
      outcome: "confirmed",
      resultCode: null,
      sessionPath: "/w/acme/sessions/41",
    });
    expect(sent()).toEqual([
      {
        url: "/api/sessions",
        method: "POST",
        body: {
          attachmentIds: [],
          factoryDefinitionDigest: "d".repeat(64),
          factoryId: card.factory.id,
          githubRepositoryId: null,
          linearIssueUrl: null,
          promptMd: TEST_PROMPT,
          requestId: card.requestId,
          title: "CSV export",
          workspaceId,
        },
      },
    ]);
  });

  it("starts a workspace-default session without naming the factory, as the dialog does", async () => {
    const card = testNewSessionCard({
      expected: { scope: "workspace_default", definitionDigest: null },
      factory: { ...testNewSessionCard().factory, isDefault: true },
      input: { title: null, prompt: "Fix it." },
    });
    fetchMock.mockReturnValueOnce(json(201, { canonicalUrl: "/w/acme/sessions/42", number: 42 }));
    await performBotCardAction(card, deps);
    expect(sent()[0]!.body).toEqual({
      attachmentIds: [],
      githubRepositoryId: null,
      linearIssueUrl: null,
      promptMd: "Fix it.",
      requestId: card.requestId,
      title: null,
      workspaceId,
    });
  });

  it.each([
    ["no number", { canonicalUrl: "/w/acme/sessions/41" }],
    ["another workspace's page", { canonicalUrl: "/w/other/sessions/41", number: 41 }],
    ["a page for another number", { canonicalUrl: "/w/acme/sessions/40", number: 41 }],
    ["an off-site link", { canonicalUrl: "https://evil.test/w/acme/sessions/41", number: 41 }],
  ])("reports a creation answer with %s as unconfirmed", async (_label, body) => {
    fetchMock.mockReturnValueOnce(json(201, body));
    await expect(performBotCardAction(testNewSessionCard(), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
  });

  it("maps a changed definition to session_options_changed", async () => {
    fetchMock.mockReturnValueOnce(
      json(409, { code: "session_options_changed", error: "Changed.", setupHref: null }),
    );
    await expect(performBotCardAction(testNewSessionCard(), deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "session_options_changed",
    });
  });

  it("never sends a text card twice from this browser", async () => {
    const card = testNewSessionCard();
    fetchMock.mockReturnValueOnce(json(201, { canonicalUrl: "/w/acme/sessions/41", number: 41 }));
    await confirmBotCardOnce("card-1", card, deps);
    await expect(confirmBotCardOnce("card-1", card, deps)).resolves.toEqual({
      outcome: "failed",
      resultCode: "unconfirmed",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a created session's page with its stored outcome until it is recorded", () => {
    botCardOutcomeStore.write("card-2", {
      outcome: "confirmed",
      resultCode: null,
      sessionPath: "/w/acme/sessions/41",
    });
    expect(botCardOutcomeStore.read("card-2")).toEqual({
      outcome: "confirmed",
      resultCode: null,
      sessionPath: "/w/acme/sessions/41",
    });
    window.localStorage.setItem(
      "wallie.bot-card-outcome:card-3",
      JSON.stringify({ outcome: "confirmed", resultCode: null, sessionPath: "https://evil.test/" }),
    );
    expect(botCardOutcomeStore.read("card-3")).toEqual({ outcome: "confirmed", resultCode: null });
  });
});
