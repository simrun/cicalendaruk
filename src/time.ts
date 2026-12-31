// "Wall" times are what a clock on the wall says, stored as the number of
// milliseconds that would give the same digits in UTC.

export const LONDON = "Europe/London";

const formats = new Map<string, Intl.DateTimeFormat>();

function format(timeZone: string): Intl.DateTimeFormat {
  let result = formats.get(timeZone);
  if (!result) {
    result = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(timeZone, result);
  }
  return result;
}

export function isTimeZone(name: string): boolean {
  try {
    format(name);
    return true;
  } catch {
    return false;
  }
}

export function toWall(time: number, timeZone: string): number {
  if (timeZone === "UTC") return time;
  const parts: Record<string, number> = {};
  for (const { type, value } of format(timeZone).formatToParts(time)) {
    parts[type] = Number(value);
  }
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

export function fromWall(wall: number, timeZone: string): number {
  if (timeZone === "UTC") return wall;
  // Guess using the offset at about the right time, then correct it in case the
  // clocks change in between.
  const guess = wall - (toWall(wall, timeZone) - wall);
  return wall - (toWall(guess, timeZone) - guess);
}

/** "2026-12-26T18:30:00", or "2026-12-26" for a date. */
export function wallToString(wall: number, isDate: boolean): string {
  return new Date(wall).toISOString().slice(0, isDate ? 10 : 19);
}
