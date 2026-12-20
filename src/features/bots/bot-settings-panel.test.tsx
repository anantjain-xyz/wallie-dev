// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BotUsageSummary } from "./bot-settings-contracts";
import { BotSettingsPanel } from "./bot-settings-panel";
import {
  botSettingsReducer,
  initialBotSettingsState,
  type BotSettingsState,
} from "./bot-settings-state";

afterEach(cleanup);

const usage: BotUsageSummary = {
  asOf: "2026-12-20T10:00:00.000Z",
  windows: [
    {
      window: "24h",
      since: "2026-12-19T10:00:00.000Z",
      turns: { finished: 3, succeeded: 2, failed: 1, canceled: 0 },
      inputTokens: { sum: 1200, recordedTurns: 2, notRecordedTurns: 1 },
      outputTokens: { sum: 80, recordedTurns: 2, notRecordedTurns: 1 },
      costUsd: { sum: null, recordedTurns: 0, notRecordedTurns: 3 },
    },
    {
      window: "7d",
      since: "2026-12-13T10:00:00.000Z",
      turns: { finished: 0, succeeded: 0, failed: 0, canceled: 0 },
      inputTokens: { sum: null, recordedTurns: 0, notRecordedTurns: 0 },
      outputTokens: { sum: null, recordedTurns: 0, notRecordedTurns: 0 },
      costUsd: { sum: null, recordedTurns: 0, notRecordedTurns: 0 },
    },
  ],
  activeTurns: 1,
  latestAnswer: { at: "2026-12-20T09:00:00.000Z", model: "vendor/small-model" },
};

const ready = (instructions = "Be brief.") =>
  botSettingsReducer(initialBotSettingsState, {
    type: "loaded",
    payload: { instructions, instructionsRevision: 1, usage },
  });

function renderPanel(state: BotSettingsState, archived = false) {
  const handlers = {
    onCancel: vi.fn(),
    onChange: vi.fn(),
    onReload: vi.fn(),
    onSave: vi.fn(),
  };
  render(<BotSettingsPanel archived={archived} botName="Wallie" state={state} {...handlers} />);
  return handlers;
}

describe("BotSettingsPanel", () => {
  it("explains what instructions do and can't do", () => {
    renderPanel(ready());
    const box = screen.getByRole("textbox", { name: "Instructions" });
    expect(box).toHaveValue("Be brief.");
    expect(box).toHaveAccessibleDescription(/apply from your next message/u);
    expect(box).toHaveAccessibleDescription(/can’t give Wallie more access/u);
  });

  it("does not save a clean form and saves an edited one", () => {
    const clean = renderPanel(ready());
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("textbox", { name: "Instructions" }).closest("form")!);
    expect(clean.onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    cleanup();
    const edited = renderPanel(botSettingsReducer(ready(), { type: "edited", text: "Be kind." }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(edited.onCancel).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(edited.onSave).toHaveBeenCalled();
  });

  it("refuses text over the limit and shows the counter", () => {
    const handlers = renderPanel(
      botSettingsReducer(ready(), { type: "edited", text: "a".repeat(20_002) }),
    );
    expect(screen.getByText("20,002 / 20,000")).toBeInTheDocument();
    expect(screen.getByText("Shorten the instructions by 2 characters.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Instructions" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(handlers.onSave).not.toHaveBeenCalled();
  });

  it("refuses control characters", () => {
    renderPanel(botSettingsReducer(ready(), { type: "edited", text: "a\u0007b" }));
    expect(screen.getByText(/hidden control characters/u)).toBeInTheDocument();
  });

  it("shows saving, saved and error states", () => {
    let state = botSettingsReducer(ready(), { type: "edited", text: "New" });
    state = botSettingsReducer(state, { type: "save-started" });
    renderPanel(state);
    expect(screen.getByRole("textbox", { name: "Instructions" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Saving/u })).toBeDisabled();
    cleanup();
    renderPanel(
      botSettingsReducer(state, {
        type: "save-succeeded",
        saved: { instructions: "New", instructionsRevision: 2 },
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Saved. Wallie uses these from your next message.",
    );
    cleanup();
    const stale = renderPanel(botSettingsReducer(state, { type: "save-failed", error: "stale" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/changed in another tab/u);
    fireEvent.click(screen.getByRole("button", { name: "Load saved version" }));
    expect(stale.onReload).toHaveBeenCalled();
  });

  it("is read-only for an archived bot", () => {
    renderPanel(ready(), true);
    expect(screen.getByRole("textbox", { name: "Instructions" })).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText(/archived, so its instructions can’t change/u)).toBeInTheDocument();
  });

  it("shows loading and a load failure with a way to try again", () => {
    renderPanel(initialBotSettingsState);
    expect(screen.getByRole("status")).toHaveTextContent("Loading settings…");
    cleanup();
    const handlers = renderPanel(
      botSettingsReducer(initialBotSettingsState, { type: "load-failed", error: "network" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/Check your connection/u);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(handlers.onReload).toHaveBeenCalled();
  });

  it("shows usage with what each figure covers and never a made-up zero", () => {
    renderPanel(ready());
    const day = document.querySelector('[data-bot-usage-window="24h"]') as HTMLElement;
    expect(within(day).getByText("3 replies: 2 answered, 1 failed")).toBeInTheDocument();
    expect(within(day).getByText("1,200")).toBeInTheDocument();
    // Tokens share one coverage line; cost, recorded by none, says so itself.
    expect(within(day).getAllByText("From 2 of 3 replies; 1 not recorded")).toHaveLength(2);
    expect(within(day).getByText("None of 3 replies recorded it")).toBeInTheDocument();
    expect(within(day).getByText("Not recorded")).toBeInTheDocument();
    expect(within(day).queryByText("$0.00")).toBeNull();
    const week = document.querySelector('[data-bot-usage-window="7d"]') as HTMLElement;
    expect(within(week).getByText("No replies")).toBeInTheDocument();
    expect(screen.getByText("vendor/small-model")).toBeInTheDocument();
    expect(screen.getByText(/1 reply, not counted until it finishes/u)).toBeInTheDocument();
    expect(screen.getByText(/lost its lease/u)).toBeInTheDocument();
  });
});
