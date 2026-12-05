import { cn } from "@/lib/utils";

export type ShortcutHintTone = "on-primary" | "on-control" | "on-tooltip" | "dialog";

const toneClasses: Record<ShortcutHintTone, string> = {
  "on-primary": "bg-current/15 text-current",
  "on-control": "border border-border bg-control-muted text-muted",
  "on-tooltip": "bg-current/15 text-current",
  dialog:
    "min-w-5 justify-center border border-border-strong bg-control-muted px-1.5 py-0.5 font-mono text-foreground",
};

/**
 * Decorative keycap badges. The visible glyphs are always `aria-hidden`; callers
 * expose the binding semantically with `aria-keyshortcuts` on the control.
 */
export function ShortcutHint({
  alwaysVisible = false,
  className,
  keys,
  tone = "on-control",
}: {
  alwaysVisible?: boolean;
  className?: string;
  keys: readonly string[];
  tone?: ShortcutHintTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5",
        !alwaysVisible && "hidden sm:inline-flex pointer-coarse:hidden",
        className,
      )}
    >
      {keys.map((key, index) => (
        <kbd
          aria-hidden="true"
          className={cn(
            "ui-kbd inline-flex items-center rounded-[4px] px-1 font-sans type-annotation font-medium leading-4",
            toneClasses[tone],
          )}
          key={`${key}-${index}`}
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}
