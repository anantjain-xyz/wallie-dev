import { cn } from "@/lib/utils";

/** Human-readable description for ordered multi-key chords (e.g. "Shortcut: G then I"). */
export function shortcutSequenceDescription(keys: readonly string[]) {
  return keys.length > 1 ? `Shortcut: ${keys.join(" then ")}` : undefined;
}

export type ShortcutHintTone = "on-primary" | "on-control" | "on-tooltip" | "dialog";

const toneClasses: Record<ShortcutHintTone, string> = {
  "on-primary": "bg-current/15 text-current",
  "on-control": "border border-border bg-control-muted text-muted",
  "on-tooltip": "bg-current/15 text-current",
  dialog:
    "min-w-5 justify-center border border-border-strong bg-control-muted px-1.5 py-0.5 font-mono text-foreground",
};

/**
 * Decorative keycap badges. By default the visible glyphs are `aria-hidden`;
 * controls expose the binding semantically with `aria-keyshortcuts`. Pass
 * `accessible` for informational presentations (the shortcuts dialog and the
 * chord indicator) where the keys themselves are the content.
 */
export function ShortcutHint({
  accessible = false,
  alwaysVisible = false,
  className,
  keys,
  label,
  tone = "on-control",
}: {
  accessible?: boolean;
  alwaysVisible?: boolean;
  className?: string;
  keys: readonly string[];
  label?: string;
  tone?: ShortcutHintTone;
}) {
  return (
    <span
      aria-hidden={accessible ? undefined : true}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5",
        !alwaysVisible && "hidden sm:inline-flex pointer-coarse:hidden",
        className,
      )}
    >
      {accessible ? <span className="sr-only">{label ?? keys.join(" then ")}</span> : null}
      {keys.map((key, index) => (
        <kbd
          aria-hidden="true"
          className={cn(
            "ui-kbd inline-flex items-center rounded-content px-1 font-sans type-annotation font-medium leading-4",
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
