import assert from "node:assert/strict";
import { test } from "node:test";

import { bookwhenEvent, event, type FakeEvent } from "./fake-feeds.ts";
import { intensive, jam, many, useSite } from "./helpers.ts";
import { DAY, MINUTE } from "./site.ts";

const site = useSite();

test("Bookwhen events that expire are still shown, but not removed ones", async () => {
  const expiring = bookwhenEvent("x", "s1", "Expires", "20261010");
  const removed = bookwhenEvent("x", "s2", "Removed", "20261220");
  const stays = bookwhenEvent("x", "s3", "Stays", "20270301");
  site.feeds.events.set("brighton-movingstillness", [expiring, removed, stays]);
  await site.events("brighton", "LHR");

  await site.advance(26 * DAY); // To 11 January
  site.feeds.events.set("brighton-movingstillness", [stays]);
  const expected = ["2026-10-10T19:00:00 Expires", "2027-03-01T19:00:00 Stays"];
  assert.deepEqual(await site.shown("brighton", "LHR"), expected);
  const text = await (await site.subscribe("brighton=all")).text();
  assert.match(text, /SUMMARY:Expires/);
  assert.doesNotMatch(text, /SUMMARY:Removed/);

  // It stays for good, and nothing changes if the feed brings it back.
  await site.advance(400 * DAY);
  await site.tick();
  assert.ok((await site.shown("brighton")).includes(expected[0]));
  site.feeds.events.set("brighton-movingstillness", [expiring, stays]);
  assert.deepEqual(await site.shown("brighton", "LHR"), expected);

  await site.finishWork();
  assert.deepEqual(
    (await site.history("brighton-movingstillness"))
      .map(({ change, uid }) => `${change} ${uid.split("-")[3]}`)
      .sort(),
    [
      "added s1",
      "added s1",
      "added s2",
      "added s3",
      "expired s1",
      "removed s2",
    ],
  );
});

test("whether a Bookwhen event expired depends on when it started", async () => {
  // Real ones last from an evening to 17 days, and long ones are all-day.
  const now = Date.parse("2026-12-25T12:00:00Z");
  const lasting = (days: number, daysAgo: number) => {
    const day = (time: number) =>
      new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
    const start = now - daysAgo * DAY;
    const name = `${days} days from ${daysAgo} days ago`;
    return event(name, name, day(start), day(start + days * DAY));
  };
  const expired = [lasting(1, 31), lasting(7, 32), lasting(17, 31)];
  const removed = [lasting(1, 29), lasting(7, 29), lasting(17, 5)];
  const stays = bookwhenEvent("x", "s3", "Stays", "20270301");
  await site.setClock(now - DAY);
  site.feeds.events.set("ricknodine", [...expired, ...removed, stays]);
  await site.events("london", "LHR");
  await site.setClock(now);
  site.feeds.events.set("ricknodine", [stays]);
  await site.events("london", "LHR");
  assert.deepEqual(
    (await site.query<{ uid: string }>("SELECT uid FROM events"))
      .map(({ uid }) => uid)
      .sort(),
    [...expired, stays].map(({ uid }) => uid).sort(),
  );
});

test("a copy of an old event is removed once the organiser moves it", async () => {
  // Copies have the original's date until the organiser changes it.
  const original = bookwhenEvent("x", "s1", "Jam", "20261020");
  const copy = bookwhenEvent("x", "s2", "Silent jam", "20261020");
  const moved = bookwhenEvent("x", "s2", "Silent jam", "20270125");
  const late = bookwhenEvent("x", "s3", "Late", "20261217");
  const stays = bookwhenEvent("x", "s4", "Stays", "20270301");
  const show = async (...events: FakeEvent[]) => {
    site.feeds.events.set("brighton-movingstillness", events);
    return site.shown("brighton", "LHR");
  };
  await show(original, stays);
  await site.setClock(Date.parse("2026-12-17T12:00:00Z"));
  await show(original, stays, late);
  await site.setClock(Date.parse("2026-12-20T12:00:00Z"));
  assert.equal((await show(original, stays, late, copy)).length, 4);

  // The original expires at the same time, and so does one added in time.
  await site.advance(31 * DAY);
  const expected = [
    "2026-10-20T19:00:00 Jam",
    "2026-12-17T19:00:00 Late",
    "2027-01-25T19:00:00 Silent jam",
    "2027-03-01T19:00:00 Stays",
  ];
  assert.deepEqual(await show(moved, stays), expected);
});

