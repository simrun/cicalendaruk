/** Combines several ICS calendars into one with the given name. */
export function mergeIcs(name: string, calendars: string[]): string {
  const timezones = new Map<string, string[]>();
  const others: string[] = [];

  for (const calendar of calendars) {
    for (const component of topLevelComponents(calendar)) {
      if (component[0].toUpperCase() === "BEGIN:VTIMEZONE") {
        // Each calendar defines the timezones it uses, but a merged calendar
        // must only define each one once.
        const id = component.find((line) => /^TZID[:;]/i.test(line)) ?? "";
        if (!timezones.has(id)) timezones.set(id, component);
      } else {
        // Append one by one, as push(...component) could exceed the maximum
        // number of arguments.
        for (const line of component) others.push(line);
      }
    }
  }

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CI Calendar UK//cicalendar.uk//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    "X-WR-TIMEZONE:Europe/London",
    ...[...timezones.values()].flat(),
    ...others,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/**
 * Returns the lines of each component (event, timezone etc) directly inside the
 * calendar. Folded lines are left folded, since continuation lines start with a
 * space so can't be mistaken for BEGIN or END.
 */
function topLevelComponents(calendar: string): string[][] {
  const components: string[][] = [];
  let current: string[] = [];
  let depth = 0; // 1 is directly inside VCALENDAR.

  for (const line of calendar.split(/\r?\n/)) {
    if (/^BEGIN:/i.test(line)) depth++;
    if (depth >= 2) current.push(line);
    if (/^END:/i.test(line)) {
      depth--;
      if (depth === 1) {
        components.push(current);
        current = [];
      }
    }
  }
  return components;
}

function escapeText(text: string): string {
  return text.replace(/[\\;,]/g, "\\$&");
}
