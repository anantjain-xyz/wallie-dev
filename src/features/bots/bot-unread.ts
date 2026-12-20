/**
 * Whether a stored message counts toward the owner's unread badge. Keep in step
 * with `internal.bot_unread_count`: anything the owner did not write that ends
 * a reply or asks for attention (a final answer or failure notice, a card, a
 * session-event notice); never tool steps or card resolutions.
 *
 * Dependency-free: the nav badge loads it on every workspace page.
 */
export function botMessageCountsAsUnread(row: {
  author: string;
  kind: string;
  payload: unknown;
}): boolean {
  if (row.author === "user") return false;
  if (row.kind === "card") return true;
  const payload =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};
  if ((row.kind === "message" || row.kind === "notice") && payload.final === true) return true;
  return row.kind === "notice" && payload.code === "session_event";
}

/** The badge's text: the count, or "99+" from 100. */
export function formatBotUnreadCount(count: number) {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return value >= 100 ? "99+" : String(value);
}
