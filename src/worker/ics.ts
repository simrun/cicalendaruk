import ICAL from "ical.js";

import type { Occurrence } from "../api.ts";
import type { CalendarEvent, FeedName } from "../config.ts";
import { findLink } from "./links.ts";
import { fromWall, isTimeZone, LONDON, toWall, wallToString } from "./time.ts";

const DAY = 24 * 60 * 60 * 1000;

export function isCompleteCalendar(text: string): boolean {
  return (
    /^\s*BEGIN:VCALENDAR\s/i.test(text.slice(0, 1000)) &&
    /\sEND:VCALENDAR\s*$/i.test(text.slice(-1000))
  );
}

export interface SplitCalendar {
  /**
   * Text of each event, by UID. A repeating event is grouped with its changed
   * dates. Leaves out DTSTAMP, and doesn't depend on the order in the feed, so
   * it only differs if somebody edited the event.
   */
  events: Map<string, string>;
  /** Definitions of time zones other than London's, by name. */
  timeZones: Record<string, string>;
}

/**
 * Splits a calendar into events without parsing them, since that would take
 * about 30 times longer and most haven't changed since the last fetch.
 */
export function splitCalendar(text: string): SplitCalendar {
  const blocks = new Map<string, string[]>();
  for (const block of componentsNamed("VEVENT", text)) {
    // Nested components, such as alarms, can have their own UID.
    const nested = block.indexOf("\nBEGIN:");
    const own = nested < 0 ? block : block.slice(0, nested + 1);
    const uid =
      /\nUID(?:;[^:\r\n]*)?:(.*(?:\r?\n[ \t].*)*)/i
        .exec(own)?.[1]
        .replace(/\r?\n[ \t]/g, "")
        .trim() ||
      // It's required, but don't lose events if some app leaves it out.
      `missing-${/\nDTSTART.*/i.exec(own)?.[0].trim()}`;
    const withoutStamp = block.replace(/\nDTSTAMP[^\n]*(?=\n)/i, "");
    const group = blocks.get(uid);
    if (group) group.push(withoutStamp);
    else blocks.set(uid, [withoutStamp]);
  }

  const events = new Map<string, string>();
  for (const [uid, group] of blocks) {
    events.set(uid, group.length > 1 ? group.sort().join("") : group[0]);
  }

  const timeZones: Record<string, string> = {};
  for (const block of componentsNamed("VTIMEZONE", text)) {
    const id = /\nTZID(?:;[^:\r\n]*)?:(.*)/i.exec(block)?.[1].trim();
    if (id && id !== LONDON) timeZones[id] = withCrlf(block);
  }
  return { events, timeZones };
}

/** Each includes its final newline. Lines of text can't start with BEGIN. */
function* componentsNamed(name: string, text: string): Generator<string> {
  const begin = `\nBEGIN:${name}`;
  const end = `\nEND:${name}`;
  for (let position = 0; ;) {
    const start = text.indexOf(begin, position);
    if (start < 0) return;
    const last = text.indexOf(end, start);
    if (last < 0) return;
    position = text.indexOf("\n", last + 1);
    if (position < 0) position = text.length;
    yield text.slice(start + 1, position + 1);
  }
}

function withCrlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

export interface ProcessedEvent {
  /** For filters. */
  event: CalendarEvent;
  occurrences: Occurrence[];
  /** VEVENT text for subscriptions, or empty if it has no dates. */
  ics: string;
  /** When its last date starts and ends. */
  lastStart: number;
  lastEnd: number;
  /** It repeats beyond the horizon, so needs processing again later. */
  continues: boolean;
}

/** Keep the latest dates, if there are more than this. */
const MAX_OCCURRENCES = 2000;
/** Stops a rule such as "every second" from running for ever. */
const MAX_STEPS = 10_000; // 27 years of a daily event

/**
 * Parses an event, and works out its dates up to `horizon`.
 * @param text From splitCalendar.
 * @param changedAt When it last changed, which subscriptions must include.
 */
