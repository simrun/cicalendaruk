// What happens when organisers copy, move and correct events. For the rules, see
// "Copied and moved Bookwhen events" in docs/spec.md.
import assert from "node:assert/strict";
import { test } from "node:test";

import { batchHistory } from "../scripts/batch-history.ts";
import { parseId } from "../src/worker/bookwhen.ts";
import { bookwhenEvent, type FakeEvent } from "./fake-feeds.ts";
import { useSite } from "./helpers.ts";
import { DAY, MINUTE } from "./site.ts";

const FEED = "brighton-movingstillness";
const site = useSite();

const make = (id: string, title: string, day: string, time?: string) =>
  bookwhenEvent("x", id, title, day, time);
const stays = make("stays", "Stays", "20271201");

/** Sets the time in the UK, during winter. */
const goTo = (time: string) => site.setClock(Date.parse(`${time}Z`));

/** Refreshes the feed, which also always has one other event. */
async function show(...events: FakeEvent[]): Promise<string[]> {
  site.feeds.events.set(FEED, [...events, stays]);
  return visible(await site.shown("brighton", "LHR"));
}

const visible = (shown: string[]) =>
  shown
    .filter((event) => !event.endsWith("Stays"))
    .map((event) => event.replace(/:00 /, " "));

const post = (path: string, body: unknown) =>
  site.fetch(path, {
    method: "POST",
    headers: { Authorization: "Bearer test-token" },
    body: JSON.stringify(body),
  });

/** Checks that an empty site gets the same events from this one's history. */
async function checkRestoring(): Promise<void> {
  await site.finishWork();
  const before = await site.shown("brighton");
  const file = async () => (await site.subscribe("brighton=all")).text();
  const fileBefore = await file();
  const history = await site.history();
  const { now } = site;
  const events = site.feeds.events.get(FEED)!;
  for (const order of ["restore first", "fetch first"]) {
    await site.reset();
    await site.setClock(now + MINUTE);
    site.feeds.events.set(FEED, events);
    if (order === "fetch first") await site.events("brighton", "LHR");
    for (const batch of batchHistory(history)) {
      assert.equal((await post("/admin/restore", batch)).status, 200);
    }
    if (order === "restore first") await site.events("brighton", "LHR");
    await site.finishWork();
    assert.deepEqual(await site.shown("brighton"), before, order);
    assert.equal(await file(), fileBefore, order);
  }
}

const jam = make("s1", "Jam", "20261020");

test("IDs give the series and the UK start", () => {
  assert.deepEqual(parseId("bwnp-a1-ev-s2-20260701190000"), {
    series: "bwnp-a1-ev-s2",
    start: Date.parse("2026-07-01T18:00:00Z"),
  });
  assert.equal(parseId("abc@google.com"), undefined);
  assert.equal(parseId("bwnp-a1-ev-s2"), undefined);
});

test("a copy of an old event is hidden until it's moved", async () => {
  await show(jam);
  await site.advance(DAY);
  const copy = make("s2", "Silent jam", "20261020");
  assert.deepEqual(await show(jam, copy), ["2026-10-20T19:00 Jam"]);
  assert.doesNotMatch(
    await (await site.subscribe("brighton=all")).text(),
    /Silent/,
  );
  await site.advance(MINUTE);
  const adjusted = make("s2", "Silent jam", "20261020", "18:30");
  assert.deepEqual(await show(jam, adjusted), ["2026-10-20T19:00 Jam"]);
  await checkRestoring();

  await site.advance(MINUTE);
  const moved = make("s2", "Silent jam", "20270120", "18:30");
  const expected = ["2026-10-20T19:00 Jam", "2027-01-20T18:30 Silent jam"];
  assert.deepEqual(await show(jam, moved), expected);
  // The moved one isn't late, so it's kept once it expires.
  await goTo("2027-04-01T12:00:00");
  assert.deepEqual(await show(), expected);
  await checkRestoring();
});

test("a copy that nobody edits never appears", async () => {
  await show(jam);
  await site.advance(DAY);
  const copy = make("s2", "Silent jam", "20261020", "21:00");
  const expected = ["2026-10-20T19:00 Jam"];
  assert.deepEqual(await show(jam, copy), expected);
  await site.advance(DAY);
  assert.deepEqual(await show(copy), expected);
  await checkRestoring();
  await site.advance(DAY);
  assert.deepEqual(await show(), expected);
  await site.finishWork();
  const changes = (await site.history())
    .filter(({ uid }) => uid === copy.uid)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ change }) => change);
  assert.equal(changes[0], "added late");
  assert.equal(changes.at(-1), "removed");
});

