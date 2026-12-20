// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  botCardOutcomeStore,
  botCardResolutionPath,
  confirmBotCardOnce,
  performBotCardAction,
  recordBotCardResolution,
} from "./bot-card-actions";
import { testCard } from "./bot-card.fixtures";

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
});
