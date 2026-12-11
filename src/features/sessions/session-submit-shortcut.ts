export const SESSION_SUBMIT_KEY_SHORTCUTS = "Meta+Enter Control+Enter";

export function isSessionSubmitShortcut(event: Pick<KeyboardEvent, "ctrlKey" | "key" | "metaKey">) {
  return (event.metaKey || event.ctrlKey) && event.key === "Enter";
}

/** The submit shortcut as its keys are printed on the given `navigator.platform`. */
export function sessionSubmitShortcutHint(platform: string) {
  return /mac|iphone|ipad|ipod/i.test(platform) ? "⌘↵" : "Ctrl ↵";
}