test("a copy that vanishes along with its original isn't kept", async () => {
  await show(jam);
  await site.advance(DAY);
  await show(jam, make("s2", "Silent jam", "20261020"));
  await site.advance(DAY);
  assert.deepEqual(await show(), ["2026-10-20T19:00 Jam"]);
  await checkRestoring();
});

for (const [when, now] of [
  ["during it", "2027-01-10T19:20:00"],
  ["40 days after it", "2027-02-19T12:00:00"],
]) {
  test(`correcting an event's start ${when} doesn't lose it`, async () => {
    const wrong = make("s1", "Class", "20270110");
    const corrected = make("s1", "Class", "20270110", "19:15");
    const other = make("s2", "Other", "20270110");
    await show(wrong, other);
    await goTo(now);
    await show(wrong, other);
    await site.advance(MINUTE);
    const expected = ["2027-01-10T19:00 Other", "2027-01-10T19:15 Class"];
    assert.deepEqual(await show(corrected, other), expected);
    await goTo("2027-05-01T12:00:00");
    assert.deepEqual(await show(), expected);
    await checkRestoring();
  });
}

test("changing an event's details partway through doesn't lose it", async () => {
  const festival = (title: string) => ({
    ...make("s1", title, "20270108"),
    lines: [
      "DTSTART;TZID=Europe/London:20270108T190000",
      "DTEND;TZID=Europe/London:20270110T170000",
      `SUMMARY:${title}`,
    ],
  });
  const other = make("s2", "Other", "20270108");
  await show(festival("Festival"), other);
  await goTo("2027-01-09T12:00:00");
  const expected = [
    "2027-01-08T19:00 Festival, day 2",
    "2027-01-08T19:00 Other",
  ];
  const edited = festival("Festival\\, day 2");
  assert.deepEqual((await show(edited, other)).sort(), expected);
  await goTo("2027-05-01T12:00:00");
  assert.deepEqual((await show()).sort(), expected);
});

test("a series keeps old dates that expire as others are added", async () => {
  const dates = ["20261020", "20270119", "20270420"].map((day) =>
    make("s1", "Term", day),
  );
  await show(dates[0], dates[1]);
  await site.advance(DAY);
  assert.deepEqual(await show(dates[1], dates[2]), [
    "2026-10-20T19:00 Term",
    "2027-01-19T19:00 Term",
    "2027-04-20T19:00 Term",
  ]);
  await checkRestoring();
});

test("a copy appears if the original is deleted", async () => {
  // Recent enough that it can't have expired.
  const original = make("s1", "Jam", "20261210");
  const copy = make("s2", "Silent jam", "20261210");
  await show(original);
  await site.advance(DAY);
  assert.deepEqual(await show(original, copy), ["2026-12-10T19:00 Jam"]);
  await site.advance(DAY);
  const expected = ["2026-12-10T19:00 Silent jam"];
  assert.deepEqual(await show(copy), expected);
  await checkRestoring();
  await site.advance(60 * DAY);
  assert.deepEqual(await show(), expected);
});

test("a late event that's moved leaves nothing behind", async () => {
  await show();
  await site.advance(DAY);
  await show(make("s1", "Jam", "20261020"));
  await site.advance(DAY);
  // It isn't late any more, so an event at the same time doesn't hide it.
  const expected = ["2027-01-20T19:00 Class", "2027-01-20T19:00 Jam"];
  const moved = make("s1", "Jam", "20270120");
  const other = make("s2", "Class", "20270120");
  assert.deepEqual(await show(moved, other), expected);
  await checkRestoring();
  await goTo("2027-04-01T12:00:00");
  assert.deepEqual(await show(), expected);
});

test("only events that people can see count as originals", async () => {
  await show(make("s1", "Copy of: Jam", "20261020"));
  await site.advance(DAY);
  assert.deepEqual(
    await show(
      make("s1", "Copy of: Jam", "20261020"),
      make("s2", "Silent jam", "20261020"),
    ),
    ["2026-10-20T19:00 Silent jam"],
  );
});

test("an original's old version doesn't count, once it's corrected", async () => {
  await show(jam);
  await site.advance(DAY);
  await show(jam, make("s2", "Late", "20261020"));
  await site.advance(DAY);
  assert.deepEqual(await show(make("s1", "Jam", "20261020", "12:00")), [
    "2026-10-20T12:00 Jam",
    "2026-10-20T19:00 Late",
  ]);
  await checkRestoring();
});

