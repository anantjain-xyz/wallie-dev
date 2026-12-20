"use client";

import { cn } from "@/lib/utils";

import type { BotWaitingItem } from "./bot-thread-layout";

const TONE: Record<BotWaitingItem["tone"], string> = {
  accent: "bg-accent",
  danger: "bg-danger",
};

/**
 * "Waiting on you" above the composer: what in this thread still needs the
 * member, one chip per card or event, in thread order. A chip scrolls to its
 * row and moves focus there. Shown only while something waits; on a narrow
 * screen the chips scroll sideways in one line.
 */
export function BotWaitingTray({
  items,
  onGo,
}: {
  items: readonly BotWaitingItem[];
  onGo: (key: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div
      aria-label={`${items.length} waiting on you`}
      className="flex items-center gap-2 overflow-x-auto border-t border-border py-2 pe-1 text-xs leading-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-bot-waiting-tray=""
      role="group"
    >
      <span
        aria-hidden="true"
        className="inline-flex shrink-0 items-center gap-1.5 font-semibold whitespace-nowrap text-foreground"
      >
        <span
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-[5px] type-annotation leading-none font-semibold text-sheet tabular-nums"
          data-bot-waiting-count=""
        >
          {items.length}
        </span>
        Waiting on you
      </span>
      {items.map((item) => (
        <button
          aria-label={`Go to ${item.name}`}
          className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-content border border-border-strong bg-sheet px-2.5 whitespace-nowrap text-foreground transition-colors duration-150 hover:bg-control-hover active:bg-control-muted motion-reduce:transition-none"
          data-bot-waiting-chip={item.kind}
          key={item.key}
          onClick={() => onGo(item.key)}
          type="button"
        >
          <span aria-hidden="true" className={cn("size-[7px] rounded-full", TONE[item.tone])} />
          {item.label}
        </button>
      ))}
    </div>
  );
}
