import assert from "node:assert/strict";
import { test } from "node:test";

import { feedNames } from "../src/config.ts";
import { event, weeklySeries, type FakeEvent } from "./fake-feeds.ts";
import {
  fillFeeds,
  intensive,
  jam,
  many,
  refreshAll,
  useSite,
  waitFor,
} from "./helpers.ts";
import { DAY, HOUR, MINUTE, START } from "./site.ts";

const site = useSite();

test("organisers' changes appear when someone opens the page", async () => {
  const steps: [FakeEvent[], string[]][] = [
    [[jam], ["2026-12-18T19:00:00 Jam"]],
    [
      [jam, intensive],
      ["2026-12-18T19:00:00 Jam", "2027-01-01 Intensive"],
    ],
    [
      [
        event(
          "jam@google.com",
          "Late jam",
          "20261218T200000Z",
          "20261218T220000Z",
        ),
        intensive,
      ],
      ["2026-12-18T20:00:00 Late jam", "2027-01-01 Intensive"],
    ],
    [[intensive], ["2027-01-01 Intensive"]],
  ];
  for (const [events, expected] of steps) {
    site.feeds.events.set("bristol-manual", events);
    await site.advance(MINUTE);
    assert.deepEqual(await site.shown("bristol", "LHR"), expected);
  }
});

test("organisers can change one date of a series", async () => {
  const [series, moved] = weeklySeries();
  site.feeds.events.set("bristol-manual", [series]);
  const before = await site.shown("bristol", "LHR");
  assert.ok(before.includes("2026-12-16T19:00:00 Weekly class"));

  site.feeds.events.set("bristol-manual", [series, moved]);
  await site.advance(MINUTE);
  const after = await site.shown("bristol", "LHR");
  assert.ok(!after.includes("2026-12-16T19:00:00 Weekly class"));
  assert.ok(after.includes("2026-12-17T20:00:00 Weekly class (new time)"));
  assert.equal(after.length, before.length);

  await site.finishWork();
  assert.deepEqual(
    (await site.history()).map(({ change }) => change),
    ["added", "changed"],
  );
});

test("pages only get the events again if they changed", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  const { version } = await site.events("bristol", "LHR");
  const refresh = async () => {
    await site.advance(MINUTE);
    const response = await site.fetch(
      `/events/bristol.json?refresh=${version}`,
    );
    return (await response.json()) as Awaited<ReturnType<typeof site.events>>;
  };
  const unchanged = await refresh();
  assert.equal(unchanged.version, version);
  assert.equal(unchanged.feeds[0].events, undefined);
  assert.equal(
    unchanged.feeds[0].checked,
    new Date(START + MINUTE).toISOString(),
  );
  site.feeds.events.set("bristol-manual", [jam, intensive]);
  assert.equal((await refresh()).feeds[0].events?.length, 2);
});

test("feeds are fetched at most every 10 seconds", async () => {
  await Promise.all(
    ["LHR", "MAN", "AMS"].map((l) => site.events("bristol", l)),
  );
  assert.deepEqual(site.feeds.requests, ["bristol-manual"]);
  await site.advance(10_000 - 1);
  await site.events("bristol", "LHR");
  assert.equal(site.feeds.requests.length, 1);
  await site.advance(1);
  await site.events("bristol", "LHR");
  assert.equal(site.feeds.requests.length, 2);
});

/** Visits Bristol's page this often, and returns how many caused a fetch. */
async function poll(visits: number, seconds = 10): Promise<number> {
  const before = site.feeds.requests.length;
  for (let i = 0; i < visits; i++) {
    await site.advance(seconds * 1000);
    await site.events("bristol", "LHR");
  }
  return site.feeds.requests.length - before;
}

