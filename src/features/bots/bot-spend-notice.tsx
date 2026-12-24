import Link from "next/link";
import type { ReactNode } from "react";

import { TimeDisplay } from "@/components/shared/time-display";

/**
 * The notice of a turn stopped by a workspace spend limit
 * (`bot_spend_limit_reached` / `bot_call_limit_reached`, docs/architecture/bots.md,
 * "Spend"). Says what happened, when the member's oldest counted spend ages
 * out of the rolling 24 hours, and who can change the limit; owners and
 * admins get a link to the setting. Try again is never offered: it would
 * meet the same limit.
 */
export function BotSpendNotice({
  botName,
  children,
  canManageWorkspace,
  errorCode,
  initialNow,
  retryAt,
  settingsHref,
}: {
  botName: string;
  children?: ReactNode;
  canManageWorkspace: boolean;
  errorCode: string | null;
  initialNow: string;
  /** When enough spend ages out to allow a call again; null when the runner did not say. */
  retryAt: string | null;
  settingsHref: string;
}) {
  const calls = errorCode === "bot_call_limit_reached";
  return (
    <div
      className="rounded-content border border-warning/25 bg-warning-soft px-3 py-2.5 text-sm text-foreground"
      data-bot-notice="bot_spend_limit"
    >
      <p className="font-medium">{botSpendNoticeTitle(botName, errorCode)}</p>
      <p className="mt-1">
        {calls
          ? "The workspace limits how many model calls each member’s bots make in a rolling 24 hours, across all of their bots."
          : "The workspace limits how much each member’s bots spend in a rolling 24 hours, across all of their bots."}{" "}
        {retryAt ? (
          <>
            You can send your message again after{" "}
            <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={retryAt} />
            {calls
              ? ", when your oldest calls age out."
              : ", when enough of your oldest spend ages out."}
          </>
        ) : (
          "You can send your message again once your oldest use ages out."
        )}
      </p>
      {canManageWorkspace ? (
        <p className="mt-1">
          You can change the limit in{" "}
          <Link className="text-accent underline underline-offset-2" href={settingsHref}>
            Workspace → Usage &amp; retention → Bot spending
          </Link>
          .
        </p>
      ) : (
        <p className="mt-1">
          A workspace owner or admin can change the limit in Workspace → Usage &amp; retention.
        </p>
      )}
      {children}
    </div>
  );
}

export function botSpendNoticeTitle(botName: string, errorCode: string | null) {
  return errorCode === "bot_call_limit_reached"
    ? `${botName} stopped: your bots reached this workspace’s daily limit on model calls.`
    : `${botName} stopped: your bots reached this workspace’s daily spending limit.`;
}
