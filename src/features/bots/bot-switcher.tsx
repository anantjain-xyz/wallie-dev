"use client";

import Link from "next/link";
import { useState, type Ref } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { workspaceBotPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import { BOT_LIMITS, botUnreadTotal, type BotListEntry } from "./bot-management-contracts";
import { BotUnreadCount } from "./bot-nav-badge";
import { formatBotUnreadCount } from "./bot-unread";

function unreadLabel(count: number) {
  return count > 0 ? `${formatBotUnreadCount(count)} unread` : null;
}

function BotMenuLink({
  bot,
  current,
  workspaceSlug,
}: {
  bot: BotListEntry;
  current: boolean;
  workspaceSlug: string;
}) {
  const detail = [
    bot.isDefault && "default",
    bot.status === "archived" && "archived",
    unreadLabel(bot.unread),
    current && "current",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <DropdownMenuItem asChild textValue={bot.name}>
      <Link
        aria-current={current ? "page" : undefined}
        aria-label={detail ? `${bot.name} (${detail})` : bot.name}
        className="whitespace-normal"
        data-bot-switcher-item={bot.id}
        href={workspaceBotPath(workspaceSlug, bot.isDefault ? null : bot.id)}
        prefetch={false}
      >
        <span className="flex size-4 shrink-0 items-center justify-center max-sm:size-5">
          {current ? <CheckIcon className="size-3.5 text-accent max-sm:size-5" /> : null}
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span
            className={cn(
              "block",
              current ? "font-semibold" : "font-medium",
              bot.status === "archived" && "text-muted",
            )}
          >
            {bot.name}
          </span>
          {bot.isDefault ? (
            <span className="block text-xs text-muted">Default · session notices</span>
          ) : null}
        </span>
        {bot.unread > 0 ? <BotUnreadCount count={bot.unread} /> : null}
      </Link>
    </DropdownMenuItem>
  );
}

/**
 * The member's bots, next to Settings in the chat header: each active bot
 * with its unread count, the current one marked, New bot, and the archived
 * bots behind "Show archived". Only the viewer's own bots are ever listed.
 */
export function BotSwitcher({
  bots,
  className,
  currentBotId,
  defaultOpen,
  defaultShowArchived,
  onNewBot,
  triggerRef,
  workspaceSlug,
}: {
  bots: readonly BotListEntry[];
  className?: string;
  currentBotId: string;
  /** Fixtures only: render the menu open. */
  defaultOpen?: boolean;
  defaultShowArchived?: boolean;
  onNewBot: () => void;
  /** The trigger, so the New bot dialog can return focus to it. */
  triggerRef?: Ref<HTMLButtonElement>;
  workspaceSlug: string;
}) {
  const active = bots.filter((bot) => bot.status === "active");
  const archived = bots.filter((bot) => bot.status === "archived");
  const currentArchived = archived.some((bot) => bot.id === currentBotId);
  // Until the member toggles it, the archived group is open exactly when the
  // current bot is archived (including right after archiving it here).
  const [archivedToggle, setArchivedToggle] = useState<boolean | null>(defaultShowArchived ?? null);
  const showArchived = archivedToggle ?? currentArchived;
  const otherUnread = botUnreadTotal(active.filter((bot) => bot.id !== currentBotId));
  const atCap = active.length >= BOT_LIMITS.activePerMember;

  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={
            otherUnread > 0
              ? `Your bots, ${formatBotUnreadCount(otherUnread)} unread in other bots`
              : "Your bots"
          }
          className={cn("ui-button min-h-9 shrink-0 gap-1.5 text-sm", className)}
          data-bot-switcher-trigger=""
          ref={triggerRef}
          type="button"
        >
          Bots
          {otherUnread > 0 ? <BotUnreadCount count={otherUnread} /> : null}
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="ui-scope-menu min-w-60 max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto"
        label="Your bots"
        presentation="sheet"
      >
        <DropdownMenuLabel className="max-sm:hidden px-2.5 pb-1 pt-1.5 text-xs font-medium normal-case tracking-normal text-muted">
          Your bots
        </DropdownMenuLabel>
        {active.map((bot) => (
          <BotMenuLink
            bot={bot}
            current={bot.id === currentBotId}
            key={bot.id}
            workspaceSlug={workspaceSlug}
          />
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-bot-switcher-new="" onSelect={onNewBot}>
          <span aria-hidden="true" className="flex size-4 shrink-0 justify-center max-sm:size-5">
            +
          </span>
          <span className="flex-1">New bot…</span>
          {atCap ? (
            <span className="text-xs text-muted">
              {active.length}/{BOT_LIMITS.activePerMember}
            </span>
          ) : null}
        </DropdownMenuItem>
        {archived.length ? (
          <>
            <DropdownMenuItem
              aria-expanded={showArchived}
              data-bot-switcher-archived-toggle=""
              onSelect={(event) => {
                // Keep the menu open: this only shows or hides the archived group.
                event.preventDefault();
                setArchivedToggle(!showArchived);
              }}
            >
              <span className="flex size-4 shrink-0 justify-center max-sm:size-5">
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 text-muted transition-transform",
                    !showArchived && "-rotate-90",
                  )}
                />
              </span>
              <span className="flex-1">
                {showArchived ? "Hide archived" : `Show archived (${archived.length})`}
              </span>
            </DropdownMenuItem>
            {showArchived ? (
              <div aria-label="Archived bots" role="group">
                {archived.map((bot) => (
                  <BotMenuLink
                    bot={bot}
                    current={bot.id === currentBotId}
                    key={bot.id}
                    workspaceSlug={workspaceSlug}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
