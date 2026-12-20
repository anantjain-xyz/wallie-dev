// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BotMemberSpend } from "@/lib/bots/spend-contracts";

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
      modelCalls: 3,
      inputTokens: { sum: 1200, recordedCalls: 2, notRecordedCalls: 1 },
      outputTokens: { sum: 80, recordedCalls: 2, notRecordedCalls: 1 },
      costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 3 },
    },
    {
      window: "7d",
      since: "2026-12-13T10:00:00.000Z",
      turns: { finished: 0, succeeded: 0, failed: 0, canceled: 0 },
      modelCalls: 0,
      inputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
      outputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
      costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
    },
  ],
  activeTurns: 1,
  latestAnswer: { at: "2026-12-20T09:00:00.000Z", model: "vendor/small-model" },
};

const axis = (sum: number | null, recordedCalls: number, notRecordedCalls: number) => ({
  sum,
  recordedCalls,
  notRecordedCalls,
});
const spend: BotMemberSpend = {
  asOf: "2026-12-20T10:00:00.000Z",
  since: "2026-12-19T10:00:00.000Z",
  limits: { dailyLimitUsd: 5, dailyModelCalls: 2000, defaultDailyModelCalls: 2000 },
  bots: 2,
  modelCalls: 40,
  inputTokens: axis(5000, 40, 0),
  outputTokens: axis(800, 40, 0),
  costUsd: axis(1.25, 38, 2),
  spendLimitReached: false,
  callLimitReached: false,
  spendRetryAt: null,
  callsRetryAt: null,
};

const ready = (instructions = "Be brief.", memberSpend: BotMemberSpend = spend) =>
  botSettingsReducer(initialBotSettingsState, {
    type: "loaded",
    payload: { instructions, instructionsRevision: 1, usage, spend: memberSpend },
  });

function renderPanel(state: BotSettingsState, archived = false) {
  const handlers = {
    onCancel: vi.fn(),
    onChange: vi.fn(),
    onReload: vi.fn(),
    onSave: vi.fn(),
  };
  const props = { archived, botName: "Wallie", state, ...handlers };
  render(
    <>
      <BotSettingsPanel {...props} part="instructions" />
      <BotSettingsPanel {...props} part="usage" />
    </>,
  );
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

  it("shows loading and a load failure with a way to try again, on both tabs", () => {
    renderPanel(initialBotSettingsState);
    expect(screen.getAllByRole("status").map((node) => node.textContent)).toEqual([
      "Loading instructions…",
      "Loading usage…",
    ]);
    cleanup();
    const handlers = renderPanel(
      botSettingsReducer(initialBotSettingsState, { type: "load-failed", error: "network" }),
    );
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(/Check your connection/u);
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    expect(handlers.onReload).toHaveBeenCalled();
  });

  it("shows only its own part", () => {
    render(
      <BotSettingsPanel
        archived={false}
        botName="Wallie"
        onCancel={vi.fn()}
        onChange={vi.fn()}
        onReload={vi.fn()}
        onSave={vi.fn()}
        part="usage"
        state={ready()}
      />,
    );
    expect(screen.queryByRole("textbox", { name: "Instructions" })).toBeNull();
    expect(document.querySelector("[data-bot-usage]")).not.toBeNull();
  });

  it("shows usage with what each figure covers and never a made-up zero", () => {
    renderPanel(ready());
    const day = document.querySelector('[data-bot-usage-window="24h"]') as HTMLElement;
    expect(within(day).getByText("3 replies: 2 answered, 1 failed")).toBeInTheDocument();
    expect(within(day).getByText("1,200")).toBeInTheDocument();
    // Tokens share one coverage line; cost, recorded by none, says so itself.
    expect(within(day).getByText("3 model calls")).toBeInTheDocument();
    expect(within(day).getAllByText("From 2 of 3 model calls; 1 not recorded")).toHaveLength(2);
    expect(within(day).getByText("None of 3 model calls recorded it")).toBeInTheDocument();
    expect(within(day).getByText("Not recorded")).toBeInTheDocument();
    expect(within(day).queryByText("$0.00")).toBeNull();
    const week = document.querySelector('[data-bot-usage-window="7d"]') as HTMLElement;
    expect(within(week).getByText("No replies")).toBeInTheDocument();
    expect(screen.getByText("vendor/small-model")).toBeInTheDocument();
    expect(screen.getByText(/1 reply, not counted until it finishes/u)).toBeInTheDocument();
    expect(
      screen.getByText(/including calls of an attempt that lost its lease/u),
    ).toBeInTheDocument();
    expect(screen.getByText(/can’t count toward a dollar limit/u)).toBeInTheDocument();
  });

  it("shows the member's own spend against the limits, across all their bots", () => {
    renderPanel(ready());
    const allowance = document.querySelector("[data-bot-spend-allowance]") as HTMLElement;
    expect(allowance).toHaveAttribute("data-bot-spend-allowance", "under");
    expect(within(allowance).getByText("Your last 24 hours, all your bots")).toBeInTheDocument();
    expect(within(allowance).getByText("$1.25 of $5.00")).toBeInTheDocument();
    expect(within(allowance).getByText("40 of 2,000")).toBeInTheDocument();
    expect(
      within(allowance).getByText(/2 model calls didn’t report their cost/u),
    ).toBeInTheDocument();
  });

  it("says when no dollar limit is set and keeps the call cap", () => {
    renderPanel(ready("Be brief.", { ...spend, limits: { ...spend.limits, dailyLimitUsd: null } }));
    const allowance = document.querySelector("[data-bot-spend-allowance]") as HTMLElement;
    expect(allowance).toHaveAttribute("data-bot-spend-allowance", "no-limit");
    expect(within(allowance).getByText(/No limit set/u)).toBeInTheDocument();
    expect(within(allowance).getByText("40 of 2,000")).toBeInTheDocument();
  });

  it("says when a limit is near or reached, and when the bots can reply again", () => {
    renderPanel(ready("Be brief.", { ...spend, costUsd: axis(4.2, 40, 0) }));
    expect(document.querySelector("[data-bot-spend-allowance]")).toHaveAttribute(
      "data-bot-spend-allowance",
      "near",
    );
    expect(screen.getByText("Near the limit.")).toBeInTheDocument();
    cleanup();
    renderPanel(
      ready("Be brief.", {
        ...spend,
        modelCalls: 2000,
        callLimitReached: true,
        callsRetryAt: "2026-12-20T15:00:00.000Z",
      }),
    );
    const calls = document.querySelector('[data-bot-spend-row="reached"]') as HTMLElement;
    expect(within(calls).getByText(/Limit reached/u)).toBeInTheDocument();
    expect(calls.querySelector('time[datetime="2026-12-20T15:00:00.000Z"]')).not.toBeNull();
  });
});
