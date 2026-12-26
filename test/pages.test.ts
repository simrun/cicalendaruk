import assert from "node:assert/strict";
import { test } from "node:test";

import {
  feedFiles,
  regionNames,
  subscriptions,
  type FeedName,
} from "../src/config.ts";
import { event, weeklySeries } from "./fake-feeds.ts";
import { fillFeeds, intensive, jam, refreshAll, useSite } from "./helpers.ts";
import { DAY, HOUR } from "./site.ts";

const site = useSite();

test("each region shows the events from its feeds", async () => {
  fillFeeds(site);
  await refreshAll(site);
  const expected = {
    brighton: ["brighton-movingstillness"],
    bristol: ["bristol-manual"],
    gloucestershire: ["southwest-gloucestershire-manual"],
    southwest: ["bristol-manual", "southwest-gloucestershire-manual"],
    london: [
      "cigoldsmiths",
      "london-manual",
      "london-movingstillness",
      "mariechabert",
      "markrietema",
      "ricknodine",
      "uk-manual",
    ],
  };
  for (const region of regionNames) {
    const page = await site.fetch(`/${region}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(`data-region="${region}"`));
    assert.equal((await site.fetch(`/${region}/subscribe`)).status, 200);
    assert.deepEqual(
      await site.shown(region),
      expected[region].map((name) => `2026-12-19T19:00:00 Event from ${name}`),
    );
  }
  assert.equal((await site.fetch("/")).status, 200);
});

test("unknown addresses aren't found", async () => {
  for (const address of [
    "/nowhere",
    "/events/nowhere.json",
    "/events/constructor.json",
    "/events/",
    "/subscribe.ics",
    "/subscribe.ics?london=some",
    "/subscribe.ics?bristol=all&extra=1",
    "/import",
  ]) {
    assert.equal((await site.fetch(address)).status, 404, address);
  }
  const post = await site.subscribe("london=all", { method: "POST" });
  assert.equal(post.status, 405);
});

test("every subscription has the right events", async () => {
  fillFeeds(site);
  const inFeed: Record<string, FeedName[]> = {
    "brighton=all": ["brighton-movingstillness"],
    "bristol=all": ["bristol-manual"],
    "gloucestershire=all": ["southwest-gloucestershire-manual"],
    "southwest=all": ["bristol-manual", "southwest-gloucestershire-manual"],
    "london=all": [
      "cigoldsmiths",
      "london-manual",
      "london-movingstillness",
      "mariechabert",
      "markrietema",
      "ricknodine",
    ],
    "london=all&restofuk=multiday": [
      "cigoldsmiths",
      "london-manual",
      "london-movingstillness",
      "mariechabert",
      "markrietema",
      "ricknodine",
      "uk-manual",
    ],
  };
  assert.deepEqual(
    subscriptions.map(({ query }) => query).sort(),
    Object.keys(inFeed).sort(),
    "Never remove a subscription, as people are using it",
  );
  await refreshAll(site);
  for (const { query, calendarName } of subscriptions) {
    const response = await site.subscribe(query);
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("Content-Type"),
      "text/calendar; charset=utf-8",
    );
    const text = await response.text();
    assert.match(text, /^BEGIN:VCALENDAR\r\n[^]*\r\nEND:VCALENDAR\r\n$/);
    assert.ok(text.includes(`\r\nX-WR-CALNAME:${calendarName}\r\n`));
    assert.deepEqual(
      [...text.matchAll(/SUMMARY:Event from (.*)\r/g)].map((m) => m[1]).sort(),
      inFeed[query],
    );
  }
});

test("other websites can import single feeds", async () => {
  fillFeeds(site);
  // Never remove one without checking whether anybody still uses it.
  const names: FeedName[] = [
    "brighton-movingstillness",
    "bristol-manual",
    "cigoldsmiths",
    "london-manual",
    "london-movingstillness",
    "mariechabert",
    "markrietema",
    "ricknodine",
    "uk-manual",
  ];
  assert.deepEqual(Object.keys(feedFiles).sort(), names);

  site.feeds.fault = "captcha";
  assert.equal((await site.fetch("/feeds/uk-manual.ics")).status, 503);
  site.feeds.fault = undefined;
  await site.advance(HOUR);
  await refreshAll(site);
  site.feeds.requests = [];
  for (const name of names) {
    const response = await site.fetch(`/feeds/${name}.ics`);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(
      text.includes(
        `\r\nX-WR-CALNAME:${feedFiles[name as keyof typeof feedFiles].calendarName}\r\n`,
      ),
    );
    const titles = [...text.matchAll(/SUMMARY:(.*)\r/g)];
    assert.deepEqual(
      titles.map((match) => match[1]),
      [`Event from ${name}`],
    );
  }
  assert.deepEqual(site.feeds.requests, []);
  for (const other of ["southwest-gloucestershire-manual", "constructor"]) {
    assert.equal((await site.fetch(`/feeds/${other}.ics`)).status, 404);
  }
});

test("subscriptions only define the time zones they need, once", async () => {
  site.feeds.events.set("bristol-manual", [
    jam,
    {
      uid: "paris@google.com",
      lines: [
        "DTSTART;TZID=Europe/Paris:20270101T200000",
        "DTEND;TZID=Europe/Paris:20270101T220000",
        "SUMMARY:Abroad",
      ],
    },
  ]);
  site.feeds.events.set("southwest-gloucestershire-manual", [intensive]);
  const zones = async (query: string) =>
    [
      ...(await (await site.subscribe(query)).text()).matchAll(
        /\nTZID:(.*)\r/g,
      ),
    ].map((match) => match[1]);
  assert.deepEqual(await zones("southwest=all"), [
    "Europe/London",
    "Europe/Paris",
  ]);
  assert.deepEqual(await zones("gloucestershire=all"), ["Europe/London"]);

  // While we keep showing events that the feed has lost, so must their zones.
  site.feeds.events.set("bristol-manual", []);
  site.feeds.definesParis = false;
  await site.advance(HOUR);
  await site.events("bristol", "LHR");
  assert.deepEqual(await zones("bristol=all"), [
    "Europe/London",
    "Europe/Paris",
  ]);
});

test("subscriptions are never partial", async () => {
  fillFeeds(site);
  site.feeds.fault = "error";
  site.feeds.faultyFeeds = ["markrietema"];
  const response = await site.subscribe("london=all");
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal((await site.subscribe("bristol=all")).status, 200);
});

test("unchanged subscriptions aren't sent again", async () => {
  site.feeds.events.set("bristol-manual", [jam, ...weeklySeries()]);
  const first = await site.subscribe("bristol=all");
  const etag = first.headers.get("ETag")!;
  const text = await first.text();

  await site.advance(HOUR);
  await site.events("bristol", "LHR");
  // Every deployment processes all events again.
  await (await site.store()).forgetVersion();
  await site.restart();
  const second = await site.subscribe("bristol=all");
  assert.equal(await second.text(), text);
  for (const tag of [etag, `W/${etag}`, `"other", ${etag}`]) {
    const repeat = await site.subscribe("bristol=all", {
      headers: { "If-None-Match": tag },
    });
    assert.equal(repeat.status, 304);
  }

  site.feeds.events.set("bristol-manual", [jam]);
  await site.advance(HOUR);
  await site.events("bristol", "LHR");
  const changed = await site.subscribe("bristol=all", {
    headers: { "If-None-Match": etag },
  });
  assert.equal(changed.status, 200);
});

test("subscriptions go back 13 months, but pages show everything", async () => {
  site.feeds.events.set("bristol-manual", [
    event("1@google.com", "Ancient", "20251001T190000", "20251001T210000"),
    event("2@google.com", "Recent", "20251201T190000", "20251201T210000"),
    event(
      "3@google.com",
      "Long series",
      "20250101T190000",
      "20250101T210000",
      "RRULE:FREQ=MONTHLY;UNTIL=20260201T000000Z",
    ),
  ]);
  const shown = await site.shown("bristol", "LHR");
  assert.equal(shown.length, 2 + 13);
  const text = await (await site.subscribe("bristol=all")).text();
  assert.doesNotMatch(text, /Ancient/);
  assert.match(text, /Recent/);
  assert.match(text, /Long series/);

  await site.advance(60 * DAY);
  await site.tick();
  const later = await (await site.subscribe("bristol=all")).text();
  assert.doesNotMatch(later, /Recent/);
});

test("repeating events carry on appearing as time passes", async () => {
  site.feeds.events.set("bristol-manual", [
    event(
      "1@google.com",
      "Monthly",
      "20261201T190000",
      "20261201T210000",
      "RRULE:FREQ=MONTHLY",
    ),
  ]);
  assert.equal(
    (await site.shown("bristol", "LHR")).at(-1)?.slice(0, 7),
    "2028-01",
  );
  await site.advance(62 * DAY);
  await site.tick();
  assert.equal((await site.shown("bristol")).at(-1)?.slice(0, 7), "2028-03");
});
