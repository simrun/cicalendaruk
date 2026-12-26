import assert from "node:assert/strict";
import { test } from "node:test";

import { feedNames } from "../src/config.ts";
import { event, weeklySeries, type FakeEvent } from "./fake-feeds.ts";
import { intensive, jam, refreshAll, waitFor, useSite } from "./helpers.ts";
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

test("feeds are fetched at most once a minute", async () => {
  await Promise.all(
    ["LHR", "MAN", "AMS"].map((l) => site.events("bristol", l)),
  );
  assert.deepEqual(site.feeds.requests, ["bristol-manual"]);
  await site.advance(MINUTE - 1);
  await site.events("bristol", "LHR");
  assert.equal(site.feeds.requests.length, 1);
  await site.advance(1);
  await site.events("bristol", "LHR");
  assert.equal(site.feeds.requests.length, 2);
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

test("subscriptions only refresh feeds that the timer missed", async () => {
  await site.subscribe("bristol=all");
  await site.advance(30 * MINUTE);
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