test("someone who keeps refreshing is limited to once a minute", async () => {
  await site.events("bristol", "LHR");
  // It has 19 left, and gets 3 back during this.
  assert.equal(await poll(22), 22);
  assert.equal(await poll(60), 10);
  // This isn't forgotten when Cloudflare clears the object's memory.
  await (await site.store()).restart().catch(() => {});
  assert.equal(await poll(12), 2);

  // Another feed isn't affected.
  site.feeds.requests = [];
  await site.events("southwest", "LHR");
  assert.deepEqual(site.feeds.requests, ["southwest-gloucestershire-manual"]);

  // It gets back one a minute, but never more than 20.
  await site.advance(5 * MINUTE);
  assert.equal(await poll(6, 10), 6);
  assert.equal(await poll(6, 10), 1);
  await site.advance(DAY);
  assert.equal(await poll(40), 26);
});

test("edits appear within a minute, even if someone keeps refreshing", async () => {
  await site.events("bristol", "LHR");
  await poll(60);
  site.feeds.events.set("bristol-manual", [jam]);
  await poll(6);
  assert.deepEqual(await site.shown("bristol"), ["2026-12-18T19:00:00 Jam"]);
});

test("old feeds are always refreshed, whoever has been refreshing", async () => {
  await site.events("bristol", "LHR");
  await poll(60);
  // Every location is blocked for a while, then one gets through.
  site.feeds.fault = "captcha";
  await site.advance(MINUTE);
  for (const location of ["LHR", "MAN", "CDG"]) {
    const before = site.feeds.requests.length;
    await site.events("bristol", location);
    assert.equal(site.feeds.requests.length, before + 1, location);
  }
  site.feeds.fault = undefined;
  const { feeds } = await site.events("bristol", "AMS");
  assert.equal(feeds[0].checked, new Date(site.now).toISOString());

  await poll(60);
  await site.advance(30 * MINUTE);
  site.feeds.requests = [];
  for (let i = 0; i < 4; i++) await site.tick();
  assert.ok(site.feeds.requests.includes("bristol-manual"));
});

test("a copy only counts as including edits made before its fetch", async () => {
  const started = new Date(site.now).toISOString();
  site.feeds.delay = 300;
  const refreshed = site.events("bristol", "LHR");
  await waitFor(() => site.feeds.requests.length === 1);
  await site.advance(3000);
  const { now, feeds } = await refreshed;
  assert.equal(feeds[0].checked, started);
  assert.equal(now, new Date(site.now).toISOString());
});

test("a slow fetch doesn't undo a more recent one", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  const { chosen, startedAt } = await (
    await site.store()
  ).chooseFeeds(["bristol-manual"], "LHR", 0);
  assert.deepEqual(chosen, ["bristol-manual"]);
  const old = new Response(site.feeds.text("bristol-manual")).body!;

  site.feeds.events.set("bristol-manual", [jam, intensive]);
  await site.advance(15_000);
  assert.equal((await site.shown("bristol", "MAN")).length, 2);
  await (await site.store()).save("bristol-manual", old, "LHR", startedAt);
  assert.equal((await site.shown("bristol")).length, 2);
});

test("a visitor waits for someone else's refresh", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  site.feeds.events.set("bristol-manual", [jam, intensive]);
  await site.advance(MINUTE);
  site.feeds.delay = 1000;
  // Slow enough to notice if they get a reply before the events are ready.
  await (await site.store()).set("step delay", 200);
  const first = site.shown("bristol", "LHR");
  await waitFor(() => site.feeds.requests.length === 2);
  assert.equal((await site.shown("bristol", "MAN")).length, 2);
  assert.equal(site.feeds.requests.length, 2);
  assert.equal((await first).length, 2);
  await (await site.store()).set("step delay", 0);

  // If that fails, they try themselves.
  await site.advance(MINUTE);
  site.feeds.delay = 300;
  site.feeds.fault = "captcha";
  const blocked = site.events("bristol", "LHR");
  await waitFor(() => site.feeds.requests.length === 3);
  const second = site.events("bristol", "MAN");
  await blocked;
  site.feeds.fault = undefined;
  assert.equal(
    (await second).feeds[0].checked,
    new Date(site.now).toISOString(),
  );
});

