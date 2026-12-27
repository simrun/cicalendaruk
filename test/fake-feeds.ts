// Pretends to be Google Calendar and Bookwhen. All events are made up.
import { feedNames, feeds, type FeedName } from "../src/config.ts";

export interface FakeEvent {
  uid: string;
  /** Property lines, such as "SUMMARY:Jam". */
  lines: string[];
}

export type Fault =
  | "captcha"
  | "captcha with a success status"
  | "cut off"
  | "error"
  | "unreachable";

const HOST = "https://feeds.test/";

const DAYLIGHT = "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU";
const STANDARD = "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU";

export class FakeFeeds {
  readonly events = new Map<FeedName, FakeEvent[]>();
  /** What goes wrong, for some or all locations. */
  fault: Fault | undefined;
  faultyFeeds: FeedName[] = [...feedNames];
  /** Every feed that was fetched, in order. */
  requests: FeedName[] = [];
  /** Whether Google's feeds define a time zone other than London's. */
  definesParis = true;
  /** How long each response takes, in milliseconds. */
  delay = 0;
  /** Changes on every fetch, like the real ones do. */
  #fetches = 0;

  constructor() {
    for (const name of feedNames) this.events.set(name, []);
  }

  static get secrets(): Record<string, string> {
    return Object.fromEntries(
      feedNames.map((name) => [feeds[name].secret, `${HOST}${name}.ics`]),
    );
  }

  /** Replaces fetch, so that tests can't contact the real feeds. */
  install(): void {
    globalThis.fetch = async (input, init) => {
      const { url } = new Request(input, init);
      const name = url.slice(HOST.length, -".ics".length) as FeedName;
      if (!url.startsWith(HOST) || !this.events.has(name)) {
        throw new Error(`Tests must not contact ${url}`);
      }
      this.requests.push(name);
      await new Promise((resolve) => setTimeout(resolve, this.delay));
      return this.#respond(name);
    };
  }

  #respond(name: FeedName): Response {
    const fault = this.faultyFeeds.includes(name) ? this.fault : undefined;
    const captcha = "<html><body>Our systems have detected unusual traffic";
    switch (fault) {
      case "captcha":
        return new Response(captcha, { status: 429 });
      case "captcha with a success status":
        return new Response(captcha);
      case "cut off":
        return new Response(this.text(name).slice(0, -20));
      case "error":
        return new Response("Server error", { status: 500 });
      case "unreachable":
        throw new TypeError("Network connection lost");
    }
    return new Response(this.text(name), {
      headers: { "Content-Type": "text/calendar; charset=utf-8" },
    });
  }

  text(name: FeedName): string {
    this.#fetches++;
    const stamp = new Date(Date.UTC(2026, 11, 1) + this.#fetches * 1000)
      .toISOString()
      .replace(/[-:]|\.\d+/g, "");
    const isGoogle = feeds[name].source === "google";
    const events = (this.events.get(name) ?? []).map(({ uid, lines }) =>
      isGoogle
        ? [
            "BEGIN:VEVENT",
            ...lines.slice(0, 1),
            `DTSTAMP:${stamp}`,
            `UID:${uid}`,
            ...lines.slice(1),
            "STATUS:CONFIRMED",
            "TRANSP:OPAQUE",
            "END:VEVENT",
          ]
        : [
            "BEGIN:VEVENT",
            `DTSTAMP:${stamp}`,
            `UID:${uid}`,
            ...lines,
            "END:VEVENT",
          ],
    );
    // Google sends events in a different order each time.
    if (isGoogle && events.length) {
      const middle = this.#fetches % events.length;
      events.push(...events.splice(0, middle).reverse());
    }
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      isGoogle
        ? "PRODID:-//Google Inc//Google Calendar 70.9054//EN"
        : "PRODID:-//Bookwhen//Bookwhen Events v1.0//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:Sample",
      "X-WR-TIMEZONE:Europe/London",
      ...zone("Europe/London", "+0000", "+0100", isGoogle),
      ...(isGoogle && this.definesParis
        ? zone("Europe/Paris", "+0100", "+0200", true)
        : []),
      ...events.flat(),
      "END:VCALENDAR",
      "",
    ]
      .map(fold)
      .join("\r\n");
  }
}

/** Bookwhen only defines the most recent clock changes. */
function zone(
  id: string,
  winter: string,
  summer: string,
  complete: boolean,
): string[] {
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${id}`,
    "BEGIN:DAYLIGHT",
    `TZOFFSETFROM:${winter}`,
    `TZOFFSETTO:${summer}`,
    `DTSTART:${complete ? "19700329" : "20270328"}T010000`,
    DAYLIGHT,
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    `TZOFFSETFROM:${summer}`,
    `TZOFFSETTO:${winter}`,
    `DTSTART:${complete ? "19701025" : "20261025"}T020000`,
    STANDARD,
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

/** Splits long lines, as the format requires. */
function fold(line: string): string {
  return line.replace(/(.{74})(?=.)/gu, "$1\r\n ");
}

/** A one-off event, with times as in the format, such as 20261216T190000Z. */
export function event(
  uid: string,
  title: string,
  start: string,
  end: string,
  ...extra: string[]
): FakeEvent {
  const time = (name: string, value: string) =>
    value.length === 8
      ? `${name};VALUE=DATE:${value}`
      : value.endsWith("Z")
        ? `${name}:${value}`
        : `${name};TZID=Europe/London:${value}`;
  return {
    uid,
    lines: [
      time("DTSTART", start),
      time("DTEND", end),
      ...extra,
      `SUMMARY:${title}`,
    ],
  };
}

/** An event as Bookwhen writes them, for 2 hours on a given day. */
export function bookwhenEvent(
  account: string,
  id: string,
  title: string,
  day: string,
  time = "19:00",
): FakeEvent {
  const [hour, minute] = time.split(":");
  const page = `ev-${id}-${day}${hour}${minute}00`;
  return event(
    `bwnp-${account}-${page}`,
    title,
    `${day}T${hour}${minute}00`,
    `${day}T${String(Number(hour) + 2).padStart(2, "0")}${minute}00`,
    "DESCRIPTION:A class\\, then a jam.\\nAll welcome",
    `URL;VALUE=URI:https://bookwhen.com/${account}/e/${page}`,
  );
}

/** Weekly on Wednesdays at 7pm, with one date cancelled and one moved. */
export function weeklySeries(): FakeEvent[] {
  return [
    event(
      "series@google.com",
      "Weekly class",
      "20261202T190000",
      "20261202T210000",
      "RRULE:FREQ=WEEKLY;UNTIL=20270113T235959Z;BYDAY=WE",
      "EXDATE;TZID=Europe/London:20261223T190000",
      'DESCRIPTION:Details: <a href="https://example.com/class?a=1&amp;b=2">here</a><br>',
    ),
    event(
      "series@google.com",
      "Weekly class (new time)",
      "20261217T200000",
      "20261217T220000",
      "RECURRENCE-ID;TZID=Europe/London:20261216T190000",
    ),
  ];
}
