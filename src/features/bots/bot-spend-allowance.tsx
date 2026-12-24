import { useId, type ReactNode } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import type { BotMemberSpend } from "@/lib/bots/spend-contracts";
import { cn } from "@/lib/utils";

import { formatBotCost } from "./bot-settings-state";

/** From this share of a limit on, the allowance says the member is near it. */
const NEAR_LIMIT = 0.8;

export type BotSpendLevel = "under" | "near" | "reached";

export function botSpendLevel(used: number, limit: number, reached: boolean): BotSpendLevel {
  if (reached || used >= limit) return "reached";
  return used >= limit * NEAR_LIMIT ? "near" : "under";
}

/**
 * The member's own bot use over the last 24 hours, across all of their bots
 * in the workspace, against the workspace's limits: dollars against the
 * spending limit (or "No limit set") and model calls against the call cap.
 * Calls whose cost was not recorded cannot count toward dollars; the call cap
 * covers them.
 */
export function BotSpendAllowance({ spend }: { spend: BotMemberSpend }) {
  const headingId = useId();
  const cost = spend.costUsd.sum ?? 0;
  const limitUsd = spend.limits.dailyLimitUsd;
  const callLimit = spend.limits.dailyModelCalls;
  const spendLevel =
    limitUsd === null ? null : botSpendLevel(cost, limitUsd, spend.spendLimitReached);
  const callLevel = botSpendLevel(spend.modelCalls, callLimit, spend.callLimitReached);
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-content border border-border p-3"
      data-bot-spend-allowance={limitUsd === null ? "no-limit" : (spendLevel ?? "under")}
    >
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted" id={headingId}>
        Your last 24 hours, all your bots
      </h4>
      <dl className="mt-2 space-y-3 text-sm">
        <AllowanceRow
          label="Spent"
          level={spendLevel}
          retryAt={spend.spendLimitReached ? spend.spendRetryAt : null}
          share={limitUsd === null ? null : cost / limitUsd}
          asOf={spend.asOf}
          value={
            limitUsd === null ? (
              <>
                {formatBotCost(cost)} <span className="text-muted">· No limit set</span>
              </>
            ) : (
              `${formatBotCost(cost)} of ${formatBotCost(limitUsd)}`
            )
          }
        />
        <AllowanceRow
          label="Model calls"
          level={callLevel}
          retryAt={spend.callLimitReached ? spend.callsRetryAt : null}
          share={spend.modelCalls / callLimit}
          asOf={spend.asOf}
          value={`${spend.modelCalls.toLocaleString("en-US")} of ${callLimit.toLocaleString("en-US")}`}
        />
      </dl>
      {spend.costUsd.notRecordedCalls > 0 ? (
        <p className="mt-2 text-xs leading-5 text-muted">
          {spend.costUsd.notRecordedCalls === 1
            ? "1 model call didn’t report its cost"
            : `${spend.costUsd.notRecordedCalls.toLocaleString("en-US")} model calls didn’t report their cost`}
          , so {spend.costUsd.notRecordedCalls === 1 ? "it doesn’t" : "they don’t"} count toward a
          dollar limit. The limit on model calls still counts{" "}
          {spend.costUsd.notRecordedCalls === 1 ? "it" : "them"}.
        </p>
      ) : null}
      <p className="mt-2 text-xs leading-5 text-muted">
        Workspace owners and admins set these limits. A reply that is already running can go a
        little past the dollar limit: it stops before its next model call.
      </p>
    </section>
  );
}

function AllowanceRow({
  asOf,
  label,
  level,
  retryAt,
  share,
  value,
}: {
  asOf: string;
  label: string;
  level: BotSpendLevel | null;
  retryAt: string | null;
  /** Used share of the limit; null when there is no limit. */
  share: number | null;
  value: ReactNode;
}) {
  return (
    <div data-bot-spend-row={level ?? "no-limit"}>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="whitespace-nowrap text-muted">{label}</dt>
        <dd className="text-right tabular-nums text-foreground">{value}</dd>
      </div>
      {share === null ? null : (
        <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-border">
          <div
            className={cn(
              "h-full rounded-full",
              level === "reached" ? "bg-danger" : level === "near" ? "bg-warning" : "bg-accent",
            )}
            style={{ width: `${Math.min(100, Math.max(share * 100, share > 0 ? 2 : 0))}%` }}
          />
        </div>
      )}
      {level === "reached" ? (
        <p className="mt-1 text-xs text-danger">
          Limit reached.{" "}
          {retryAt ? (
            <>
              Your bots can reply again after{" "}
              <TimeDisplay absoluteStyle="short" initialNow={asOf} value={retryAt} />.
            </>
          ) : (
            "Your bots can reply again once your oldest use ages out."
          )}
        </p>
      ) : level === "near" ? (
        <p className="mt-1 text-xs text-muted">Near the limit.</p>
      ) : null}
    </div>
  );
}