test("old events are never marked as new", async () => {
  const bristol = async () => {
    const [{ checked, events }] = (await site.events("bristol")).feeds;
    return `${events?.length} from ${checked}`;
  };
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  const before = await bristol();
  site.feeds.events.set("bristol-manual", [jam, intensive]);
  await site.advance(MINUTE);
  await (await site.store()).set("step delay", 100);

  let done = false;
  const refreshed = site.events("bristol", "LHR").then(() => (done = true));
  const seen = new Set<string>();
  while (!done) {
    seen.add(await bristol());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await refreshed;
  // Having the new events early is fine, as the page then checks again.
  const [oldTime, newTime] = [START, START + MINUTE].map((time) =>
    new Date(time).toISOString(),
  );
  assert.ok(seen.has(before));
  assert.ok(!seen.has(`1 from ${newTime}`));
  assert.equal(before, `1 from ${oldTime}`);
  assert.equal(await bristol(), `2 from ${newTime}`);
});

test("a refresh with too many changes for one run waits for them", async () => {
  site.feeds.events.set("bristol-manual", many(450));
  const { feeds } = await site.events("bristol", "LHR");
  assert.equal(feeds[0].events?.length, 450);
  assert.equal(feeds[0].checked, new Date(site.now).toISOString());
});

test("visitors don't wait for work caused by a deployment", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  await (await site.store()).forgetVersion();
  await (await site.store()).restart().catch(() => {});
  const refreshing = await (
    await site.store()
  ).isRefreshing(["bristol-manual"]);
  const [{ waiting }] = await site.query<{ waiting: number }>(
    "SELECT count(*) AS waiting FROM meta WHERE key = 'progress' AND value ->> '$.version' = 'old'",
  );
  assert.ok(waiting > 0);
  assert.equal(refreshing, false);
});

test("a refresh finishes even if the visitor leaves", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  site.feeds.delay = 500;
  await site.fetch("/events/bristol.json?refresh=", {
    headers: { "X-Test-Leave": "yes" },
  });
  assert.equal(site.feeds.requests.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal((await site.shown("bristol")).length, 1);
});

test("a feed that can't be saved doesn't affect anything else", async () => {
  fillFeeds(site);
  await refreshAll(site);
  await site.stopAfter(1);
  site.feeds.events.set("bristol-manual", [jam]);
  await site.advance(HOUR);
  const { feeds } = await site.events("southwest", "LHR");
  assert.ok(feeds.every((feed) => feed.checked));

  // The timer still does its other jobs.
  await site.advance(DAY);
  await site.stopAfter(0);
  await site.tick();
  const [{ value }] = await site.query<{ value: string }>(
    "SELECT value FROM meta WHERE key = 'day'",
  );
  assert.equal(value, new Date(site.now).toISOString().slice(0, 10));
});

test("the first request for a page doesn't wait for a refresh", async () => {
  await site.events("bristol");
  assert.deepEqual(site.feeds.requests, []);
});

test("the timer refreshes every feed every 30 minutes", async () => {
  await refreshAll(site);
  assert.deepEqual(site.feeds.requests.toSorted(), feedNames.toSorted());
  site.feeds.requests = [];
  for (let i = 0; i < 12; i++) {
    const before = site.feeds.requests.length;
    await site.tick();
    assert.ok(site.feeds.requests.length - before <= 3);
    await site.advance(5 * MINUTE);
  }
  for (const name of feedNames) {
    const count = site.feeds.requests.filter((n) => n === name).length;
    assert.equal(count, 2, name);
  }
});

