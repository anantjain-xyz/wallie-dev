"use client";

import { useRef, type KeyboardEvent } from "react";

import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { WallieAvatar } from "@/components/shared/wallie-avatar";
import { WALLIE_COLOR_VALUES } from "@/components/shared/wallie-looks";
import { Tooltip } from "@/components/ui/tooltip";
import { BOT_COLORS, BOT_LOOKS, type BotColor, type BotLook } from "@/lib/bots/appearance";
import { cn } from "@/lib/utils";

/** What each look and colour is called to the member and to assistive tech. */
export const BOT_LOOK_LABELS: Record<BotLook, string> = {
  classic: "Classic",
  scout: "Scout",
  boxy: "Boxy",
  dot: "Dot",
  sparky: "Sparky",
  visor: "Visor",
};

export const BOT_COLOR_LABELS: Record<BotColor, string> = {
  indigo: "Indigo",
  orange: "Orange",
  teal: "Teal",
  amber: "Amber",
  pink: "Pink",
  green: "Green",
  sky: "Sky",
  slate: "Slate",
};

const FOCUS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Radio-group keys: arrows move the choice (and focus) to the next option, wrapping;
 * Home and End jump to the ends. Tab enters on the chosen option and leaves the group.
 */
function useRadioKeys<T extends string>(
  options: readonly T[],
  value: T,
  onChange: (next: T) => void,
) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const index = options.indexOf(value);
    const last = options.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown")
      next = index >= last ? 0 : index + 1;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index <= 0 ? last : index - 1;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = last;
    if (next === null) return;
    event.preventDefault();
    const option = options[next]!;
    onChange(option);
    refs.current.get(option)?.focus();
  }
  const ref = (option: T) => (element: HTMLButtonElement | null) => {
    if (element) refs.current.set(option, element);
    else refs.current.delete(option);
  };
  return { onKeyDown, ref };
}

/**
 * The six looks as live heads in the chosen colour. A radio group: the arrow keys choose, so a
 * keyboard member sees each look in the preview as they move through them.
 */
export function BotLookPicker({
  color,
  disabled = false,
  labelledBy,
  motionPrefix,
  onChange,
  size = 44,
  value,
}: {
  color: BotColor;
  disabled?: boolean;
  /** The id of the visible "Look" label. */
  labelledBy: string;
  /** Keeps each option's motion separate from other pickers on the page. */
  motionPrefix: string;
  onChange: (look: BotLook) => void;
  size?: number;
  value: BotLook;
}) {
  const keys = useRadioKeys(BOT_LOOKS, value, onChange);
  return (
    <div
      aria-labelledby={labelledBy}
      className="grid grid-cols-6 gap-1.5"
      data-bot-look-picker=""
      onKeyDown={disabled ? undefined : keys.onKeyDown}
      role="radiogroup"
    >
      {BOT_LOOKS.map((look) => {
        const checked = look === value;
        return (
          <Tooltip content={BOT_LOOK_LABELS[look]} key={look}>
            <button
              aria-checked={checked}
              aria-label={BOT_LOOK_LABELS[look]}
              className={cn(
                "grid min-w-0 place-items-center rounded-content border bg-sheet px-0 pt-2 pb-1.5 transition-[border-color,background-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-60",
                checked
                  ? "border-accent bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent)] forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]"
                  : "border-border hover:border-border-control",
                FOCUS,
              )}
              data-bot-look={look}
              disabled={disabled}
              onClick={() => onChange(look)}
              ref={keys.ref(look)}
              role="radio"
              tabIndex={checked ? 0 : -1}
              type="button"
              {...WALLIE_POKE_HOST}
            >
              <WallieAvatar
                className="max-w-full"
                color={color}
                look={look}
                motionKey={`${motionPrefix}-look-${look}`}
                size={size}
              />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** The eight colours as swatches; a radio group like the looks. */
export function BotColorPicker({
  disabled = false,
  labelledBy,
  onChange,
  value,
}: {
  disabled?: boolean;
  labelledBy: string;
  onChange: (color: BotColor) => void;
  value: BotColor;
}) {
  const keys = useRadioKeys(BOT_COLORS, value, onChange);
  return (
    <div
      aria-labelledby={labelledBy}
      className="flex flex-wrap gap-2"
      data-bot-color-picker=""
      onKeyDown={disabled ? undefined : keys.onKeyDown}
      role="radiogroup"
    >
      {BOT_COLORS.map((color) => {
        const checked = color === value;
        return (
          <Tooltip content={BOT_COLOR_LABELS[color]} key={color}>
            <button
              aria-checked={checked}
              className={cn(
                // 24px swatches with a 44px hit area through the pseudo-element. The size is
                // inline because the phone target rule would otherwise stretch them to 44px.
                "relative size-6 shrink-0 rounded-full transition-transform duration-100 before:absolute before:-inset-2.5 before:content-[''] hover:scale-110 disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none motion-reduce:hover:scale-100",
                checked
                  ? "outline-2 outline-offset-2 outline-foreground focus-visible:outline-accent"
                  : "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              )}
              data-bot-color={color}
              disabled={disabled}
              onClick={() => onChange(color)}
              ref={keys.ref(color)}
              role="radio"
              style={{ background: WALLIE_COLOR_VALUES[color], minHeight: 24, minWidth: 24 }}
              tabIndex={checked ? 0 : -1}
              type="button"
            >
              <span className="sr-only">{BOT_COLOR_LABELS[color]}</span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
