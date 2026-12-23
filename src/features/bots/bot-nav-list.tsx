"use client";

import { usePathname } from "next/navigation";
import { useRef, useState, type RefObject } from "react";

import { WallieAvatar } from "@/components/shared/wallie-avatar";
import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { PlusIcon } from "@/components/shared/icons/plus-icon";
import { shortcutSequenceDescription } from "@/components/ui/shortcut-hint";
import { Tooltip } from "@/components/ui/tooltip";
import { DEFAULT_BOT_COLOR, DEFAULT_BOT_LOOK } from "@/lib/bots/appearance";
import { cn } from "@/lib/utils";

import { BotCreateDialog } from "./bot-create-dialog-lazy";
import {
  botPreviewLine,
  botRowLabel,
  currentBotKey,
  isCurrentBot,
  sidebarBots,
} from "./bot-list-order";
import type { BotListEntry } from "./bot-management-contracts";
import { BotNavFrame, BotNavRow, type BotNavProps } from "./bot-nav-row";
import { formatBotUnreadCount } from "./bot-unread";
import { useOptionalBotUnread } from "./bot-unread-context";

/** The default bot's own copy when it has no job and no messages yet. */
const DEFAULT_BOT_LINE = "Keeps an eye on your sessions";

/** A row's description with the chord that opens it, keeping its preview line. */
function withShortcutDescription(line: string | undefined, keys: readonly string[] | undefined) {
  const shortcut = keys && shortcutSequenceDescription(keys);
  if (!shortcut) return line;
  if (!line) return shortcut;
  return `${line}${/[.!?…]$/.test(line) ? "" : "."} ${shortcut}`;
}

function botHref(tabHref: string, bot: BotListEntry) {
  return bot.isDefault ? tabHref : `${tabHref}/${encodeURIComponent(bot.id)}`;
}

/** The unread count or, while a turn runs, a pulse; nothing until the list is verified. */
function RowEnd({ bot, verified }: { bot: BotListEntry; verified: boolean }) {
  if (!verified) return null;
  if (bot.hasActiveTurn) {
    return (
      <span
        aria-hidden="true"
        className="flex size-5 items-center justify-center"
        data-bot-working=""
      >
        <span className="size-1.5 rounded-full bg-accent motion-safe:animate-pulse" />
      </span>
    );
  }
  if (bot.unread <= 0) return null;
  return (
    <span
      aria-hidden="true"
      className="type-annotation inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 font-semibold tabular-nums text-primary-foreground"
      data-bot-unread-badge=""
    >
      {formatBotUnreadCount(bot.unread)}
    </span>
  );
}

/**
 * The rows, from a list (or, before the first one arrives, the default bot
 * alone). `verified` is false while showing the last list after a failed or
 * pending read: counts and pulses hide rather than show stale numbers.
 */
export function BotNavView({
  bots,
  href,
  icon,
  linkProps,
  newBotRef,
  onNewBot,
  pathname,
  shortcutKeys,
  verified,
}: BotNavProps & {
  /** Null before the first list: the default bot's row with its preview reserved. */
  bots: readonly BotListEntry[] | null;
  newBotRef?: RefObject<HTMLButtonElement | null>;
  /** Without it there is no New bot button (outside a workspace). */
  onNewBot?: () => void;
  pathname: string;
  verified: boolean;
}) {
  const key = currentBotKey(pathname, href);
  const rows = bots ? sidebarBots(bots) : [];
  return (
    <BotNavFrame
      action={
        onNewBot ? (
          <Tooltip content="New bot">
            <button
              aria-label="New bot"
              className="ui-icon-button size-7 border-transparent bg-transparent hover:bg-control-hover hover:text-foreground"
              data-bot-new=""
              onClick={onNewBot}
              ref={newBotRef}
              type="button"
            >
              <PlusIcon className="size-3.5" />
            </button>
          </Tooltip>
        ) : null
      }
      icon={icon}
      shortcutKeys={shortcutKeys}
    >
      {rows.length ? (
        rows.map((bot) => {
          const working = verified && bot.hasActiveTurn;
          const line =
            bot.isDefault && !bot.preview && !bot.job && !working
              ? DEFAULT_BOT_LINE
              : botPreviewLine(bot, verified);
          return (
            <BotNavRow
              key={bot.id}
              {...WALLIE_POKE_HOST}
              aria-description={bot.isDefault ? withShortcutDescription(line, shortcutKeys) : line}
              aria-label={botRowLabel(bot, verified)}
              avatar={
                <WallieAvatar
                  color={bot.color}
                  group={bot.id}
                  look={bot.look}
                  mood={working ? "working" : "idle"}
                  motionKey={`bot-${bot.id}`}
                  size={40}
                />
              }
              current={isCurrentBot(bot, key)}
              end={<RowEnd bot={bot} verified={verified} />}
              link={linkProps(botHref(href, bot))}
              name={bot.name}
              preview={
                <span
                  className={cn(
                    working
                      ? "activity-shimmer"
                      : verified && bot.unread > 0
                        ? "font-medium text-foreground"
                        : "text-muted",
                  )}
                >
                  {line}
                </span>
              }
            />
          );
        })
      ) : (
        <BotNavRow
          {...WALLIE_POKE_HOST}
          aria-description={withShortcutDescription(
            bots ? DEFAULT_BOT_LINE : undefined,
            shortcutKeys,
          )}
          aria-label="Wallie"
          avatar={
            <WallieAvatar
              color={DEFAULT_BOT_COLOR}
              look={DEFAULT_BOT_LOOK}
              motionKey="bot-default"
              size={40}
            />
          }
          current={key === "default"}
          link={linkProps(href)}
          name="Wallie"
          preview={
            bots ? (
              <span className="text-muted">{DEFAULT_BOT_LINE}</span>
            ) : (
              <span className="ui-bot-skeleton" />
            )
          }
        />
      )}
    </BotNavFrame>
  );
}

/**
 * The sidebar's live bot list: the shared unread subscription's list (no
 * second subscription), kept while a re-read is pending or fails, and New
 * bot, whose dialog loads on first use. A read that finds no bots is an
 * answer too: the kept list goes, so a member who lost access keeps no links.
 */
export function BotNavList(props: BotNavProps) {
  const unread = useOptionalBotUnread();
  const pathname = usePathname();
  const ready = unread?.status === "ready" ? unread.bots : null;
  const emptied = unread?.status === "none";
  const [kept, setKept] = useState(ready);
  if (ready ? ready !== kept : emptied && kept) setKept(ready);
  // A member with no bot yet, or a page without Supabase, has only the default row to open.
  const settled = !unread || (unread.status !== "loading" && unread.status !== "offline");
  const bots = ready ?? kept ?? (settled ? [] : null);
  const [creating, setCreating] = useState<"closed" | "open" | "unmounted">("unmounted");
  const newBotRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <BotNavView
        {...props}
        bots={bots}
        newBotRef={newBotRef}
        onNewBot={unread ? () => setCreating("open") : undefined}
        pathname={pathname}
        verified={ready !== null}
      />
      {unread && creating !== "unmounted" ? (
        <BotCreateDialog
          activeCount={bots?.filter((bot) => bot.status === "active").length ?? 1}
          onCreated={() => unread.refresh()}
          onOpenChange={(open) => setCreating(open ? "open" : "closed")}
          open={creating === "open"}
          restoreFocusRef={newBotRef}
          workspaceId={unread.workspaceId}
          workspaceSlug={unread.workspaceSlug}
        />
      ) : null}
    </>
  );
}