test("late events are kept if nothing is like them", async () => {
  await show(jam);
  await site.advance(DAY);
  // The same day, but over 3 hours earlier.
  const late = make("s2", "Late", "20261020", "15:59");
  const unfinished = make("s3", "Copy of: Late", "20261021");
  const renamed = make("s4", "Renamed", "20261021");
  const expected = [
    "2026-10-20T15:59 Late",
    "2026-10-20T19:00 Jam",
    "2026-10-21T19:00 Renamed",
  ];
  assert.deepEqual(await show(jam, late, unfinished, renamed), expected);
  await site.advance(DAY);
  assert.deepEqual(await show(), expected);
  await checkRestoring();
});

test("an outage doesn't make events late", async () => {
  await show(make("s1", "Class", "20270110"));
  site.feeds.fault = "error";
  await goTo("2027-01-09T12:00:00");
  await site.events("brighton", "LHR");
  site.feeds.fault = undefined;
  await goTo("2027-01-10T21:00:00");
  // It was added before it started, for all we know.
  assert.deepEqual(
    await show(make("s1", "Class", "20270110"), make("s2", "Jam", "20270110")),
    ["2027-01-10T19:00 Class", "2027-01-10T19:00 Jam"],
  );
});

test("an imported original hides a late copy", async () => {
  await show();
  await site.advance(DAY);
  const copy = make("s2", "Silent jam", "20261020");
  assert.deepEqual(await show(copy), ["2026-10-20T19:00 Silent jam"]);
  const { uid, lines } = jam;
  const ics = ["BEGIN:VEVENT", `UID:${uid}`, ...lines, "END:VEVENT", ""];
  await post("/admin/import", [{ feed: FEED, uid, ics: ics.join("\r\n") }]);
  await site.finishWork();
  assert.deepEqual(visible(await site.shown("brighton")), [
    "2026-10-20T19:00 Jam",
  ]);
  await checkRestoring();
});

test("moving many copies at once doesn't send an alert", async () => {
  const series = (id: string, year: string) =>
    Array.from({ length: 25 }, (_, i) =>
      make(id, id, `${year}10${String(i + 1).padStart(2, "0")}`),
    );
  await show(...series("s1", "2026"));
  await site.advance(DAY);
  assert.equal(
    (await show(...series("s1", "2026"), ...series("s2", "2026"))).length,
    25,
  );
  await site.advance(DAY);
  await show(...series("s1", "2026"), ...series("s2", "2027"));
  await site.finishWork();
  assert.deepEqual(await (await site.store()).emails(), []);
});

test("being stopped partway doesn't keep an event's old version", async () => {
  const series = (time: string) =>
    Array.from({ length: 25 }, (_, i) =>
      make("s1", "Term", `202610${String(i + 1).padStart(2, "0")}`, time),
    );
  await show(...series("19:00"));
  await site.advance(DAY);
  await site.stopAfter(1);
  const corrected = [...series("19:15"), stays];
  site.feeds.events.set(FEED, corrected);
  await site.events("brighton", "LHR").catch(() => {});
  await site.stopAfter(0);
  await site.advance(15 * MINUTE);
  assert.equal((await show(...series("19:15"))).length, 25);
});

const workshop = make("s1", "Workshop", "20270109");
const nextWorkshop = make("s1", "Next workshop", "20270320");
const happened = "2027-01-09T19:00 Workshop";
const next = "2027-03-20T19:00 Next workshop";

/** Moves an event that has happened to a later date. */
async function reuse(days: number, ...copies: FakeEvent[]): Promise<string[]> {
  await show(workshop);
  await goTo("2027-01-09T22:00:00");
  await show(workshop);
  await site.advance(days * DAY);
  return show(nextWorkshop, ...copies);
}

for (const [days, title] of [
  [6, "Copy of: Workshop"],
  [16, "Renamed already"],
] as const) {
  test(`an event that's copied and reused ${days} days later stays`, async () => {
    // They copy what just happened, then change the original to a new event.
    const copy = make("s2", title, "20270109");
    const expected = [happened, next];
    assert.deepEqual(await reuse(days, copy), expected);
    await checkRestoring();

    // It stays when the copy is renamed, and then moved.
    await site.advance(MINUTE);
    const renamed = make("s2", "Another", "20270109");
    assert.deepEqual(await show(nextWorkshop, renamed), expected);
    await site.advance(MINUTE);
    const moved = make("s2", "Another", "20270220");
    const all = [happened, "2027-02-20T19:00 Another", next];
    assert.deepEqual(await show(nextWorkshop, moved), all);
    await checkRestoring();
    await site.advance(200 * DAY);
    assert.deepEqual(await show(), all);
  });
}

