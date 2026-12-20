// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  botThreadSummaryApiPath,
  botThreadSummaryErrorFromResponse,
  type BotThreadSummaryView,
} from "./bot-summary-contracts";
import { BotSummaryPanel } from "./bot-summary-panel";
import { BotSummarySection } from "./bot-summary-section";
import {
  botThreadSummaryReducer,
  initialBotThreadSummaryState,
  type BotThreadSummaryAction,
  type BotThreadSummaryState,
} from "./bot-summary-state";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const summary: BotThreadSummaryView = {
  text: "- Asked about #12 <b>Fix</b> the **flaky** test.\n- Prefers short answers.",
  coversThroughSequence: 24,
  coversThroughAt: "2026-12-18T09:00:00.000Z",
  writtenAt: "2026-12-19T10:00:00.000Z",
};
const reduce = (...actions: BotThreadSummaryAction[]) =>
  actions.reduce(botThreadSummaryReducer, initialBotThreadSummaryState);

function renderPanel(
  state: BotThreadSummaryState,
  handlers: Partial<Record<string, () => void>> = {},
) {
  const props = {
    onAskClear: vi.fn(),
    onCancelClear: vi.fn(),
    onConfirmClear: vi.fn(),
    onReload: vi.fn(),
    ...handlers,
  };
  render(
    <BotSummaryPanel
      botName="Research"
      initialNow="2026-12-19T16:00:00.000Z"
      state={state}
      {...props}
    />,
  );
  return props;
}

describe("bot summary state", () => {
  it("loads, asks before clearing, clears and says so until a new summary arrives", () => {
    const loaded = reduce({ type: "loaded", payload: { summary } });
    expect(loaded).toMatchObject({ load: "loaded", summary, clear: { phase: "idle" } });
    const asked = botThreadSummaryReducer(loaded, { type: "clear-asked" });
    expect(asked.clear).toEqual({ phase: "confirming" });
    expect(botThreadSummaryReducer(asked, { type: "clear-cancelled" }).clear).toEqual({
      phase: "idle",
    });
    const clearing = botThreadSummaryReducer(asked, { type: "clear-started" });
    expect(botThreadSummaryReducer(clearing, { type: "clear-cancelled" })).toBe(clearing);
    const cleared = botThreadSummaryReducer(clearing, { type: "clear-succeeded" });
    expect(cleared).toMatchObject({ summary: null, clear: { phase: "cleared" } });
    // A reload that still finds no summary keeps "cleared"; a new one replaces it.
    expect(
      botThreadSummaryReducer(cleared, { type: "loaded", payload: { summary: null } }).clear,
    ).toEqual({ phase: "cleared" });
    expect(
      botThreadSummaryReducer(cleared, { type: "loaded", payload: { summary } }).clear,
    ).toEqual({ phase: "idle" });
    expect(
      botThreadSummaryReducer(clearing, { type: "clear-failed", error: "network" }).clear,
    ).toEqual({ phase: "failed", error: "network" });
  });

  it("keeps a loaded summary when a reload fails", () => {
    const loaded = reduce({ type: "loaded", payload: { summary } });
    expect(botThreadSummaryReducer(loaded, { type: "load-failed", error: "network" })).toBe(loaded);
    expect(reduce({ type: "load-failed", error: "network" })).toMatchObject({
      load: "failed",
      loadError: "network",
    });
  });

  it("maps route answers to error codes", () => {
    expect(botThreadSummaryApiPath("b 1")).toBe("/api/bots/b%201/summary");
    expect(botThreadSummaryErrorFromResponse(404, { code: "not_found" })).toBe("not_found");
    expect(botThreadSummaryErrorFromResponse(429, null)).toBe("rate_limited");
    expect(botThreadSummaryErrorFromResponse(500, { code: "network" })).toBe("server");
  });
});

describe("BotSummaryPanel", () => {
  it("shows the summary as plain text with what it covers, in the bot's name", () => {
    renderPanel(reduce({ type: "loaded", payload: { summary } }));
    expect(screen.getByRole("heading", { name: "Conversation summary" })).toBeInTheDocument();
    expect(screen.getByText(/Research keeps a short summary/u)).toBeInTheDocument();
    const text = document.querySelector("[data-bot-summary-text]")!;
    expect(text.textContent).toBe(summary.text);
    expect(text.querySelector("b, strong")).toBeNull();
    expect(document.querySelector("[data-bot-summary-covers]")!.textContent).toMatch(
      /^Covers messages up to .+\. Updated .+\.$/u,
    );
    expect(screen.queryByText(/Wallie/u)).toBeNull();
  });

  it("asks before clearing and says older messages stay", () => {
    const loaded = reduce({ type: "loaded", payload: { summary } });
    const handlers = renderPanel(loaded);
    fireEvent.click(screen.getByRole("button", { name: "Clear the summary" }));
    expect(handlers.onAskClear).toHaveBeenCalled();
    cleanup();
    const confirm = renderPanel(botThreadSummaryReducer(loaded, { type: "clear-asked" }));
    expect(screen.getByText(/Older messages stay in the conversation/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(confirm.onConfirmClear).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(confirm.onCancelClear).toHaveBeenCalled();
  });

  it("shows clearing, cleared, failed, empty and load-failed states", () => {
    const loaded = reduce({ type: "loaded", payload: { summary } });
    renderPanel(botThreadSummaryReducer(loaded, { type: "clear-started" }));
    expect(screen.getByRole("status")).toHaveTextContent("Clearing…");
    cleanup();
    renderPanel(reduce({ type: "loaded", payload: { summary } }, { type: "clear-succeeded" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      /Summary cleared\. Older messages are still in this conversation; Research starts a new summary/u,
    );
    cleanup();
    renderPanel(
      reduce(
        { type: "loaded", payload: { summary } },
        { type: "clear-failed", error: "rate_limited" },
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t clear the summary. Too many requests.",
    );
    expect(
      screen.getByRole("button", { name: "Try clearing the summary again" }),
    ).toBeInTheDocument();
    cleanup();
    renderPanel(reduce({ type: "loaded", payload: { summary: null } }));
    expect(screen.getByText(/No summary yet\. Research writes one/u)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    const failed = renderPanel(reduce({ type: "load-failed", error: "network" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load Research’s summary.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(failed.onReload).toHaveBeenCalled();
  });
});

describe("BotSummarySection", () => {
  it("loads the summary and clears it through the route", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "DELETE" ? Response.json({ status: "cleared" }) : Response.json({ summary }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<BotSummarySection botId="bot-1" botName="Research" />);
    await screen.findByText(/Covers messages up to/u);
    expect(fetchMock).toHaveBeenCalledWith("/api/bots/bot-1/summary", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Clear the summary" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    });
    await waitFor(() => expect(screen.getByText(/Summary cleared/u)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots/bot-1/summary",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
