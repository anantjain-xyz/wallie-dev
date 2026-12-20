import { describe, expect, it } from "vitest";

import type { BotSettingsPayload, BotUsageWindow } from "./bot-settings-contracts";
import {
  BOT_INSTRUCTIONS_COUNTER_FROM,
  botInstructionsCounter,
  botInstructionsProblemCopy,
  botSettingsDirty,
  botSettingsReducer,
  botUsageCell,
  botUsageRepliesSummary,
  botUsageWindowCoverage,
  formatBotCost,
  formatBotTokens,
  initialBotSettingsState,
  type BotSettingsState,
} from "./bot-settings-state";

const axis = (sum: number | null, recordedCalls: number, notRecordedCalls: number) => ({
  sum,
  recordedCalls,
  notRecordedCalls,
});
const window = (name: BotUsageWindow["window"]): BotUsageWindow => ({
  window: name,
  since: "2026-12-19T10:00:00.000Z",
  turns: { finished: 0, succeeded: 0, failed: 0, canceled: 0 },
  modelCalls: 0,
  inputTokens: axis(null, 0, 0),
  outputTokens: axis(null, 0, 0),
  costUsd: axis(null, 0, 0),
});
const payload = (instructions: string, revision: number): BotSettingsPayload => ({
  instructions,
  instructionsRevision: revision,
  usage: {
    asOf: "2026-12-20T10:00:00.000Z",
    windows: [window("24h"), window("7d"), window("30d")],
    activeTurns: 0,
    latestAnswer: null,
  },
  spend: {
    asOf: "2026-12-20T10:00:00.000Z",
    since: "2026-12-19T10:00:00.000Z",
    limits: { dailyLimitUsd: null, dailyModelCalls: 2000, defaultDailyModelCalls: 2000 },
    bots: 0,
    modelCalls: 0,
    inputTokens: axis(null, 0, 0),
    outputTokens: axis(null, 0, 0),
    costUsd: axis(null, 0, 0),
    spendLimitReached: false,
    callLimitReached: false,
    spendRetryAt: null,
    callsRetryAt: null,
  },
});
const loaded = (instructions = "Be brief.", revision = 1) =>
  botSettingsReducer(initialBotSettingsState, {
    type: "loaded",
    payload: payload(instructions, revision),
  });

describe("bot settings state", () => {
  it("loads the stored text into the draft and is clean", () => {
    const state = loaded();
    expect(state.spend).toMatchObject({ modelCalls: 0, limits: { dailyLimitUsd: null } });
    expect(state).toMatchObject({ load: "ready", draft: "Be brief.", saved: { revision: 1 } });
    expect(botSettingsDirty(state)).toBe(false);
  });

  it("is dirty only when saving would change the stored text", () => {
    const edit = (state: BotSettingsState, text: string) =>
      botSettingsReducer(state, { type: "edited", text });
    expect(botSettingsDirty(edit(loaded(), "  Be brief.\r\n"))).toBe(false);
    expect(botSettingsDirty(edit(loaded(), "Be briefer."))).toBe(true);
    expect(botSettingsDirty(edit(loaded(""), " \n"))).toBe(false);
  });

  it("cancels back to the stored text", () => {
    let state = botSettingsReducer(loaded(), { type: "edited", text: "Other" });
    state = botSettingsReducer(state, { type: "cancelled" });
    expect(state.draft).toBe("Be brief.");
  });

  it("saves: stores the answer, says so until the next edit", () => {
    let state = botSettingsReducer(loaded(), { type: "edited", text: " New " });
    state = botSettingsReducer(state, { type: "save-started" });
    expect(state.saving).toBe(true);
    state = botSettingsReducer(state, {
      type: "save-succeeded",
      saved: { instructions: "New", instructionsRevision: 2 },
    });
    expect(state).toMatchObject({
      saving: false,
      justSaved: true,
      draft: "New",
      saved: { revision: 2 },
    });
    state = botSettingsReducer(state, { type: "edited", text: "Newer" });
    expect(state.justSaved).toBe(false);
  });

  it("keeps the draft through a failed save and a reload of the same revision", () => {
    let state = botSettingsReducer(loaded(), { type: "edited", text: "Mine" });
    state = botSettingsReducer(state, { type: "save-failed", error: "network" });
    expect(state).toMatchObject({ draft: "Mine", saveError: "network" });
    const base = state.saved;
    state = botSettingsReducer(state, {
      type: "loaded",
      payload: payload(base?.instructions ?? "", base?.revision ?? 0),
    });
    expect(state).toMatchObject({ draft: "Mine", saved: base, saveError: "network" });
  });

  it("keeps a draft tied to the revision it was written from when a reload finds newer text", () => {
    // Reopening reloads in the background while the old text is editable.
    let state = botSettingsReducer(loaded(), { type: "load-started" });
    const base = state.saved;
    state = botSettingsReducer(state, { type: "edited", text: "Mine" });
    state = botSettingsReducer(state, {
      type: "loaded",
      payload: payload("Theirs", (base?.revision ?? 0) + 1),
    });
    // Saving would send the old revision, which the server refuses as stale.
    expect(state).toMatchObject({ draft: "Mine", saved: base, saveError: "stale", load: "ready" });
    // Editing on does not move the draft to the newer revision either.
    state = botSettingsReducer(state, { type: "edited", text: "Mine too" });
    expect(state).toMatchObject({ saved: base, saveError: null });
    // Load saved version takes the stored text and its revision.
    state = botSettingsReducer(state, { type: "save-failed", error: "stale" });
    state = botSettingsReducer(state, {
      type: "loaded",
      payload: payload("Theirs", (base?.revision ?? 0) + 1),
    });
    expect(state).toMatchObject({
      draft: "Theirs",
      saved: { instructions: "Theirs", revision: (base?.revision ?? 0) + 1 },
      saveError: null,
    });
  });

  it("a failed reload keeps what was loaded", () => {
    let state = botSettingsReducer(loaded(), { type: "load-started" });
    state = botSettingsReducer(state, { type: "load-failed", error: "network" });
    expect(state.load).toBe("ready");
    const first = botSettingsReducer(initialBotSettingsState, {
      type: "load-failed",
      error: "server",
    });
    expect(first.load).toBe("failed");
  });

  it("shows the counter from 80% of the limit and how far over it is", () => {
    expect(botInstructionsCounter("a".repeat(BOT_INSTRUCTIONS_COUNTER_FROM - 1))).toBeNull();
    expect(botInstructionsCounter("a".repeat(BOT_INSTRUCTIONS_COUNTER_FROM))).toEqual({
      length: 16_000,
      over: 0,
      text: "16,000 / 20,000",
    });
    expect(botInstructionsCounter("😀".repeat(20_003))?.over).toBe(3);
    expect(botInstructionsProblemCopy("too_long", "a".repeat(20_001))).toBe(
      "Shorten the instructions by 1 character.",
    );
  });
});

