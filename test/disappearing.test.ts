import assert from "node:assert/strict";
import { test } from "node:test";

import { bookwhenEvent, event } from "./fake-feeds.ts";
import { intensive, jam, many, useSite } from "./helpers.ts";
import { DAY, MINUTE } from "./site.ts";

const site = useSite();

test("Bookwhen events that expire are still shown, but not removed ones", async () => {
  const expiring = bookwhenEvent("x", "s1", "Expires", "20261010");
  const removed = bookwhenEvent("x", "s2", "Removed", "20261212");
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

test("long Bookwhen events expire too, whichever date it goes by", async () => {
  const long = event("long", "Retreat", "20260925T100000", "20261004T160000");
  const stays = bookwhenEvent("x", "s3", "Stays", "20270301");
  site.feeds.events.set("brighton-movingstillness", [long, stays]);
  await site.events("brighton", "LHR");
  // Three months after it started, but only 82 days after it ended.
  await site.setClock(Date.parse("2026-12-25T12:00:00Z"));
  site.feeds.events.set("brighton-movingstillness", [stays]);
  assert.equal((await site.shown("brighton", "LHR")).length, 2);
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