for (const [how, ...after] of [
  ["renamed", make("s2", "Another", "20270109")],
  ["moved", make("s2", "Another", "20270220")],
  ["deleted"],
] as [string, ...FakeEvent[]][]) {
  test(`a copy counts if it's ${how} just as the original is reused`, async () => {
    await show(workshop);
    // During it, so that the copy isn't late.
    await goTo("2027-01-09T18:59:00");
    await show(workshop);
    await goTo("2027-01-09T19:30:00");
    await show(workshop, make("s2", "Copy of: Workshop", "20270109"));
    await goTo("2027-01-12T12:00:00");
    const shown = await show(nextWorkshop, ...after);
    assert.ok(shown.includes(happened), shown.join());
    assert.ok(shown.includes(next));
  });
}

test("an event that's only moved after its date was postponed", async () => {
  // Neither of these is a copy of it.
  const other = make("s2", "Other", "20270109");
  const halfHourLater = make("s3", "Copy of: Other", "20270109", "19:30");
  await show(workshop, other);
  await goTo("2027-01-09T22:00:00");
  await show(workshop, other);
  await site.advance(5 * DAY);
  const expected = ["2027-01-09T19:00 Other", next];
  assert.deepEqual(await show(nextWorkshop, other, halfHourLater), expected);
  await checkRestoring();
});

test("an event that's moved long after its date is kept", async () => {
  // It's more likely to be an old date of a series that's expiring.
  assert.deepEqual(await reuse(40), [happened, next]);
  await checkRestoring();
});

for (const [when, now] of [
  ["before it happens", "2027-01-10T18:00:00"],
  ["while it's on", "2027-01-10T20:59:00"],
]) {
  test(`an event rescheduled ${when} only has its new date`, async () => {
    const before = make("s1", "Class", "20270110");
    await show(before);
    await goTo(now);
    await show(before);
    await site.advance(MINUTE / 2);
    const expected = ["2027-02-14T19:00 Class"];
    assert.deepEqual(await show(make("s1", "Class", "20270214")), expected);
    await checkRestoring();
  });
}

for (const [when, copiedAt] of [
  ["just started", "2027-01-10T19:10:00"],
  ["about to start", "2027-01-10T18:50:00"],
]) {
  test(`a copy that's ${when} leaves nothing behind when moved`, async () => {
    await show();
    await goTo("2027-01-10T19:05:00");
    if (when === "about to start") await goTo("2027-01-10T18:45:00");
    await show();
    await goTo(copiedAt);
    const copy = make("s2", "Copy of: Jam", "20270110");
    assert.deepEqual(await show(copy), []);
    await site.advance(5 * MINUTE);
    // Nothing else is on, so it looks real for as long as it's renamed.
    const renamed = make("s2", "New jam", "20270110");
    assert.deepEqual(await show(renamed), ["2027-01-10T19:00 New jam"]);
    await site.advance(5 * MINUTE);
    const moved = make("s2", "New jam", "20270214");
    assert.deepEqual(await show(moved), ["2027-02-14T19:00 New jam"]);
    await checkRestoring();
  });
}

test("after an outage, only events we know were missing are late", async () => {
  // Five weeks before the outage ends.
  const old = make("s1", "Old jam", "20261220");
  const known = make("s2", "Class", "20270120");
  await show(old, known);
  await goTo("2027-01-16T12:00:00");
  await show(old, known);
  site.feeds.fault = "error";
  for (let day = 0; day < 7; day++) {
    await site.advance(DAY);
    await site.events("brighton", "LHR");
  }
  site.feeds.fault = undefined;
  await site.advance(DAY);

  const shortNotice = make("s3", "Short notice", "20270120");
  const copy = make("s4", "Next jam", "20261220");
  const expected = [
    "2026-12-20T19:00 Old jam",
    "2027-01-20T19:00 Class",
    "2027-01-20T19:00 Short notice",
  ];
  const shown = async (...events: FakeEvent[]) =>
    (await show(...events)).sort();
  assert.deepEqual(await shown(old, known, shortNotice, copy), expected);
  await checkRestoring();
  await site.advance(100 * DAY);
  assert.deepEqual(await shown(), expected);
  await checkRestoring();
});

test("a new start that has passed isn't late if the old one wasn't", async () => {
  const at = (time: string) => make("s1", "Class", "20270110", time);
  const other = make("s2", "Other", "20270110", "18:00");
  await show(at("18:00"), other);
  await goTo("2027-01-10T18:45:00");
  await show(at("18:00"), other);
  await goTo("2027-01-10T19:00:00");
  const expected = ["2027-01-10T18:00 Other", "2027-01-10T18:30 Class"];
  assert.deepEqual(await show(at("18:30"), other), expected);
  await checkRestoring();
  await site.advance(100 * DAY);
  assert.deepEqual(await show(), expected);
});