test("a feed whose only event expires is empty, but not broken", async () => {
  const only = bookwhenEvent("x", "s1", "Only", "20260926");
  site.feeds.events.set("markrietema", [only]);
  await site.events("london", "LHR");
  site.feeds.events.set("markrietema", []);
  for (const wait of [11 * DAY, 8 * DAY]) {
    await site.advance(wait);
    assert.equal((await site.shown("london", "LHR")).length, 1);
  }
  await site.finishWork();
  assert.deepEqual(await (await site.store()).emails(), []);
});

test("a feed's only event can be replaced", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  site.feeds.events.set("bristol-manual", [
    event("new@google.com", "New", "20270101", "20270102"),
  ]);
  await site.advance(MINUTE);
  assert.deepEqual(await site.shown("bristol", "LHR"), ["2027-01-01 New"]);
});

test("old Google events that vanish are hidden", async () => {
  const old = event("o@google.com", "Old", "20250101", "20250102");
  site.feeds.events.set("bristol-manual", [old, jam]);
  assert.equal((await site.shown("bristol", "LHR")).length, 2);
  site.feeds.events.set("bristol-manual", [jam]);
  await site.advance(MINUTE);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);
});

test("if a feed becomes empty, its events are kept for a week", async () => {
  const old = bookwhenEvent("x", "s1", "Old", "20260901");
  const events = [old, bookwhenEvent("x", "s2", "Class", "20270301")];
  site.feeds.events.set("brighton-movingstillness", events);
  await site.events("brighton", "LHR");
  site.feeds.events.set("brighton-movingstillness", []);
  for (const wait of [MINUTE, DAY, 6 * DAY - 1]) {
    await site.advance(wait);
    assert.equal((await site.shown("brighton", "LHR")).length, 2);
  }
  await site.finishWork();
  const alert = "Every event vanished from brighton-movingstillness";
  assert.deepEqual(await (await site.store()).emails(), [alert]);

  await site.advance(MINUTE);
  const remaining = ["2026-09-01T19:00:00 Old"];
  assert.deepEqual(await site.shown("brighton", "LHR"), remaining);
});

test("an empty feed that recovers is trusted again", async () => {
  site.feeds.events.set("bristol-manual", [jam, intensive]);
  await site.events("bristol", "LHR");
  site.feeds.events.set("bristol-manual", []);
  await site.advance(DAY);
  assert.equal((await site.shown("bristol", "LHR")).length, 2);
  site.feeds.events.set("bristol-manual", [jam]);
  await site.advance(DAY);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);
  // The week starts again.
  site.feeds.events.set("bristol-manual", []);
  await site.advance(6 * DAY);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);
});

test("a feed that has always been empty is fine", async () => {
  const { feeds } = await site.events("bristol", "LHR");
  assert.ok(feeds[0].checked);
  assert.deepEqual(feeds[0].events, []);
  assert.equal((await site.subscribe("bristol=all")).status, 200);
  await site.finishWork();
  assert.deepEqual(await (await site.store()).emails(), []);
});

test("losing 20 events sends an alert, but still hides them", async () => {
  const emails = async () => (await site.store()).emails();
  const all = many(60);
  site.feeds.events.set("bristol-manual", all);
  await site.events("bristol", "LHR");
  site.feeds.events.set("bristol-manual", all.slice(19));
  await site.advance(MINUTE);
  assert.equal((await site.shown("bristol", "LHR")).length, 41);
  await site.finishWork();
  assert.deepEqual(await emails(), []);

  site.feeds.events.set("bristol-manual", all.slice(39));
  await site.advance(MINUTE);
  assert.equal((await site.shown("bristol", "LHR")).length, 21);
  await site.finishWork();
  assert.deepEqual(await emails(), ["20 events vanished from bristol-manual"]);
});
