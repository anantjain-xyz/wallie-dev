"use client";

import { useState } from "react";

import {
  botSpendDraftOf,
  botSpendDraftProblemCopy,
  workspaceBotSpendErrorCopy,
  type BotSpendDraft,
  type WorkspaceBotSpendPayload,
} from "@/features/settings/bot-spend-contracts";
import {
  BotSpendSectionView,
  type BotSpendSectionViewProps,
} from "@/features/settings/bot-spend-section";
import type {
  BotSpendAxis,
  WorkspaceBotSpend,
  WorkspaceBotSpendLimits,
  WorkspaceBotSpendMember,
} from "@/lib/bots/spend-contracts";

const axis = (sum: number | null, recordedCalls: number, notRecordedCalls = 0): BotSpendAxis => ({
  sum,
  recordedCalls,
  notRecordedCalls,
});

const limits = (fields: Partial<WorkspaceBotSpendLimits> = {}): WorkspaceBotSpendLimits => ({
  dailyLimitUsd: null,
  dailyModelCalls: 2_000,
  defaultDailyModelCalls: 2_000,
  bounds: { minDailyLimitUsd: 0.01, maxDailyLimitUsd: 10_000, maxDailyModelCalls: 100_000 },
  revision: 0,
  updatedAt: null,
  canManage: true,
  ...fields,
});

const member = (
  slot: number,
  name: string | null,
  calls: number,
  cost: number | null,
  fields: Partial<WorkspaceBotSpendMember> = {},
): WorkspaceBotSpendMember => ({
  memberId: `00000000-0000-4000-d000-${String(slot).padStart(12, "0")}`,
  name,
  active: true,
  bots: 1,
  modelCalls: calls,
  inputTokens: axis(calls * 2_400, calls),
  outputTokens: axis(calls * 160, calls),
  costUsd: cost === null ? axis(null, 0, calls) : axis(cost, calls),
  ...fields,
});

function windowOf(
  window: "24h" | "7d" | "30d",
  members: WorkspaceBotSpendMember[],
): WorkspaceBotSpend["windows"][number] {
  const sum = (pick: (entry: WorkspaceBotSpendMember) => BotSpendAxis) => {
    const axes = members.map(pick);
    const recorded = axes.filter((entry) => entry.sum !== null);
    return axis(
      recorded.length ? recorded.reduce((total, entry) => total + (entry.sum ?? 0), 0) : null,
      axes.reduce((total, entry) => total + entry.recordedCalls, 0),
      axes.reduce((total, entry) => total + entry.notRecordedCalls, 0),
    );
  };
  return {
    window,
    since: "2026-12-18T16:00:00.000Z",
    totals: {
      members: members.length,
      bots: members.reduce((total, entry) => total + entry.bots, 0),
      modelCalls: members.reduce((total, entry) => total + entry.modelCalls, 0),
      inputTokens: sum((entry) => entry.inputTokens),
      outputTokens: sum((entry) => entry.outputTokens),
      costUsd: sum((entry) => entry.costUsd),
    },
    members,
    membersHasMore: false,
  };
}

const busyWorkspace: WorkspaceBotSpend = {
  asOf: "2026-12-19T16:00:00.000Z",
  windows: [
    windowOf("24h", [
      member(1, "Riley Park", 118, 4.87, { bots: 3 }),
      member(2, "Morgan Lee", 41, 0.62),
      member(3, "Casey Wells", 6, null),
    ]),
    windowOf("7d", [
      member(1, "Riley Park", 512, 19.4, { bots: 3 }),
      member(2, "Morgan Lee", 233, 3.18, {
        costUsd: { sum: 3.18, recordedCalls: 229, notRecordedCalls: 4 },
      }),
      member(3, "Casey Wells", 31, null),
      member(4, null, 9, 0.11, { active: false }),
    ]),
    windowOf("30d", [
      member(1, "Riley Park", 1_904, 71.25, { bots: 4 }),
      member(2, "Morgan Lee", 1_020, 14.02),
      member(3, "Casey Wells", 77, null),
      member(4, null, 51, 0.74, { active: false }),
    ]),
  ],
};

const emptyWorkspace: WorkspaceBotSpend = {
  asOf: "2026-12-19T16:00:00.000Z",
  windows: [windowOf("24h", []), windowOf("7d", []), windowOf("30d", [])],
};

function Fixture({
  title,
  payload,
  draft,
  ...rest
}: {
  title: string;
  payload: WorkspaceBotSpendPayload | null;
  draft?: BotSpendDraft;
} & Partial<Pick<BotSpendSectionViewProps, "load" | "message" | "saving">>) {
  const [current, setCurrent] = useState<BotSpendDraft>(
    draft ??
      (payload ? botSpendDraftOf(payload.limits) : { dailyLimitUsd: "", dailyModelCalls: "" }),
  );
  return (
    <section aria-label={title} className="space-y-2" data-bot-spend-fixture={title}>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
      <BotSpendSectionView
        draft={current}
        load={rest.load ?? "ready"}
        message={rest.message ?? null}
        onDiscard={() => payload && setCurrent(botSpendDraftOf(payload.limits))}
        onDraftChange={setCurrent}
        onReload={() => undefined}
        onSave={() => undefined}
        payload={payload}
        saving={rest.saving ?? false}
      />
    </section>
  );
}

/** Workspace → Usage & retention → Bot spending in each state, over fixture data. */
export function BotSpendFixtures() {
  const withLimit = limits({
    dailyLimitUsd: 5,
    revision: 2,
    updatedAt: "2026-12-18T09:00:00.000Z",
  });
  return (
    <div className="space-y-10" data-bot-spend-fixtures="">
      <Fixture
        payload={{ limits: limits(), spend: busyWorkspace }}
        title="Owner: no dollar limit, workspace spend"
      />
      <Fixture payload={{ limits: withLimit, spend: busyWorkspace }} title="Owner: $5 limit" />
      <Fixture
        draft={{ dailyLimitUsd: "7.50", dailyModelCalls: "1500" }}
        payload={{ limits: withLimit, spend: emptyWorkspace }}
        title="Owner: unsaved changes, empty workspace"
      />
      <Fixture
        draft={{ dailyLimitUsd: "0.001", dailyModelCalls: "2000" }}
        message={{ kind: "error", text: botSpendDraftProblemCopy("limit_usd") }}
        payload={{ limits: withLimit, spend: emptyWorkspace }}
        title="Owner: invalid amount"
      />
      <Fixture
        draft={{ dailyLimitUsd: "10", dailyModelCalls: "2000" }}
        payload={{ limits: withLimit, spend: emptyWorkspace }}
        saving
        title="Owner: saving"
      />
      <Fixture
        draft={{ dailyLimitUsd: "10", dailyModelCalls: "2000" }}
        message={{ kind: "error", text: workspaceBotSpendErrorCopy("stale", "save") }}
        payload={{ limits: withLimit, spend: emptyWorkspace }}
        title="Owner: changed by someone else"
      />
      <Fixture
        message={{
          kind: "success",
          text: "Limits saved. They apply from each member’s next model call.",
        }}
        payload={{ limits: withLimit, spend: emptyWorkspace }}
        title="Owner: saved"
      />
      <Fixture
        payload={{ limits: { ...withLimit, canManage: false }, spend: null }}
        title="Member: read only"
      />
      <Fixture load="loading" payload={null} title="Loading" />
      <Fixture
        load="failed"
        message={{ kind: "error", text: workspaceBotSpendErrorCopy("network", "load") }}
        payload={null}
        title="Could not load"
      />
    </div>
  );
}
