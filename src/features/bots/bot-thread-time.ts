/**
 * Times in the conversation. Before hydration the page shows them in UTC with
 * a fixed locale, so the server's HTML matches the first client render; once
 * hydrated it switches to the reader's own zone and locale (as `TimeDisplay`
 * does).
 */

const fixed = {
  day: new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    weekday: "long",
    timeZone: "UTC",
  }),
  dayYear: new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    weekday: "long",
    year: "numeric",
  }),
  clock: new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
};

let local: typeof fixed | null = null;
function localFormats() {
  local ??= {
    day: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", weekday: "long" }),
    dayYear: new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
      weekday: "long",
      year: "numeric",
    }),
    clock: new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }),
  };
  return local;
}

function parts(ms: number, inLocal: boolean) {
  const date = new Date(ms);
  return inLocal
    ? [date.getFullYear(), date.getMonth(), date.getDate()]
    : [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
}

/** The calendar day of a timestamp, as `YYYY-M-D`, in local time or UTC. */
export function botDayOf(iso: string, inLocal: boolean) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? parts(ms, inLocal).join("-") : "";
}

/** "Today", "Yesterday", or the weekday and date (with the year when it is not this year). */
export function botDayLabel(iso: string, nowMs: number, inLocal: boolean) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const [year, month, day] = parts(ms, inLocal) as [number, number, number];
  const [nowYear, nowMonth, nowDay] = parts(nowMs, inLocal) as [number, number, number];
  const days = Math.round(
    (Date.UTC(nowYear, nowMonth, nowDay) - Date.UTC(year, month, day)) / 86_400_000,
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const formats = inLocal ? localFormats() : fixed;
  return (year === nowYear ? formats.day : formats.dayYear).format(ms);
}

/** The time of day, such as "3:30 PM". */
export function botClockTime(iso: string, inLocal: boolean) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return (inLocal ? localFormats() : fixed).clock.format(ms);
}
