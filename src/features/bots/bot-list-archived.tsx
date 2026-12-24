"use client";

import { useState } from "react";

import { WallieAvatar } from "@/components/shared/wallie-avatar";
import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { Button, ButtonLink } from "@/components/ui/button";
import { SkeletonBlock } from "@/components/ui/skeleton";

import { archivedBots } from "./bot-list-order";
import { setBotArchivedFromClient } from "./bot-management-client";
import {
  botManagementErrorCopy,
  workspaceBotDetailPath,
  type BotListEntry,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import { useOptionalBotUnread } from "./bot-unread-context";

/** One archived bot's Unarchive: running, or refused with a reason. */
export type ArchivedBotAction =
  | { phase: "pending" }
  | { phase: "failed"; error: BotManagementErrorCode };

/**
 * Settings' archived bots: each asleep, with its job, View (its read-only
 * conversation) and Unarchive. `bots` null is still loading; `failed` is a
 * list that could not be read.
 */
export function ArchivedBotsView({
  actions = {},
  bots,
  failed = false,
  onRetry,
  onUnarchive,
  workspaceSlug,
}: {
  actions?: Readonly<Record<string, ArchivedBotAction>>;
  bots: readonly BotListEntry[] | null;
  failed?: boolean;
  onRetry?: () => void;
  onUnarchive: (bot: BotListEntry) => void;
  workspaceSlug: string;
}) {
  if (failed) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted" role="status">
        Couldn’t load your bots.
        {onRetry ? (
          <Button className="ui-button min-h-8 text-sm" onClick={onRetry} type="button">
            Try again
          </Button>
        ) : null}
      </p>
    );
  }
  if (!bots) {
    return (
      <div aria-busy="true" className="border-b border-border py-2.5" role="status">
        <span className="sr-only">Loading archived bots…</span>
        <div aria-hidden="true" className="flex items-center gap-3">
          <SkeletonBlock className="h-8 w-11" />
          <div className="grid gap-1.5">
            <SkeletonBlock className="h-3.5 w-32" />
            <SkeletonBlock className="h-3 w-48" />
          </div>
        </div>
      </div>
    );
  }
  const rows = archivedBots(bots);
  if (!rows.length) return <p className="text-sm text-muted">No archived bots.</p>;
  return (
    <ul aria-label="Archived bots">
      {rows.map((bot) => {
        const action = actions[bot.id];
        return (
          <li
            key={bot.id}
            {...WALLIE_POKE_HOST}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border py-2.5"
            data-archived-bot={bot.id}
          >
            <WallieAvatar
              color={bot.color}
              group={bot.id}
              look={bot.look}
              mood="sleeping"
              motionKey={`bot-${bot.id}`}
              size={44}
            />
            <div className="grid min-w-0 flex-[1_1_8rem] leading-[1.125rem]">
              <span className="truncate text-[13.5px] font-semibold text-foreground">
                {bot.name}
              </span>
              <span className="truncate text-xs text-muted">
                {bot.job.split("\n")[0]?.trim() || "Archived"}
              </span>
            </div>
            <div className="ms-auto flex items-center gap-1">
              <ButtonLink
                aria-label={`View ${bot.name}`}
                className="ui-button min-h-8 border-transparent bg-transparent text-sm text-muted hover:text-foreground"
                href={workspaceBotDetailPath(workspaceSlug, bot.id)}
                prefetch={false}
              >
                View
              </ButtonLink>
              <Button
                aria-label={`Unarchive ${bot.name}`}
                className="ui-button min-h-8 text-sm"
                disabled={action?.phase === "pending"}
                onClick={() => onUnarchive(bot)}
                type="button"
              >
                {action?.phase === "pending" ? "Unarchiving…" : "Unarchive"}
              </Button>
            </div>
            {action?.phase === "failed" ? (
              <p className="basis-full text-sm text-danger" role="alert">
                {botManagementErrorCopy(action.error)}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The live section: the same list the sidebar shows (the shared unread
 * subscription), so unarchiving here moves the bot back to the sidebar.
 */
export function ArchivedBotsPanel({ workspaceSlug }: { workspaceSlug: string }) {
  const unread = useOptionalBotUnread();
  const [actions, setActions] = useState<Record<string, ArchivedBotAction>>({});
  // Unarchived here: hidden at once, until the list read again shows it active.
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const listed = unread?.status === "ready" ? unread.bots : null;
  const active = (id: string) => listed?.find((bot) => bot.id === id)?.status === "active";
  if ([...restored].some(active)) {
    setRestored(new Set([...restored].filter((id) => !active(id))));
  }
  const status = unread?.status ?? "none";
  const bots = listed
    ? listed.filter((bot) => !restored.has(bot.id))
    : status === "none" || status === "unavailable"
      ? []
      : null;

  async function unarchive(bot: BotListEntry) {
    if (actions[bot.id]?.phase === "pending") return;
    setActions((current) => ({ ...current, [bot.id]: { phase: "pending" } }));
    const result = await setBotArchivedFromClient(bot.id, false);
    setActions((current) => {
      const next = { ...current };
      if (result.ok) delete next[bot.id];
      else next[bot.id] = { phase: "failed", error: result.error };
      return next;
    });
    if (!result.ok) return;
    setRestored((current) => new Set(current).add(bot.id));
    unread?.refresh();
  }

  return (
    <ArchivedBotsView
      actions={actions}
      bots={bots}
      failed={status === "error"}
      onRetry={() => unread?.refresh()}
      onUnarchive={(bot) => void unarchive(bot)}
      workspaceSlug={workspaceSlug}
    />
  );
}