for (const when of ["first", "just before moving each"]) {
  test(`copies made together, and renamed ${when}, leave nothing behind`, async () => {
    // New copies start on the hour in which they were made, and last an hour.
    const ids = ["a", "b", "c", "d", "e"];
    const copies = (title: string) =>
      ids.map((id) => {
        const copy = make(id, `${title} ${id}`, "20270110", "20:00");
        copy.lines = copy.lines.map((line) =>
          line.replace(/T220000$/, "T210000"),
        );
        return copy;
      });
    await show();
    await goTo("2027-01-10T19:55:00");
    await show();
    await goTo("2027-01-10T20:05:00");
    await show(...copies("Copy of: Jam"));
    await site.advance(5 * MINUTE);
    const renamed = copies("Jam");
    const remaining = when === "first" ? [...renamed] : copies("Copy of: Jam");
    await show(...remaining);

    await goTo("2027-01-10T21:10:00");
    const moved: FakeEvent[] = [];
    for (const [i, id] of ids.entries()) {
      remaining[0] = renamed[i];
      await show(...moved, ...remaining);
      await site.advance(MINUTE);
      remaining.shift();
      moved.push(make(id, `Jam ${id}`, `2027021${i}`));
      const shown = await show(...moved, ...remaining);
      const left = shown.filter((event) => event.startsWith("2027-01-10"));
      assert.equal(left.length, when === "first" ? remaining.length : 0);
      assert.equal(shown.length - left.length, moved.length);
      await site.advance(MINUTE);
    }
    await checkRestoring();
  });
}

test("an event isn't reused if we don't know that it was planned", async () => {
  // It's in the feed's first copy, but had already started.
  const copy = make("s2", "Copy of: Jam", "20261210");
  await show(make("s1", "Jam", "20261210"));
  await site.advance(DAY);
  const moved = make("s1", "Next jam", "20270320");
  assert.deepEqual(await show(moved, copy), ["2027-03-20T19:00 Next jam"]);
  await checkRestoring();
});

test("a restored site still knows which events were planned", async () => {
  await show(workshop);
  await goTo("2027-01-12T12:00:00");
  await show(workshop);
  await checkRestoring();
  await site.advance(DAY);
  const copy = make("s2", "Copy of: Workshop", "20270109");
  assert.deepEqual(await show(nextWorkshop, copy), [happened, next]);
});

for (const newer of [false, true]) {
  test(`copies and moves are recognised after being stopped${newer ? ", and a newer copy" : ""}`, async () => {
    const day = (i: number) => `202610${String(i + 1).padStart(2, "0")}`;
    const dates = (id: string, title: string, time?: string) =>
      Array.from({ length: 12 }, (_, i) => make(id, title, day(i), time));
    const short = make("s3", "Short notice", "20270110");
    const other = make("s4", "Other", "20270110");
    await show(...dates("s1", "Jam"), ...dates("s2", "Class", "10:00"), other);
    await goTo("2027-01-10T18:50:00");
    await show(...dates("s1", "Jam"), ...dates("s2", "Class", "10:00"), other);

    // Just before it starts, someone adds an event at short notice, corrects a
    // class's times, and copies all of the jams.
    await goTo("2027-01-10T18:59:00");
    const after = [
      ...dates("s5", "Silent jam"),
      ...dates("s1", "Jam"),
      ...dates("s2", "Class", "10:30"),
      other,
      short,
    ];
    site.feeds.events.set(FEED, [...after, stays]);
    await site.stopAfter(1);
    await site.events("brighton", "LHR").catch(() => {});
    await site.stopAfter(0);

    // It's finished after the short notice event started.
    await goTo("2027-01-10T19:30:00");
    if (newer) await show(...after, make("s6", "Another", "20270201"));
    await site.finishWork();
    const shown = visible(await site.shown("brighton"));
    const count = (title: string) =>
      shown.filter((event) => event.endsWith(` ${title}`)).length;
    assert.equal(count("Jam"), 12);
    assert.equal(count("Silent jam"), 0);
    assert.equal(count("Class"), 12);
    assert.ok(shown.includes("2026-10-01T10:30 Class"));
    assert.equal(count("Short notice"), 1);
    assert.equal(count("Other"), 1);
    assert.equal(count("Another"), Number(newer));
    await checkRestoring();
  });
}
