// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceBotSpend, WorkspaceBotSpendLimits } from "@/lib/bots/spend-contracts";

import {
  botSpendDraftOf,
  parseBotSpendDraft,
  workspaceBotSpendErrorFromResponse,
  type WorkspaceBotSpendPayload,
} from "./bot-spend-contracts";
import { BotSpendSection, BotSpendSectionView } from "./bot-spend-section";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const limits = (fields: Partial<WorkspaceBotSpendLimits> = {}): WorkspaceBotSpendLimits => ({
  dailyLimitUsd: null,
  dailyModelCalls: 2000,
  defaultDailyModelCalls: 2000,
  bounds: { minDailyLimitUsd: 0.01, maxDailyLimitUsd: 10000, maxDailyModelCalls: 100000 },
  revision: 0,
  updatedAt: null,
  canManage: true,
  ...fields,
});
const axis = (sum: number | null, recordedCalls: number, notRecordedCalls: number) => ({
  sum,
  recordedCalls,
  notRecordedCalls,
});
const spend = (calls: number): WorkspaceBotSpend => ({
  asOf: "2026-12-20T10:00:00.000Z",
  windows: (["24h", "7d", "30d"] as const).map((window) => ({
    window,
    since: "2026-12-19T10:00:00.000Z",
    totals: {
      members: calls ? 2 : 0,
      bots: calls ? 3 : 0,
      modelCalls: calls,
      inputTokens: axis(calls ? 4200 : null, calls, 0),
      outputTokens: axis(calls ? 300 : null, calls, 0),
      costUsd: axis(calls ? 0.42 : null, calls ? calls - 2 : 0, calls ? 2 : 0),
    },
    members: calls
      ? [
          {
            memberId: "b0770000-0000-4000-8000-000000000001",
            name: "Ada Lovelace",
            active: true,
            bots: 2,
            modelCalls: calls - 2,
            inputTokens: axis(4000, calls - 2, 0),
            outputTokens: axis(280, calls - 2, 0),
            costUsd: axis(0.42, calls - 2, 0),
          },
          {
            memberId: "b0770000-0000-4000-8000-000000000002",
            name: null,
            active: false,
            bots: 1,
            modelCalls: 2,
            inputTokens: axis(200, 2, 0),
            outputTokens: axis(20, 2, 0),
            costUsd: axis(null, 0, 2),
          },
        ]
      : [],
    membersHasMore: false,
  })),
});

function renderView(
  payload: WorkspaceBotSpendPayload,
  extra: Partial<Parameters<typeof BotSpendSectionView>[0]> = {},
) {
  const handlers = {
    onDiscard: vi.fn(),
    onDraftChange: vi.fn(),
    onReload: vi.fn(),
    onSave: vi.fn(),
  };
  render(
    <BotSpendSectionView
      draft={botSpendDraftOf(payload.limits)}
      load="ready"
      message={null}
      payload={payload}
      saving={false}
      {...handlers}
      {...extra}
    />,
  );
  return handlers;
}

