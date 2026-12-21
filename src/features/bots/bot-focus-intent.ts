/**
 * New bot navigates to the bot it created, where the member's next step is to
 * write to it, not to go back to the sidebar's "+" that opened the dialog
 * (which the phone drawer unmounts as it closes). The dialog leaves this
 * intent, and the new bot's chat takes it once on mount and focuses its
 * composer.
 */
let pendingComposerFocus: string | null = null;

export function requestComposerFocus(botId: string) {
  pendingComposerFocus = botId;
}

export function takeComposerFocus(botId: string) {
  if (pendingComposerFocus !== botId) return false;
  pendingComposerFocus = null;
  return true;
}
