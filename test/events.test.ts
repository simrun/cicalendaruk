// Reading events, without running the site.
import assert from "node:assert/strict";
import { test } from "node:test";

import { findSubscription, subscriptions } from "../src/config.ts";
import { fromWall, LONDON, toWall, wallToString } from "../src/time.ts";
import {
  isCompleteCalendar,
  processEvent,
  splitCalendar,
} from "../src/worker/ics.ts";
import { findLink } from "../src/worker/links.ts";
import {
  event,
  FakeFeeds,
  weeklySeries,
  type FakeEvent,
} from "./fake-feeds.ts";

const HORIZON = Date.parse("2028-01-15T00:00:00Z");
const CHANGED = Date.parse("2026-12-01T09:30:00Z");

function process(...events: FakeEvent[]) {
  const feeds = new FakeFeeds();
  feeds.events.set("bristol-manual", events);
  const groups = splitCalendar(feeds.text("bristol-manual")).events;
  assert.equal(groups.size, 1);
  const [text] = groups.values();
  return processEvent(text, "bristol-manual", CHANGED, HORIZON);
}

function startsOf(...events: FakeEvent[]): string[] {
  return process(...events)
    .occurrences.map(({ start }) => start)
    .sort();
}

test("events compare equal whatever their order and DTSTAMP", () => {
  const feeds = new FakeFeeds();
  feeds.events.set("bristol-manual", [
    ...weeklySeries(),
    event("a@google.com", "Jam", "20261216T190000Z", "20261216T210000Z"),
    event("b@google.com", "Class", "20261217T190000Z", "20261217T210000Z"),
  ]);
  const [one, two] = [1, 2].map(() => feeds.text("bristol-manual"));
  assert.notEqual(one, two);
  const [a, b] = [one, two].map((text) => splitCalendar(text).events);
  assert.equal(a.size, 3);
  for (const [uid, text] of a) assert.equal(b.get(uid), text);
});

test("splitting copes with alarms, long IDs, and events without an ID", () => {
  const text = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART:20261216T190000Z",
    "BEGIN:VALARM",
    "UID:alarm",
    "END:VALARM",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:one-",
    " two",
    "DTSTART:20261216T190000Z",
    "DESCRIPTION:Not the end:",
    " END:VEVENT",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  assert.deepEqual(
    [...splitCalendar(text).events.keys()],
    ["missing-DTSTART:20261216T190000Z", "one-two"],
  );
});

test("only complete calendars are accepted", () => {
  const text = new FakeFeeds().text("ricknodine");
  assert.ok(isCompleteCalendar(text));
  assert.ok(!isCompleteCalendar(text.slice(0, -20)));
  assert.ok(!isCompleteCalendar("<html>BEGIN:VCALENDAR END:VCALENDAR</html>"));
  assert.ok(!isCompleteCalendar(""));
});

test("times are converted to UK time", () => {
  assert.deepEqual(
    [
      event("a", "Summer", "20260701T180000Z", "20260701T200000Z"),
      event("a", "Winter", "20261216T190000Z", "20261216T210000Z"),
      event("a", "Local", "20260701T190000", "20260701T210000"),
      {
        uid: "a",
        lines: [
          "DTSTART;TZID=Europe/Paris:20260701T200000",
          "DTEND;TZID=Europe/Paris:20260701T220000",
        ],
      },
      { uid: "a", lines: ["DTSTART:20260701T190000", "DURATION:PT2H"] },
    ].map((e) => {
      const [{ start, end }] = process(e).occurrences;
      return `${start} ${end}`;
    }),
    [
      "2026-07-01T19:00:00 2026-07-01T21:00:00",
      "2026-12-16T19:00:00 2026-12-16T21:00:00",
      "2026-07-01T19:00:00 2026-07-01T21:00:00",
      "2026-07-01T19:00:00 2026-07-01T21:00:00",
      "2026-07-01T19:00:00 2026-07-01T21:00:00",
    ],
  );
});

test("conversion is right on each side of a clock change", () => {
  for (const [utc, local] of [
    ["2026-03-29T00:59:59Z", "2026-03-29T00:59:59"],
    ["2026-03-29T01:00:00Z", "2026-03-29T02:00:00"],
    ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00"],
    ["2026-10-25T02:00:00Z", "2026-10-25T02:00:00"],
  ]) {
    const wall = toWall(Date.parse(utc), LONDON);
    assert.equal(wallToString(wall, false), local);
    if (local !== "2026-10-25T01:30:00") {
      assert.equal(fromWall(wall, LONDON), Date.parse(utc));
    }
  }
});

