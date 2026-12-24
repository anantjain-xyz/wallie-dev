"use client";

import { useId, useState } from "react";

import { formatBotCost, formatBotTokens } from "@/features/bots/bot-settings-state";
import type {
  BotSpendAxis,
  WorkspaceBotSpend,
  WorkspaceBotSpendWindowName,
} from "@/lib/bots/spend-contracts";
import { cn } from "@/lib/utils";

const WINDOW_LABEL: Record<WorkspaceBotSpendWindowName, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
};

function count(value: number) {
  return value.toLocaleString("en-US");
}

/** A sum with how many calls did not report it; "Not recorded" when none did, never zero. */
function AxisCell({ axis, format }: { axis: BotSpendAxis; format: (value: number) => string }) {
  const calls = axis.recordedCalls + axis.notRecordedCalls;
  if (calls === 0) return <span className="text-muted">—</span>;
  return (
    <>
      {axis.sum === null ? (
        <span className="text-xs text-muted italic">Not recorded</span>
      ) : (
        <span>{format(axis.sum)}</span>
      )}
      {axis.sum !== null && axis.notRecordedCalls > 0 ? (
        <span className="block text-xs text-muted">
          +{count(axis.notRecordedCalls)} not recorded
        </span>
      ) : null}
    </>
  );
}

/**
 * The workspace's bot spend for owners and admins: per window, the total and
 * each member's name, bots used, model calls, tokens and cost. Amounts only:
 * the server sends no bot names, instructions, notes or messages.
 */
export function WorkspaceBotSpendTable({ spend }: { spend: WorkspaceBotSpend }) {
  const captionId = useId();
  const [selected, setSelected] = useState<WorkspaceBotSpendWindowName>("24h");
  const window = spend.windows.find((entry) => entry.window === selected) ?? spend.windows[0];
  if (!window) return null;
  const { totals } = window;
  return (
    <div className="space-y-3" data-workspace-bot-spend={window.window}>
      <div
        aria-label="Window"
        className="inline-flex gap-0.5 rounded-full border border-border-control bg-sheet p-0.5"
        role="group"
      >
        {spend.windows.map((entry) => (
          <button
            aria-pressed={entry.window === window.window}
            className={cn(
              "min-h-8 rounded-full px-3 text-[13px]",
              entry.window === window.window
                ? "bg-control-muted font-medium text-foreground"
                : "text-muted hover:text-foreground",
            )}
            key={entry.window}
            onClick={() => setSelected(entry.window)}
            type="button"
          >
            {WINDOW_LABEL[entry.window]}
          </button>
        ))}
      </div>
      {totals.modelCalls === 0 ? (
        <p className="text-sm text-muted" data-workspace-bot-spend-empty="">
          No bot used the model in the last {WINDOW_LABEL[window.window]}.
        </p>
      ) : (
        <div className="ui-sheet overflow-x-auto">
          <table aria-describedby={captionId} className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only" id={captionId}>
              Bot spend per member over the last {WINDOW_LABEL[window.window]}
            </caption>
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted">
                <th className="px-3 py-2 font-medium" scope="col">
                  Member
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Bots
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Model calls
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Tokens in
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Tokens out
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Cost
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {window.members.map((member) => (
                <tr className="border-b border-border last:border-0" key={member.memberId}>
                  <th className="px-3 py-2 text-left font-normal" scope="row">
                    <span className="[overflow-wrap:anywhere]">
                      {member.name ?? "Unnamed member"}
                    </span>
                    {member.active ? null : (
                      <span className="block text-xs text-muted">No longer a member</span>
                    )}
                  </th>
                  <td className="px-3 py-2 text-right">{count(member.bots)}</td>
                  <td className="px-3 py-2 text-right">{count(member.modelCalls)}</td>
                  <td className="px-3 py-2 text-right">
                    <AxisCell axis={member.inputTokens} format={formatBotTokens} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <AxisCell axis={member.outputTokens} format={formatBotTokens} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <AxisCell axis={member.costUsd} format={formatBotCost} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="tabular-nums">
              <tr className="border-t border-border bg-canvas/50 font-medium">
                <th className="px-3 py-2 text-left" scope="row">
                  Total, {count(totals.members)} {totals.members === 1 ? "member" : "members"}
                </th>
                <td className="px-3 py-2 text-right">{count(totals.bots)}</td>
                <td className="px-3 py-2 text-right">{count(totals.modelCalls)}</td>
                <td className="px-3 py-2 text-right">
                  <AxisCell axis={totals.inputTokens} format={formatBotTokens} />
                </td>
                <td className="px-3 py-2 text-right">
                  <AxisCell axis={totals.outputTokens} format={formatBotTokens} />
                </td>
                <td className="px-3 py-2 text-right">
                  <AxisCell axis={totals.costUsd} format={formatBotCost} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {window.membersHasMore ? (
        <p className="text-xs text-muted">
          Showing the 100 members who spent the most; the total counts everyone.
        </p>
      ) : null}
      <p className="text-xs leading-5 text-muted">
        Amounts only: what each member’s bots used, from every model call including retried
        attempts. “Not recorded” means the provider didn’t report it, not zero; OpenRouter’s own
        bill is the record of what was charged.
      </p>
    </div>
  );
}