export function processEvent(
  text: string,
  feed: FeedName,
  changedAt: number,
  horizon: number,
): ProcessedEvent {
  const [, , components] = ICAL.parse(
    `BEGIN:VCALENDAR\r\n${text}END:VCALENDAR`,
  ) as JCalComponent;
  const versions = components.filter(([name]) => name === "vevent").map(read);
  // There should only be one, but don't lose any if two share an ID.
  const mains = versions.filter((version) => !version.recurrenceId);
  const changedDates = versions.filter((version) => version.recurrenceId);
  const main = mains[0] ?? changedDates[0];
  if (!main) throw new Error("No event found");

  const occurrences: Occurrence[] = [];
  let lastStart = -Infinity;
  let lastEnd = -Infinity;
  const add = (version: Version, wall: number) => {
    const start = inLondon(wall, version);
    const end = inLondon(wall + version.duration, version);
    lastStart = Math.max(lastStart, fromWall(start, LONDON));
    lastEnd = Math.max(lastEnd, fromWall(end, LONDON));
    occurrences.push({
      title: version.title,
      start: wallToString(start, version.isDate),
      ...(end > start && { end: wallToString(end, version.isDate) }),
      ...(version.url && { url: version.url }),
    });
  };

  let continues = false;
  let lastMainStart = main.wall;
  for (const version of mains) {
    // Changed dates replace the date they were originally on.
    const replaced = new Set(version.excluded);
    for (const { recurrenceId } of changedDates) {
      replaced.add(wallIn(recurrenceId!, version));
    }
    const dates = repeats(version, horizon);
    continues ||= dates.continues;
    if (version === main) lastMainStart = dates.walls.at(-1) ?? main.wall;
    if (version.cancelled) continue;
    for (const wall of dates.walls) {
      if (!replaced.has(wall)) add(version, wall);
    }
  }
  for (const version of changedDates) {
    if (!version.cancelled) add(version, version.wall);
  }

  const firstStart = fromWall(inLondon(main.wall, main), LONDON);
  const firstEnd = fromWall(inLondon(main.wall + main.duration, main), LONDON);
  const span =
    main.duration +
    (main.rules.some((rule) => rule.freq === "DAILY")
      ? lastMainStart - main.wall
      : 0);
  const stamp = new Date(changedAt).toISOString().replace(/[-:]|\.\d+/g, "");

  return {
    event: {
      title: main.title,
      description: main.description,
      location: main.location,
      url: main.url,
      start: new Date(firstStart),
      end: new Date(firstEnd),
      days: countDays(main, span),
      recurring: main.rules.length > 0 || main.extra.length > 0,
      feed,
    },
    occurrences,
    ics: occurrences.length
      ? withCrlf(text).replace(
          /^BEGIN:VEVENT\r\n/gim,
          `BEGIN:VEVENT\r\nDTSTAMP:${stamp}\r\n`,
        )
      : "",
    lastStart: Number.isFinite(lastStart) ? lastStart : firstStart,
    lastEnd: Number.isFinite(lastEnd) ? lastEnd : firstEnd,
    continues,
  };
}

type JCalProperty = [
  name: string,
  parameters: Record<string, string>,
  type: string,
  ...values: unknown[],
];
type JCalComponent = [string, JCalProperty[], JCalComponent[]];

interface Moment {
  wall: number;
  isDate: boolean;
  timeZone: string;
}

/** An event, or a changed date of one. */
interface Version extends Moment {
  title: string;
  description: string;
  location: string;
  url?: string;
  duration: number;
  cancelled: boolean;
  recurrenceId?: Moment;
  rules: { freq: string; until?: string }[];
  /** Added and removed dates, as wall times. */
  extra: number[];
  excluded: number[];
}

function read([, properties]: JCalComponent): Version {
  const all = (name: string) => properties.filter((p) => p[0] === name);
  const text = (name: string) => String(all(name)[0]?.[3] ?? "");
  const moments = (name: string) =>
    all(name).flatMap(([, parameters, , ...values]) =>
      values.map((value) => readMoment(String(value), parameters.tzid)),
    );

  const [start] = moments("dtstart");
  if (!start) throw new Error("Event has no start");
  const [end] = moments("dtend");
  let duration = start.isDate ? DAY : 0;
  if (end) {
    duration = wallIn(end, start) - start.wall;
  } else if (text("duration")) {
    duration = ICAL.Duration.fromString(text("duration")).toSeconds() * 1000;
  }

  const title = text("summary");
  const description = text("description");
  const location = text("location");
  return {
    ...start,
    title,
    description,
    location,
    url: findLink({ url: text("url"), location, description }),
    duration: Math.max(0, duration),
    cancelled: text("status").toUpperCase() === "CANCELLED",
    recurrenceId: moments("recurrence-id")[0],
    rules: all("rrule").map((p) => p[3] as Version["rules"][number]),
    extra: moments("rdate").map((moment) => wallIn(moment, start)),
    excluded: moments("exdate").map((moment) => wallIn(moment, start)),
  };
}

