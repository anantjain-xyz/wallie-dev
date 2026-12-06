export type WorkspaceShortcutSection = "actions" | "navigation" | "page" | "dialogs";

export type RegisteredShortcut = {
  id: string;
  section: WorkspaceShortcutSection;
  label: string;
  /** Keycaps as they should read in the UI, e.g. ["G", "I"] or ["⌘", "↵"]. */
  keys: readonly string[];
  /** Normalized matcher sequence, e.g. ["g", "i"] or ["/"]. */
  sequence: readonly string[];
  /**
   * WAI-ARIA `aria-keyshortcuts` value. Only set for single-key shortcuts:
   * `aria-keyshortcuts` has no ordered multi-key form, so chords expose their
   * sequence through accessible description text instead.
   */
  ariaKeyShortcuts?: string;
  enabled?: boolean;
  /** Omitted for reference-only entries (for example ⌘↵ inside a form). */
  onTrigger?: () => void;
};

export const SHORTCUT_CHORD_TIMEOUT_MS = 1_000;

export function shortcutAriaKeyShortcuts(sequence: readonly string[]) {
  return sequence.length === 1 ? sequence[0] : undefined;
}

/**
 * Human-readable description for multi-key chords, e.g. "Shortcut: G then I".
 * Used as accessible description text because `aria-keyshortcuts` cannot
 * express an ordered sequence.
 */
export function shortcutSequenceDescription(keys: readonly string[]) {
  return keys.length > 1 ? `Shortcut: ${keys.join(" then ")}` : undefined;
}

export function normalizeShortcutKey(event: Pick<KeyboardEvent, "key">) {
  const { key } = event;
  return key.length === 1 && /[A-Za-z]/u.test(key) ? key.toLowerCase() : key;
}

export function shouldIgnoreShortcutEvent(
  event: Pick<
    KeyboardEvent,
    "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "metaKey" | "repeat"
  >,
) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  );
}

const EDITABLE_ROLE_SELECTOR =
  '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],[role="combobox"],[role="searchbox"]';

/**
 * Inputs that do not accept free text. They can keep shortcuts live so the
 * shortcuts dialog's own checkbox can toggle `?` closed while focused.
 */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function isEditableShortcutTarget(target: EventTarget | null) {
  if (!target || typeof target !== "object") return false;
  const element = target as HTMLElement;
  if (typeof element.closest !== "function") return false;
  const tag = element.tagName;
  if (tag === "INPUT") {
    const type = (element as HTMLInputElement).type?.toLowerCase() || "text";
    if (!NON_TEXT_INPUT_TYPES.has(type)) return true;
  }
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable) return true;
  return Boolean(element.closest(EDITABLE_ROLE_SELECTOR));
}

const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';

export function hasOpenBlockingOverlay(
  overlayRoot: ParentNode | null | undefined,
  { allowShortcutsDialog = false }: { allowShortcutsDialog?: boolean } = {},
) {
  if (!overlayRoot || typeof overlayRoot.querySelectorAll !== "function") return false;
  for (const node of Array.from(overlayRoot.querySelectorAll(BLOCKING_OVERLAY_SELECTOR))) {
    if (allowShortcutsDialog && node.closest("[data-wallie-shortcuts-dialog]")) continue;
    return true;
  }
  return false;
}

export function isShortcutEnabled(shortcut: Pick<RegisteredShortcut, "enabled">) {
  return shortcut.enabled !== false;
}

/**
 * Small chord state machine: a two-key sequence arms on its prefix, then either
 * completes, resets on an unmapped second key, or expires after the timeout.
 * Kept free of React so the timing rules can be unit-tested directly.
 */
export class WorkspaceShortcutMatcher {
  private pending: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly timeoutMs: number;
  private readonly onPendingChange?: (pending: string | null) => void;

  constructor({
    onPendingChange,
    timeoutMs = SHORTCUT_CHORD_TIMEOUT_MS,
  }: {
    onPendingChange?: (pending: string | null) => void;
    timeoutMs?: number;
  } = {}) {
    this.onPendingChange = onPendingChange;
    this.timeoutMs = timeoutMs;
  }

  get pendingPrefix() {
    return this.pending;
  }

  reset() {
    this.clearTimer();
    this.setPending(null);
  }

  dispatch(
    key: string,
    shortcuts: readonly RegisteredShortcut[],
  ): RegisteredShortcut | "pending" | null {
    const enabled = shortcuts.filter(isShortcutEnabled);

    if (this.pending !== null) {
      const prefix = this.pending;
      this.clearTimer();
      this.setPending(null);
      return (
        enabled.find(
          (shortcut) =>
            shortcut.sequence.length === 2 &&
            shortcut.sequence[0] === prefix &&
            shortcut.sequence[1] === key,
        ) ?? null
      );
    }

    const direct = enabled.find(
      (shortcut) => shortcut.sequence.length === 1 && shortcut.sequence[0] === key,
    );
    if (direct) return direct;

    const hasChord = enabled.some(
      (shortcut) => shortcut.sequence.length === 2 && shortcut.sequence[0] === key,
    );
    if (hasChord) {
      this.arm(key);
      return "pending";
    }

    return null;
  }

  private arm(prefix: string) {
    this.clearTimer();
    this.setPending(prefix);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.setPending(null);
    }, this.timeoutMs);
    const maybeUnref = this.timer as unknown as { unref?: () => void };
    maybeUnref.unref?.();
  }

  private clearTimer() {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private setPending(value: string | null) {
    if (this.pending === value) return;
    this.pending = value;
    this.onPendingChange?.(value);
  }
}
