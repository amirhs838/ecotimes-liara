export const POST_TIME_ZONE = "Asia/Tehran";

const inputFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: POST_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Gregorian wall time for the admin's datetime-local input, always in Tehran. */
export function toPostDateTimeInput(date: Date): string {
  const parts = Object.fromEntries(
    inputFormatter.formatToParts(date).map(({ type, value }) => [type, value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Convert Tehran wall time to a UTC instant without using the device timezone. */
export function postDateTimeInputToIso(value: string): string {
  const wallTime = Date.parse(`${value}:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) || !Number.isFinite(wallTime)) {
    throw new RangeError("Invalid publication time");
  }

  let instant = wallTime;
  // Resolve the IANA offset at this date, including historical daylight saving.
  for (let attempt = 0; attempt < 3; attempt++) {
    const localTime = Date.parse(`${toPostDateTimeInput(new Date(instant))}:00Z`);
    const corrected = wallTime - (localTime - instant);
    if (corrected === instant) break;
    instant = corrected;
  }

  const date = new Date(instant);
  if (toPostDateTimeInput(date) !== value) {
    throw new RangeError("Invalid publication time");
  }
  return date.toISOString();
}
