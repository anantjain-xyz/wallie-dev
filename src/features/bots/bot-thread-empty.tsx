"use client";

import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { WallieBot } from "@/components/shared/wallie-avatar";
import { WALLIE_COLOR_VALUES } from "@/components/shared/wallie-looks";

import type { BotSummary } from "./bot-thread-contracts";

function ArrowIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <path
        d="M3.5 8h9m0 0L9 4.5M12.5 8 9 11.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

/**
 * A bot with no messages yet says hello: the whole mascot, its name and job,
 * and a few first questions that send at once. An archived bot sleeps and
 * offers nothing to send.
 */
export function BotThreadEmpty({
  bot,
  disabled,
  onAsk,
  prompts,
}: {
  bot: Pick<BotSummary, "id" | "name" | "job" | "look" | "color" | "status">;
  /** The composer is closed (archived or unavailable): no prompts. */
  disabled: boolean;
  onAsk: (prompt: string) => void;
  prompts: readonly string[];
}) {
  const archived = bot.status === "archived";
  const job =
    bot.job.trim() ||
    (archived
      ? null
      : `Ask ${bot.name} about your sessions: what’s running, what’s waiting on you and what went wrong. It can propose actions as cards you confirm.`);
  return (
    <div className="mx-auto w-full max-w-[42rem] py-6" data-bot-empty={archived ? "archived" : ""}>
      <div className="flex flex-col items-center text-center" {...WALLIE_POKE_HOST}>
        <span
          aria-hidden="true"
          className="block h-[192px] w-[208px] max-sm:h-[148px] max-sm:w-[160px]"
          style={{ color: WALLIE_COLOR_VALUES[bot.color] }}
        >
          <WallieBot
            className="block size-full overflow-visible"
            group={bot.id}
            look={bot.look}
            mood={archived ? "sleeping" : "hello"}
            motionKey={`bot-hello:${bot.id}`}
          />
        </span>
        <h2 className="mt-3 text-[22px] leading-7 font-bold tracking-[-0.03em] text-foreground [overflow-wrap:anywhere]">
          {bot.name}
        </h2>
        {job ? (
          <p className="mt-0.5 max-w-[52ch] text-[15px] leading-6 whitespace-pre-line text-muted [overflow-wrap:anywhere]">
            {job}
          </p>
        ) : null}
      </div>
      {disabled || !prompts.length ? null : (
        <>
          <h3 className="mt-6 mb-1.5 type-annotation font-mono font-medium tracking-[0.06em] text-muted uppercase">
            Try asking
          </h3>
          <ul aria-label="Try asking" className="border-t border-border">
            {prompts.map((prompt) => (
              <li className="border-b border-border" key={prompt}>
                <button
                  className="group/ask flex min-h-10 w-full cursor-pointer items-center gap-2.5 px-1 py-1.5 text-start text-sm text-foreground transition-colors duration-150 hover:bg-control-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:min-h-11"
                  onClick={() => onAsk(prompt)}
                  type="button"
                >
                  <span className="min-w-0 flex-1">{prompt}</span>
                  <span className="shrink-0 text-muted opacity-0 transition-[opacity,transform] duration-150 group-hover/ask:translate-x-0.5 group-hover/ask:opacity-100 group-focus-visible/ask:opacity-100 motion-reduce:transition-none">
                    <ArrowIcon />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
