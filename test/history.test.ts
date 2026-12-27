import assert from "node:assert/strict";
import { test } from "node:test";

import { describeSite } from "../src/worker/alerts.ts";
import { batchHistory, summarise } from "../scripts/batch-history.ts";
import {
  bookwhenEvent,
  event,
  weeklySeries,
  type FakeEvent,
} from "./fake-feeds.ts";
import { intensive, jam, useSite } from "./helpers.ts";
import { DAY, HOUR, MINUTE, START } from "./site.ts";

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
    site.fetch("/admin/import", {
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
  await site.fetch("/admin/import", {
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

/** A history with every kind of change, and what the site shows for it. */
async function makeHistory() {
  const [expires, copy, stays] = [
    bookwhenEvent("x", "s1", "Expires", "20261201"),
    bookwhenEvent("x", "s2", "Copy of: Expires", "20261216"),
    bookwhenEvent("x", "s3", "Stays", "20270301"),
  ];
  const removed = event(
    "removed@google.com",
    "Removed",
    "20270101",
    "20270102",
  );
  const renamed = event("jam@google.com", "Renamed", "20270103", "20270104");
  const past = {
    feed: "brighton-movingstillness",
    uid: "bwnp-x-ev-s0-20240601190000",
    ics: "BEGIN:VEVENT\r\nUID:bwnp-x-ev-s0-20240601190000\r\nDTSTART:20240601T180000Z\r\nSUMMARY:Imported\r\nEND:VEVENT\r\n",
  };
  await post("/admin/import", [past]);
  site.feeds.events.set("brighton-movingstillness", [expires, copy, stays]);
  site.feeds.events.set("bristol-manual", [jam, removed, ...weeklySeries()]);
  const visit = async () => {
    await site.events("brighton", "LHR");
    await site.events("bristol", "LHR");
  };
  await visit();
  await site.advance(DAY);
  site.feeds.events.set("bristol-manual", [renamed, ...weeklySeries()]);
  await visit();
  await site.advance(35 * DAY);
  site.feeds.events.set("brighton-movingstillness", [stays]);
  await visit();
  await site.finishWork();
  return { feeds: site.feeds, now: site.now, visit };
}

function post(path: string, body: unknown): Promise<Response> {
  return site.fetch(path, {
    method: "POST",
    headers: { Authorization: "Bearer test-token" },
    body: JSON.stringify(body),
  });
}

async function snapshot() {
  const events = async (region: "brighton" | "bristol") =>
    (await site.events(region)).feeds[0].events;
  const file = async (query: string) => (await site.subscribe(query)).text();
  return {
    brighton: await events("brighton"),
    bristol: await events("bristol"),
    // These include when each event last changed.
    brightonFile: await file("brighton=all"),
    bristolFile: await file("bristol=all"),
  };
}

test("a wiped site can be restored from its history", async () => {
  const { feeds, now, visit } = await makeHistory();
  const before = await snapshot();
  const titles = JSON.stringify(before.brighton);
  assert.match(titles, /Expires/);
  assert.match(titles, /Imported/);
  assert.doesNotMatch(titles, /Copy of/);
  assert.match(before.bristolFile, /Renamed/);
  const history = await site.history();

  for (const order of ["restore first", "fetch first"]) {
    // Also empties the history, like a new site.
    await site.reset();
    site.feeds.events.clear();
    for (const [name, events] of feeds.events) {
      site.feeds.events.set(name, events);
    }
    await site.setClock(now);
    if (order === "fetch first") await visit();
    for (const batch of batchHistory(history)) {
      assert.equal((await post("/admin/restore", batch)).status, 200);
    }
    if (order === "restore first") await visit();
    await site.finishWork();
    assert.deepEqual(await snapshot(), before, order);

    // The new site has the old history too.
    const ids = new Set((await site.history()).map(({ id }) => id));
    for (const { id } of history) assert.ok(ids.has(id));
    // Restoring again changes nothing.
    const count = ids.size;
    for (const batch of batchHistory(history)) {
      const response = await post("/admin/restore", batch);
      assert.deepEqual(await response.json(), { restored: 0 });
    }
    await site.finishWork();
    assert.equal((await site.history()).length, count);
    assert.deepEqual(await snapshot(), before, order);
  }
});

test("restoring keeps when each event was first seen", async () => {
  const feed = "brighton-movingstillness";
  const original = bookwhenEvent("x", "s1", "Jam", "20261201");
  const copy = bookwhenEvent("x", "s2", "Silent jam", "20261201");
  const stays = bookwhenEvent("x", "s3", "Stays", "20270301");
  site.feeds.events.set(feed, [original, stays]);
  await site.events("brighton", "LHR");
  await site.advance(DAY);
  site.feeds.events.set(feed, [original, copy, stays]);
  await site.events("brighton", "LHR");
  await site.finishWork();
  const history = await site.history();
  const { now } = site;

  for (const order of ["restore first", "fetch first"]) {
    await site.reset();
    await site.setClock(now + DAY);
    site.feeds.events.set(feed, [original, copy, stays]);
    if (order === "fetch first") await site.events("brighton", "LHR");
    for (const batch of batchHistory(history))
      await post("/admin/restore", batch);
    if (order === "restore first") await site.events("brighton", "LHR");
    site.feeds.events.set(feed, [stays]);
    await site.advance(35 * DAY);
    assert.deepEqual(
      await site.shown("brighton", "LHR"),
      ["2026-12-01T19:00:00 Jam", "2027-03-01T19:00:00 Stays"],
      order,
    );
  }
});

test("events imported by mistake can be removed, but not others", async () => {
  const feed = "brighton-movingstillness";
  const expires = bookwhenEvent("x", "s1", "Expires", "20261201");
  const stays = bookwhenEvent("x", "s2", "Stays", "20270301");
  const past = (uid: string) => ({
    feed,
    uid,
    ics: `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20240601T180000Z\r\nSUMMARY:${uid}\r\nEND:VEVENT\r\n`,
  });
  site.feeds.events.set(feed, [expires, stays]);
  await site.events("brighton", "LHR");
  await site.advance(35 * DAY);
  site.feeds.events.set(feed, [stays]);
  await site.events("brighton", "LHR");
  await post("/admin/import", [past("Mistake"), past("Fine")]);
  assert.equal((await site.shown("brighton")).length, 4);

  const uids = ["Mistake", expires.uid, stays.uid, "unknown"];
  // It has to work whether or not the changes have reached D1.
  for (const removed of [1, 0]) {
    const response = await post(
      "/admin/remove-imported",
      uids.map((uid) => ({ feed, uid })),
    );
    assert.deepEqual(await response.json(), { removed });
    await site.finishWork();
  }
  const expected = [
    "2024-06-01T19:00:00 Fine",
    "2026-12-01T19:00:00 Expires",
    "2027-03-01T19:00:00 Stays",
  ];
  assert.deepEqual(await site.shown("brighton"), expected);
  const history = await site.history();
  assert.deepEqual(
    history.filter(({ uid }) => uid === "Mistake").map((row) => row.change),
    ["imported", "removed"],
  );

  // A new site that starts from this history doesn't have it either.
  const { now } = site;
  await site.reset();
  await site.setClock(now);
  site.feeds.events.set(feed, [stays]);
  for (const batch of batchHistory(history))
    await post("/admin/restore", batch);
  assert.deepEqual(await site.shown("brighton", "LHR"), expected);
});

test("a history combined from two sites can be restored", async () => {
  // Staging has an event, which production later sees added, then removed.
  const add = async (...events: FakeEvent[]) => {
    site.feeds.events.set("bristol-manual", events);
    await site.events("bristol", "LHR");
    await site.finishWork();
  };
  const renamed = event("i@google.com", "New name", "20270101", "20270102");
  await add(jam, intensive);
  const staging = await site.history();

  await site.reset();
  await site.advance(15 * DAY);
  await add(jam, renamed);
  await site.advance(DAY);
  await add(renamed);
  // Staging's older rows are added after production's.
  for (const batch of batchHistory(staging))
    await post("/admin/restore", batch);
  await site.finishWork();
  assert.deepEqual(await site.shown("bristol"), ["2027-01-01 New name"]);
  const combined = await site.history();
  assert.deepEqual(
    combined.map(({ change }) => change),
    ["added", "added", "removed", "added", "added"],
  );

  assert.deepEqual(summarise(combined).get("bristol-manual"), {
    current: 1,
    past: 0,
  });
  // It's long enough ago to look as if it expired.
  await site.advance(60 * DAY);
  assert.deepEqual(await site.shown("bristol", "LHR"), ["2027-01-01 New name"]);

  await site.reset();
  // The site also has to sort them, in case they're sent in the wrong order.
  await post("/admin/restore", combined);
  assert.deepEqual(await site.query("SELECT uid, json FROM events"), [
    {
      uid: "i@google.com",
      json: '{"title":"New name","start":"2027-01-01","end":"2027-01-02"}',
    },
  ]);
});

test("restoring doesn't replace newer events", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  await site.finishWork();
  const [row] = await site.history();
  site.feeds.events.set("bristol-manual", [
    event("jam@google.com", "Newer", "20270103", "20270104"),
  ]);
  await site.advance(DAY);
  await site.events("bristol", "LHR");
  assert.deepEqual(await (await post("/admin/restore", [row])).json(), {
    restored: 0,
  });
  assert.deepEqual(await site.shown("bristol"), ["2027-01-03 Newer"]);
});

test("restoring copes with an erased event, and rejects nonsense", async () => {
  const row = {
    id: "1",
    at: new Date(START).toISOString(),
    feed: "bristol-manual",
    uid: "erased",
    change: "added",
    ics: "",
  };
  assert.deepEqual(await (await post("/admin/restore", [row])).json(), {
    restored: 0,
  });
  for (const wrong of [
    { feed: "other" },
    { change: "other" },
    { at: "never" },
    { ics: 1 },
  ]) {
    assert.equal(
      (await post("/admin/restore", [{ ...row, ...wrong }])).status,
      400,
    );
  }
  const noToken = await site.fetch("/admin/restore", {
    method: "POST",
    body: "[]",
  });
  assert.equal(noToken.status, 404);
});

test("alerts say which site they're about", async () => {
  const live = describeSite("production", "Problem", "Details.");
  assert.equal(live.subject, "[Live site] Problem");
  assert.match(live.text, /^Details\.\n\nThis is about the live site/);
  const staging = describeSite("staging", "Problem", "Details.");
  assert.equal(staging.subject, "[Staging] Problem");
  assert.match(staging.text, /visitors to the live site aren't affected/);
});

test("maintainers can send a test alert", async () => {
  const store = await site.store();
  const send = async () => (await post("/admin/test-alert", null)).json();
  assert.deepEqual(await send(), { sent: true, problem: null });
  assert.deepEqual(await store.emails(), ["Test alert"]);
  await store.set("email down", 1);
  assert.deepEqual(await send(), {
    sent: false,
    problem: "Error: Email is down",
  });
  await store.set("no email", 1);
  assert.deepEqual(await send(), {
    sent: false,
    problem: "Email isn't set up",
  });
  const noToken = await site.fetch("/admin/test-alert", { method: "POST" });
  assert.equal(noToken.status, 404);
  assert.equal((await post("/admin/other", null)).status, 404);
});
