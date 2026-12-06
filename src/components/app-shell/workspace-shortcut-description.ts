/**
 * Human-readable description for multi-key chords, e.g. "Shortcut: G then I".
 * Kept in its own tiny module so shell chrome does not pull the shortcut
 * matcher into initial route bundles.
 */
export function shortcutSequenceDescription(keys: readonly string[]) {
  return keys.length > 1 ? `Shortcut: ${keys.join(" then ")}` : undefined;
}