test("repeating events stay at the same time when the clocks change", () => {
  const rule = "RRULE:FREQ=WEEKLY;COUNT=3";
  const expected = [
    "2026-10-18T19:00:00",
    "2026-10-25T19:00:00",
    "2026-11-01T19:00:00",
  ];
  assert.deepEqual(
    startsOf(event("a", "Jam", "20261018T190000", "20261018T210000", rule)),
    expected,
  );
});

test("a series has its cancelled and moved dates", () => {
  assert.deepEqual(startsOf(...weeklySeries()), [
    "2026-12-02T19:00:00",
    "2026-12-09T19:00:00",
    "2026-12-17T20:00:00",
    "2026-12-30T19:00:00",
    "2027-01-06T19:00:00",
    "2027-01-13T19:00:00",
  ]);
});

test("all-day series have their cancelled and moved dates", () => {
  assert.deepEqual(
    startsOf(
      event(
        "a",
        "Weekend",
        "20261205",
        "20261207",
        "RRULE:FREQ=WEEKLY;UNTIL=20261226",
        "EXDATE;VALUE=DATE:20261212",
      ),
      event(
        "a",
        "Moved",
        "20261220",
        "20261222",
        "RECURRENCE-ID;VALUE=DATE:20261219",
      ),
    ),
    ["2026-12-05", "2026-12-20", "2026-12-26"],
  );
});

test("moved dates can be given in UTC", () => {
  const [series, moved] = weeklySeries();
  moved.lines[2] = "RECURRENCE-ID:20261216T190000Z";
  assert.equal(startsOf(series, moved).length, 6);
});

test("a changed date appears even without the rest of its series", () => {
  assert.deepEqual(startsOf(weeklySeries()[1]), ["2026-12-17T20:00:00"]);
});

test("two events that share an ID are both kept", () => {
  assert.deepEqual(
    startsOf(
      event("a", "One", "20260701T190000", "20260701T210000"),
      event("a", "Two", "20260702T190000", "20260702T210000"),
    ),
    ["2026-07-01T19:00:00", "2026-07-02T19:00:00"],
  );
});

test("a rule's last date is included if it's before the end time", () => {
  const until = (time: string) =>
    startsOf(
      event(
        "a",
        "Class",
        "20260701T190000",
        "20260701T210000",
        `RRULE:FREQ=WEEKLY;UNTIL=${time}`,
      ),
    ).length;
  assert.equal(until("20260708T180000Z"), 2); // 7pm in summer time
  assert.equal(until("20260708T175959Z"), 1);
});

test("a series that ends before it starts has no dates", () => {
  // Google does this if you delete all future events from the first one.
  const result = process(
    event(
      "a",
      "Deleted",
      "20260604T190000",
      "20260604T210000",
      "RRULE:FREQ=WEEKLY;UNTIL=20260604T165959Z",
    ),
  );
  assert.deepEqual(result.occurrences, []);
  assert.equal(result.ics, "");
});

test("repeating for ever stops at the horizon", () => {
  const rule = "RRULE:FREQ=MONTHLY;BYDAY=2SU";
  const forever = process(
    event("a", "Jam", "20261213T140000", "20261213T170000", rule),
  );
  assert.equal(forever.occurrences.length, 14);
  assert.ok(forever.continues);
  assert.ok(!process(...weeklySeries()).continues);
  const silly = process(
    event(
      "a",
      "Oops",
      "20261213T190000",
      "20261213T200000",
      "RRULE:FREQ=SECONDLY",
    ),
  );
  assert.ok(silly.occurrences.length <= 2000);
  const long = process(
    event("a", "Daily", "20200101", "20200102", "RRULE:FREQ=DAILY"),
  );
  assert.equal(long.occurrences.length, 2000);
  assert.equal(long.occurrences.at(-1)?.start, "2028-01-15");
});

test("extra dates are included, and cancelled events aren't", () => {
  const extra = "RDATE;TZID=Europe/London:20261220T140000";
  assert.deepEqual(
    startsOf(event("a", "Jam", "20261213T140000", "20261213T170000", extra)),
    ["2026-12-13T14:00:00", "2026-12-20T14:00:00"],
  );
  assert.deepEqual(
    startsOf(event("a", "Jam", "20261213", "20261214", "STATUS:CANCELLED")),
    [],
  );
});