describe("BotSpendSectionView", () => {
  it("lets an owner or admin edit the limits, says the dollar limit is unset, and shows the spend", () => {
    const handlers = renderView({ limits: limits(), spend: spend(12) });
    const dollars = screen.getByLabelText("Spending limit per member, per 24 hours");
    expect(dollars).toHaveValue("");
    expect(dollars).toHaveAttribute("placeholder", "No limit");
    expect(screen.getByLabelText("Model calls per member, per 24 hours")).toHaveValue("2000");
    expect(screen.getByRole("button", { name: "Save limits" })).toBeDisabled();
    expect(screen.getByText(/can go past the dollar limit by one model call/u)).toBeInTheDocument();
    expect(
      screen.getByText(/Calls without a recorded cost can’t count toward the dollar limit/u),
    ).toBeInTheDocument();
    fireEvent.change(dollars, { target: { value: "5" } });
    expect(handlers.onDraftChange).toHaveBeenCalledWith({
      dailyLimitUsd: "5",
      dailyModelCalls: "2000",
    });

    const table = screen.getByRole("table");
    expect(within(table).getByText("Ada Lovelace")).toBeInTheDocument();
    expect(within(table).getByText("Unnamed member")).toBeInTheDocument();
    expect(within(table).getByText("No longer a member")).toBeInTheDocument();
    expect(within(table).getByText("Not recorded")).toBeInTheDocument();
    expect(within(table).getByText("+2 not recorded")).toBeInTheDocument();
    expect(within(table).getByText("Total, 2 members")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    expect(screen.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
  });

  it("saves a changed draft and offers to discard it", () => {
    const payload = { limits: limits({ dailyLimitUsd: 5 }), spend: spend(0) };
    const handlers = renderView(payload, {
      draft: { dailyLimitUsd: "7.50", dailyModelCalls: "2000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    expect(handlers.onSave).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(handlers.onDiscard).toHaveBeenCalled();
    expect(screen.getByText("No bot used the model in the last 24 hours.")).toBeInTheDocument();
  });

  it("shows a member the limits read-only and no workspace spend", () => {
    renderView({ limits: limits({ dailyLimitUsd: 5, canManage: false }), spend: null });
    expect(
      screen.getByText("Only workspace owners and admins can change these limits."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Spending limit per member, per 24 hours")).toBeDisabled();
    expect(screen.getByLabelText("Spending limit per member, per 24 hours")).toHaveValue("5.00");
    expect(screen.queryByRole("button", { name: "Save limits" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Workspace bot spend")).toBeNull();
  });
});

describe("BotSpendSection", () => {
  it("loads, saves with the revision it read, and reloads after a stale save", async () => {
    let stored = limits();
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        if (body.dailyModelCalls === 999) {
          stored = limits({ dailyLimitUsd: 4, revision: 2 });
          return Response.json({ code: "stale" }, { status: 409 });
        }
        return Response.json({ limits: limits({ dailyLimitUsd: 2.5, revision: 1 }) });
      }
      return Response.json({ limits: stored, spend: spend(0) });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<BotSpendSection workspaceId="b0770000-0000-4000-8000-0000000000aa" />);
    const dollars = await screen.findByLabelText("Spending limit per member, per 24 hours");
    fireEvent.change(dollars, { target: { value: "$2.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await screen.findByText(/Limits saved/u);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({
      dailyLimitUsd: 2.5,
      dailyModelCalls: 2000,
      expectedRevision: 0,
    });
    expect(dollars).toHaveValue("2.50");

    fireEvent.change(screen.getByLabelText("Model calls per member, per 24 hours"), {
      target: { value: "999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await screen.findByText(/someone else changed the limits/u);
    expect(JSON.parse(String(fetcher.mock.calls[2]![1]!.body)).expectedRevision).toBe(1);
    await waitFor(() => expect(dollars).toHaveValue("4.00"));
    expect(screen.getByText(/someone else changed the limits/u)).toBeInTheDocument();

    fireEvent.change(dollars, { target: { value: "0.001" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await waitFor(() => expect(screen.getByText(/in whole cents/u)).toBeInTheDocument());
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});

describe("bot spend form rules", () => {
  it("parses dollars in whole cents, empty as no limit, and model calls in bounds", () => {
    expect(parseBotSpendDraft({ dailyLimitUsd: "", dailyModelCalls: "2000" })).toEqual({
      ok: true,
      dailyLimitUsd: null,
      dailyModelCalls: 2000,
    });
    expect(parseBotSpendDraft({ dailyLimitUsd: " $1,234.5 ", dailyModelCalls: "1,000" })).toEqual({
      ok: true,
      dailyLimitUsd: 1234.5,
      dailyModelCalls: 1000,
    });
    for (const dailyLimitUsd of ["0", "0.001", "10000.01", "abc", "-1", "1e3"])
      expect(parseBotSpendDraft({ dailyLimitUsd, dailyModelCalls: "10" })).toEqual({
        ok: false,
        problem: "limit_usd",
      });
    for (const dailyModelCalls of ["", "0", "100001", "1.5"])
      expect(parseBotSpendDraft({ dailyLimitUsd: "", dailyModelCalls })).toEqual({
        ok: false,
        problem: "model_calls",
      });
  });

  it("reads failures by code first", () => {
    expect(workspaceBotSpendErrorFromResponse(409, { code: "stale" })).toBe("stale");
    expect(workspaceBotSpendErrorFromResponse(429, null)).toBe("rate_limited");
    expect(workspaceBotSpendErrorFromResponse(403, {})).toBe("forbidden");
    expect(workspaceBotSpendErrorFromResponse(502, {})).toBe("server");
  });
});
