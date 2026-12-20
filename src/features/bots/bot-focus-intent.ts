/**
 * New bot navigates to the bot it created, which unmounts the Bots button the
 * dialog would return focus to. The dialog leaves this intent instead, and the
 * new bot's chat takes it once on mount and focuses its composer.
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