function readMoment(value: string, tzid: string | undefined): Moment {
  const isDate = !value.includes("T");
  const isUtc = value.endsWith("Z");
  const wall = Date.parse(isDate || isUtc ? value : value + "Z");
  if (Number.isNaN(wall)) throw new Error("Invalid date");
  // Look zones up by name, instead of using the definitions in the feed:
  // Bookwhen's only cover the most recent clock change onwards, so give the
  // wrong time for older events.
  const timeZone = isUtc ? "UTC" : tzid && isTimeZone(tzid) ? tzid : LONDON;
  return { wall, isDate, timeZone };
}

/** Converts a time to the time zone of another. Dates don't have one. */
function wallIn(moment: Moment, other: Moment): number {
  if (moment.isDate || other.isDate || moment.timeZone === other.timeZone) {
    return moment.wall;
  }
  return toWall(fromWall(moment.wall, moment.timeZone), other.timeZone);
}

function inLondon(wall: number, { isDate, timeZone }: Moment): number {
  return wallIn({ wall, isDate, timeZone }, { ...londonTime, isDate });
}
const londonTime = { wall: 0, isDate: false, timeZone: LONDON };

/**
 * The wall times an event starts at. There can be none: when someone deletes a
 * whole series by choosing "this and following events" on its first date, Google
 * keeps it, with a rule that ends before it starts.
 */
function repeats(
  version: Version,
  horizon: number,
): { walls: number[]; continues: boolean } {
  const walls = new Set(version.extra);
  if (!version.rules.length) walls.add(version.wall);
  let continues = false;
  let steps = 0;
  const start = icalTime(version.wall, version.isDate);
  for (const rule of version.rules) {
    // The library ignores time zones here, so give it local time.
    const until = rule.until && readMoment(rule.until, version.timeZone);
    const dates = ICAL.Recur.fromData({
      ...rule,
      until:
        until &&
        icalTime(wallIn(until, version), until.isDate || version.isDate),
    } as RecurData).iterator(start);
    for (let date = dates.next(); date; date = dates.next()) {
      const wall = Date.UTC(
        date.year,
        date.month - 1,
        date.day,
        date.hour,
        date.minute,
        date.second,
      );
      if (wall > horizon || ++steps > MAX_STEPS) {
        continues = true;
        break;
      }
      walls.add(wall);
    }
  }
  return {
    walls: [...walls].sort((a, b) => a - b).slice(-MAX_OCCURRENCES),
    continues,
  };
}

type RecurData = Parameters<typeof ICAL.Recur.fromData>[0];

function icalTime(wall: number, isDate: boolean): ICAL.Time {
  const date = new Date(wall);
  return new ICAL.Time(
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      isDate,
    },
    ICAL.Timezone.localTimezone,
  );
}

/** How many calendar days it touches. Ending at midnight doesn't count. */
function countDays(moment: Moment, duration: number): number {
  const start = inLondon(moment.wall, moment);
  const end = Math.max(start, inLondon(moment.wall + duration, moment) - 1);
  return Math.floor(end / DAY) - Math.floor(start / DAY) + 1;
}

const LONDON_DEFINITION = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/London",
  "X-LIC-LOCATION:Europe/London",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0000",
  "TZOFFSETTO:+0100",
  "TZNAME:BST",
  "DTSTART:19700329T010000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0000",
  "TZNAME:GMT",
  "DTSTART:19701025T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
  "",
].join("\r\n");

export function calendarHeader(name: string, timeZones: string[]): string {
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//CI Calendar UK//cicalendar.uk//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      `X-WR-CALNAME:${name.replace(/[\\;,]/g, "\\$&")}`,
      "X-WR-TIMEZONE:Europe/London",
      "",
    ].join("\r\n") +
    LONDON_DEFINITION +
    timeZones.join("")
  );
}

export const CALENDAR_FOOTER = "END:VCALENDAR\r\n";
