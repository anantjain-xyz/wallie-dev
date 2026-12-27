/** A count badge's text: the count, or "99+" from 100. */
export function formatBadgeCount(count: number) {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return value >= 100 ? "99+" : String(value);
}
