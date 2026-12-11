const revisionDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** `Nov 28, 2026`, in UTC so the server and the browser agree. */
export function formatRevisionDate(createdAt: string) {
  return revisionDate.format(new Date(createdAt));
}