test("staging's slower timer still gets to every feed, without alerts", async () => {
  fillFeeds(site);
  let oldest = 0;
  // For more than a day, as that's when old feeds cause an alert.
  for (let run = 0; run < 60; run++) {
    await site.tick();
    await site.advance(30 * MINUTE);
    if (run < 4) continue;
    const feeds = await site.query<{ checked_at: number }>(
      "SELECT checked_at FROM feeds",
    );
    for (const { checked_at } of feeds) {
      oldest = Math.max(oldest, site.now - checked_at);
    }
  }
  assert.ok(oldest <= 2 * HOUR, `${oldest / MINUTE} minutes`);
  await site.finishWork();
  assert.deepEqual(await (await site.store()).emails(), []);
});

test("a visit just before the timer runs doesn't leave feeds old", async () => {
  fillFeeds(site);
  await refreshAll(site);
  await site.advance(24 * MINUTE);
  await site.events("london", "LHR");
  let oldest = 0;
  for (let i = 0; i < 24; i++) {
    await site.advance(5 * MINUTE);
    const { feeds } = await site.events("london");
    for (const { checked } of feeds) {
      oldest = Math.max(oldest, site.now - Date.parse(checked!));
    }
    await site.tick();
  }
  // 30 minutes, up to 5 for the timer, and 10 more if many are due at once.
  assert.ok(oldest <= 45 * MINUTE, `${oldest / MINUTE} minutes`);
});

test("subscriptions only refresh feeds that the timer missed", async () => {
  await site.subscribe("bristol=all");
  await site.advance(44 * MINUTE);
  await site.subscribe("bristol=all");
  assert.equal(site.feeds.requests.length, 1);
  await site.advance(MINUTE);
  await site.subscribe("bristol=all");
  await waitFor(() => site.feeds.requests.length === 2);
});

test("a blocked location is avoided, then tried again", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  for (const fault of [
    "captcha",
    "captcha with a success status",
    "cut off",
    "error",
    "unreachable",
  ] as const) {
    await site.advance(HOUR);
    site.feeds.requests = [];
    site.feeds.fault = fault;
    await site.events("bristol", "LHR");
    await site.events("bristol", "LHR");
    assert.equal(site.feeds.requests.length, 1, fault);

    // Another location doesn't have to wait.
    site.feeds.fault = undefined;
    const { feeds } = await site.events("bristol", "MAN");
    assert.equal(site.feeds.requests.length, 2, fault);
    assert.equal(feeds[0].checked, new Date(site.now).toISOString());
    assert.equal(feeds[0].events?.length, 1);

    await site.advance(14 * MINUTE);
    await site.events("bristol", "LHR");
    assert.equal(site.feeds.requests.length, 2, fault);
    await site.advance(MINUTE);
    await site.events("bristol", "LHR");
    assert.equal(site.feeds.requests.length, 3, fault);
  }
});

test("the last good copy is kept while every location is blocked", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  site.feeds.fault = "captcha with a success status";
  for (let i = 0; i < 5; i++) {
    await site.advance(6 * HOUR);
    for (const location of ["LHR", "MAN"])
      await site.events("bristol", location);
    await site.tick();
  }
  const { feeds } = await site.events("bristol");
  assert.equal(feeds[0].checked, new Date(START).toISOString());
  assert.equal(feeds[0].events?.length, 1);
  assert.equal((await site.subscribe("bristol=all")).status, 200);

  await site.finishWork();
  const emails = async () =>
    (await (await site.store()).emails()).filter((e) => e.includes("bristol"));
  const alert = "bristol-manual hasn't updated for a day";
  assert.deepEqual(await emails(), [alert]);

  // Recovers, and can send another alert next time.
  site.feeds.fault = undefined;
  await site.advance(DAY);
  await site.events("bristol", "LHR");
  assert.equal(
    (await site.events("bristol")).feeds[0].checked,
    new Date(site.now).toISOString(),
  );
  site.feeds.fault = "error";
  await site.advance(DAY);
  await site.tick();
  await site.finishWork();
  assert.deepEqual(await emails(), [alert, alert]);
});