test("filters are told about days, repeats and times", () => {
  const describe = (e: FakeEvent) => {
    const { days, recurring, start } = process(e).event;
    return [days, recurring, start.toISOString()];
  };
  assert.deepEqual(
    [
      event("a", "Jam", "20260701T190000", "20260701T210000"),
      event("a", "Until midnight", "20260701T190000", "20260702T000000"),
      event("a", "Party", "20260701T190000", "20260702T010000"),
      event("a", "Festival", "20260701", "20260705"),
      event("a", "Daily", "20260701", "20260702", "RRULE:FREQ=DAILY;COUNT=5"),
      event("a", "Weekly", "20260701", "20260702", "RRULE:FREQ=WEEKLY;COUNT=5"),
    ].map(describe),
    [
      [1, false, "2026-07-01T18:00:00.000Z"],
      [1, false, "2026-07-01T18:00:00.000Z"],
      [2, false, "2026-07-01T18:00:00.000Z"],
      [4, false, "2026-06-30T23:00:00.000Z"],
      [5, true, "2026-06-30T23:00:00.000Z"],
      [1, true, "2026-06-30T23:00:00.000Z"],
    ],
  );
});

test("subscriptions get the original event, stamped with its last change", () => {
  const { ics } = process(...weeklySeries());
  assert.equal(ics.match(/DTSTAMP:20261201T093000Z\r\n/g)?.length, 2);
  assert.equal(ics.match(/UID:series@google\.com\r\n/g)?.length, 2);
  assert.match(ics, /RRULE:FREQ=WEEKLY;UNTIL=20270113T235959Z;BYDAY=WE\r\n/);
  assert.doesNotMatch(ics, /[^\r]\n/);
});

test("links are found in each field", () => {
  const find = (description: string, location = "", url = "") =>
    findLink({ description, location, url });
  const cases: (string | undefined)[][] = [
    [
      find("https://a.example/", "", "https://b.example/"),
      "https://b.example/",
    ],
    [find("https://a.example/", "https://b.example/"), "https://b.example/"],
    [
      find("https://a.example/x", "https://maps.app.goo.gl/x"),
      "https://a.example/x",
    ],
    [find("No link", "https://maps.app.goo.gl/x"), "https://maps.app.goo.gl/x"],
    [find("See www.a.example/x."), "https://www.a.example/x"],
    [find("(https://a.example)"), "https://a.example"],
    // Insecure links are upgraded.
    [find("http://a.example/x"), "https://a.example/x"],
    [find("", "http://a.example/x"), "https://a.example/x"],
    [find("", "", "HTTP://a.example/x"), "https://a.example/x"],
    [find('<a href="http://a.example/x">Book</a>'), "https://a.example/x"],
    [find("", "", "ftp://a.example/x"), undefined],
    [
      find("https://a.example/wiki/101_(number)"),
      "https://a.example/wiki/101_(number)",
    ],
    [
      find("https://google.com/maps/x https://a.example/x"),
      "https://a.example/x",
    ],
    [
      find(
        '<a href="https://a.example/?a=1&amp;b=2">https://a.example/?a=1&amp;b=2</a>',
      ),
      "https://a.example/?a=1&b=2",
    ],
    [find("https://a.exam<wbr />ple/x<br>Next"), "https://a.example/x"],
    [
      find('<a href="https://a.example/?a=1&amp;b=2">Book here</a>'),
      "https://a.example/?a=1&b=2",
    ],
    [find("Nothing", "Studio: 1 High Street"), undefined],
    // Feeds mustn't be able to run code on our site.
    [find("", "javascript:alert(1)", "javascript:alert(1)"), undefined],
    [find('<a href="javascript:alert(1)">x</a>'), undefined],
  ];
  for (const [actual, expected] of cases) assert.equal(actual, expected);
});

test("subscriptions match in any order, and nothing else does", () => {
  const find = (query: string) => findSubscription(new URLSearchParams(query));
  for (const subscription of subscriptions) {
    assert.equal(find(subscription.query), subscription);
  }
  assert.ok(find("restofuk=multiday&london=all"));
  for (const query of [
    "",
    "london",
    "london=some",
    "london=all&restofuk=all",
    "restofuk=multiday",
    "brighton=all&restofuk=multiday",
    "bristol=all&new=1",
    "london=all&london=all",
    "constructor=all",
  ]) {
    assert.equal(find(query), undefined, query);
  }
});

test("every feed has the right secret", () => {
  // Cloudflare already has secrets with these names, so check the spelling.
  assert.deepEqual(Object.keys(FakeFeeds.secrets).sort(), [
    "ICS_URL_BRIGHTON_MOVINGSTILLNESS",
    "ICS_URL_BRISTOL_MANUAL",
    "ICS_URL_CIGOLDSMITHS",
    "ICS_URL_LONDON_MANUAL",
    "ICS_URL_LONDON_MOVINGSTILLNESS",
    "ICS_URL_MARIECHABERT",
    "ICS_URL_MARKRIETEMA",
    "ICS_URL_RICKNODINE",
    "ICS_URL_SOUTHWEST_GLOUCESTERSHIRE_MANUAL",
    "ICS_URL_UK_MANUAL",
  ]);
});
