/** English UTC date formatters, so the server and the browser render the same text. */
const date = { dateStyle: "medium", timeZone: "UTC" } as const;

/** "Nov 28, 2026" */
export const utcDate = new Intl.DateTimeFormat("en-US", date);
/** "Nov 28, 2026, 1:05 PM" */
export const utcDateTime = new Intl.DateTimeFormat("en-US", { ...date, timeStyle: "short" });
/** "Nov 28, 2026, 1:05:09 PM" */
export const utcDateTimeSeconds = new Intl.DateTimeFormat("en-US", {
  ...date,
  timeStyle: "medium",
});
