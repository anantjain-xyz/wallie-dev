import type { ReactNode } from "react";

import { ShortcutHint, shortcutSequenceDescription } from "@/components/ui/shortcut-hint";

// Shared by the shell's placeholder (bot-nav.tsx) and the list loaded after
// the page (bot-nav-row.tsx), so both show the default bot's chord the same way.

/** A row's description with the chord that opens it, keeping its preview line. */
export function withShortcutDescription(
  line: string | undefined,
  keys: readonly string[] | undefined,
) {
  const shortcut = keys ? shortcutSequenceDescription(keys) : undefined;
  if (!shortcut) return line;
  if (!line) return shortcut;
  return `${line}${/[.!?…]$/.test(line) ? "" : "."} ${shortcut}`;
}

/** The heading's label: the icon, "Bots" and, with shortcuts on, the default bot's chord. */
export function BotNavHeading({
  icon,
  shortcutKeys,
}: {
  icon: ReactNode;
  shortcutKeys?: readonly string[];
}) {
  return (
    <span>
      {icon}
      Bots
      {shortcutKeys?.length ? <ShortcutHint keys={shortcutKeys} tone="on-control" /> : null}
    </span>
  );
}