describe("bot usage formatting", () => {
  it("never shows an unknown figure as zero, and says what a sum covers", () => {
    expect(botUsageCell(axis(null, 0, 0), formatBotTokens)).toEqual({ value: "—", coverage: null });
    expect(botUsageCell(axis(null, 0, 2), formatBotTokens)).toEqual({
      value: "Not recorded",
      coverage: "None of 2 model calls recorded it",
    });
    expect(botUsageCell(axis(1234, 3, 0), formatBotTokens)).toEqual({
      value: "1,234",
      coverage: null,
    });
    expect(botUsageCell(axis(0, 1, 1), formatBotTokens)).toEqual({
      value: "0",
      coverage: "From 1 of 2 model calls; 1 not recorded",
    });
  });

  it("states one coverage line for a window when every figure covers the same model calls", () => {
    const same = {
      ...window("24h"),
      inputTokens: axis(10, 2, 1),
      outputTokens: axis(5, 2, 1),
      costUsd: axis(0.01, 2, 1),
    };
    expect(botUsageWindowCoverage(same)).toBe("From 2 of 3 model calls; 1 not recorded");
    expect(botUsageWindowCoverage({ ...same, costUsd: axis(null, 0, 3) })).toBeNull();
    expect(botUsageWindowCoverage(window("7d"))).toBeNull();
  });

  it("formats cost without rounding a fraction of a cent to zero", () => {
    expect(formatBotCost(0)).toBe("$0.00");
    expect(formatBotCost(0.0007104)).toBe("$0.00071");
    expect(formatBotCost(0.01)).toBe("$0.01");
    expect(formatBotCost(0.5)).toBe("$0.50");
    expect(formatBotCost(0.0147)).toBe("$0.0147");
    expect(formatBotCost(0.01578)).toBe("$0.0158");
    expect(formatBotCost(1.5)).toBe("$1.50");
    expect(formatBotCost(1234.567)).toBe("$1,234.57");
  });

  it("summarizes replies by outcome", () => {
    expect(botUsageRepliesSummary({ finished: 0, succeeded: 0, failed: 0, canceled: 0 })).toBe(
      "No replies",
    );
    expect(botUsageRepliesSummary({ finished: 1, succeeded: 1, failed: 0, canceled: 0 })).toBe(
      "1 reply: 1 answered",
    );
    expect(botUsageRepliesSummary({ finished: 5, succeeded: 3, failed: 1, canceled: 1 })).toBe(
      "5 replies: 3 answered, 1 failed, 1 stopped",
    );
  });
});
