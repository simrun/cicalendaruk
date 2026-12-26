import assert from "node:assert/strict";
import { test } from "node:test";

import { bookwhenEvent } from "./fake-feeds.ts";
import { intensive, jam, useSite } from "./helpers.ts";
import { HOUR, MINUTE } from "./site.ts";

const site = useSite();

test("history records every change, even while D1 is down", async () => {
  const store = await site.store();
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  await site.finishWork();
  assert.match((await site.history())[0].ics!, /SUMMARY:Jam/);

  await store.set("history down", 1);
  site.feeds.events.set("bristol-manual", [intensive]);
  await site.advance(MINUTE);
  await site.events("bristol", "LHR");
  await store.runAlarm();
  await site.advance(2 * HOUR);
  await site.tick();
  await store.runAlarm();
  assert.equal((await site.history()).length, 1);
  assert.deepEqual(await store.emails(), ["Event history isn't being saved"]);

  await store.set("history down", 0);
  await site.finishWork();
  assert.deepEqual(
    (await site.history()).map(({ change, uid }) => `${change} ${uid}`),
    ["added jam@google.com", "added i@google.com", "removed jam@google.com"],
  );
});

test("history can't be changed, and retries don't repeat it", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  await site.finishWork();
  const database = await site.database();
  for (const sql of ["UPDATE history SET ics = ''", "DELETE FROM history"]) {
    await assert.rejects(async () => {
      await database.prepare(sql).run();
    }, /append-only/);
  }
  await database
    .prepare(
      `INSERT OR REPLACE INTO history
        SELECT id, at, feed, uid, 'changed', '' FROM history`,
    )
    .run();
  const rows = await site.history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].change, "added");
  assert.match(rows[0].ics!, /SUMMARY:Jam/);
});

test("alerts wait until email works", async () => {
  const store = await site.store();
  await store.set("email down", 1);
  site.feeds.events.set("bristol-manual", [
    { uid: "broken", lines: ["DTSTART:nonsense"] },
  ]);
  await site.events("bristol", "LHR");
  await site.finishWork();
  assert.deepEqual(await store.emails(), []);
  await store.set("email down", 0);
  await store.runAlarm();
  await store.runAlarm();
  assert.equal((await store.emails()).length, 1);
});

test("past events can be imported, but only with the token", async () => {
  site.feeds.events.set("ricknodine", [
    bookwhenEvent("x", "s1", "New", "20261209"),
  ]);
  const past = (id: string) => ({
    feed: "ricknodine",
    uid: `bwnp-x-ev-${id}`,
    ics: `BEGIN:VEVENT\r\nUID:bwnp-x-ev-${id}\r\nDTSTART:20240601T180000Z\r\nDTEND:20240601T200000Z\r\nSUMMARY:Past\r\nEND:VEVENT\r\n`,
  });
  const send = (body: unknown, token = "test-token") =>
    site.fetch("/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  assert.equal((await send([past("s0-1")], "wrong")).status, 404);
  assert.equal((await send([{ feed: "other" }])).status, 400);

  // Importing first is fine, but mustn't make the feed look complete.
  assert.deepEqual(await (await send([past("s0-1")])).json(), { added: 1 });
  assert.equal(
    (await site.events("london")).feeds.find((f) => f.name === "ricknodine")
      ?.checked,
    null,
  );
  // Not even after the daily rebuild.
  site.feeds.fault = "error";
  site.feeds.faultyFeeds = ["ricknodine"];
  await site.events("london", "LHR");
  await site.tick();
  await site.finishWork();
  assert.equal((await site.subscribe("london=all")).status, 503);
  site.feeds.fault = undefined;
  await site.events("london", "MAN");
  assert.equal((await site.subscribe("london=all")).status, 200);
  const again = await send([
    past("s0-1"),
    past("s0-2"),
    past("s1-20261209190000"),
  ]);
  assert.deepEqual(await again.json(), { added: 1 });
  assert.deepEqual(await site.shown("london"), [
    "2024-06-01T19:00:00 Past",
    "2024-06-01T19:00:00 Past",
    "2026-12-09T19:00:00 New",
  ]);
  // A refresh doesn't remove them.
  await site.advance(MINUTE);
  assert.equal((await site.shown("london", "LHR")).length, 3);
  await site.finishWork();
  const changes = (await site.history("ricknodine")).map((row) => row.change);
  assert.deepEqual(changes, ["imported", "added", "imported"]);
});

test("a feed can be empty when past events are imported", async () => {
  await site.fetch("/import", {
    method: "POST",
    headers: { Authorization: "Bearer test-token" },
    body: JSON.stringify([
      {
        feed: "brighton-movingstillness",
        uid: "past",
        ics: "BEGIN:VEVENT\r\nUID:past\r\nDTSTART:20260601T180000Z\r\nSUMMARY:Past\r\nEND:VEVENT\r\n",
      },
    ]),
  });
  assert.equal((await site.shown("brighton", "LHR")).length, 1);
  assert.equal((await site.subscribe("brighton=all")).status, 200);
});

test("previews don't keep changes for a history they don't have", async () => {
  await (await site.store()).set("preview", 1);
  await (await site.store()).set("no history", 1);
  await site.restart();
  site.feeds.events.set("bristol-manual", [jam]);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);
  const [{ waiting }] = await site.query<{ waiting: number }>(
    "SELECT count(*) AS waiting FROM outbox",
  );
  assert.equal(waiting, 0);
  assert.equal(await (await site.store()).hasAlarm(), false);
});

test("changes wait if the history is missing by mistake", async () => {
  await (await site.store()).set("no history", 1);
  await site.restart();
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  // There's no point in trying over and over.
  assert.equal(await (await site.store()).hasAlarm(), false);
  await site.advance(2 * HOUR);
  await site.tick();
  await (await site.store()).runAlarm();
  const alert = "Event history isn't being saved";
  assert.ok((await (await site.store()).emails()).includes(alert));

  await (await site.store()).set("no history", 0);
  await site.restart();
  assert.equal((await site.history("bristol-manual")).length, 1);
});

test("alerts wait, without retrying, until email is set up", async () => {
  await (await site.store()).set("no email", 1);
  site.feeds.events.set("bristol-manual", [
    { uid: "broken", lines: ["DTSTART:nonsense"] },
  ]);
  await site.events("bristol", "LHR");
  await site.finishWork();
  assert.equal(await (await site.store()).hasAlarm(), false);
  assert.deepEqual(await (await site.store()).emails(), []);
  await (await site.store()).set("no email", 0);
  await site.tick();
  await (await site.store()).runAlarm();
  assert.equal((await (await site.store()).emails()).length, 1);
});
