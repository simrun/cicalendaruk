import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { batchHistory } from "../scripts/batch-history.ts";
import { upgrades } from "../src/worker/upgrades.ts";
import { bookwhenEvent, event, weeklySeries } from "./fake-feeds.ts";
import { jam, many, refreshAll, useSite } from "./helpers.ts";
import { DAY, MINUTE } from "./site.ts";

const site = useSite();

test("only events that changed are processed", async () => {
  site.feeds.events.set("bristol-manual", many(100));
  await site.events("bristol", "LHR");
  const versions = () =>
    site.query<{ uid: string; changed_at: number }>(
      "SELECT uid, changed_at FROM events ORDER BY uid",
    );
  const before = await versions();
  const [first] = site.feeds.events.get("bristol-manual")!;
  first.lines[first.lines.length - 1] = "SUMMARY:New name";
  await site.advance(MINUTE);
  const shown = await site.shown("bristol", "LHR");
  assert.ok(shown.some((title) => title.endsWith("New name")));
  const changed = (await versions()).filter(
    ({ changed_at }, i) => changed_at !== before[i].changed_at,
  );
  assert.deepEqual(changed, [{ uid: first.uid, changed_at: site.now }]);
});

test("many small updates give the same result as starting again", async () => {
  // Predictable, so that a failure can be repeated.
  let seed = 1;
  const random = (limit: number) => {
    seed = (seed * 48271) % 0x7fffffff;
    return seed % limit;
  };
  let events = [...many(30), ...weeklySeries()];
  for (let round = 0; round < 12; round++) {
    events = events.filter(() => random(10) > 0);
    for (const e of events) {
      if (random(6) === 0) e.lines[2] = `SUMMARY:Edited in round ${round}`;
    }
    events.push(...many(random(6), `Round ${round}`));
    site.feeds.events.set("bristol-manual", events);
    await site.advance(MINUTE);
    await site.events("bristol", "LHR");
  }
  const result = async () => ({
    shown: (await site.events("bristol", "LHR")).feeds[0].events,
    // The time of the last change is meant to differ.
    subscription: (await (await site.subscribe("bristol=all")).text()).replace(
      /DTSTAMP.*/g,
      "",
    ),
  });
  const updated = await result();
  assert.ok(updated.shown!.length > 20);

  await site.reset();
  site.feeds.events.set("bristol-manual", events);
  assert.deepEqual(await result(), updated);
});

test("work that's stopped partway is finished later", async () => {
  const first = many(95);
  const second = [
    ...first.slice(50).map((e) => ({ ...e, lines: [...e.lines] })),
    ...many(45, "New"),
    ...weeklySeries(),
  ];
  for (const e of second.slice(0, 20)) e.lines[2] = "SUMMARY:Edited";

  interface Result {
    stops: number;
    shown: string[];
    subscription: string;
    history: string[];
  }
  const run = async (steps: number): Promise<Result> => {
    await site.reset();
    site.feeds.events.set("bristol-manual", first);
    await site.events("bristol", "LHR");
    const before = (await site.shown("bristol")).join();

    site.feeds.events.set("bristol-manual", second);
    await site.stopAfter(steps);
    let stops = 0;
    for (;;) {
      assert.ok(stops < 100, "It isn't making progress");
      await site.advance(15 * MINUTE);
      await site.events("bristol", "LHR");
      const [{ finished }] = await site.query<{ finished: number }>(
        `SELECT checked_at = ${site.now} AND
          next_output IS NULL AS finished
          FROM feeds WHERE name = 'bristol-manual'`,
      );
      // Nobody sees half of the changes.
      const shown = (await site.shown("bristol")).join();
      if (shown !== before && steps) {
        assert.equal(shown, expected.shown.join(), `after ${stops} stops`);
      }
      assert.equal((await site.subscribe("bristol=all")).status, 200);
      if (finished) break;
      stops++;
    }
    await site.finishWork();
    return {
      stops,
      shown: await site.shown("bristol"),
      subscription: (
        await (await site.subscribe("bristol=all")).text()
      ).replace(/DTSTAMP.*/g, ""),
      history: (await site.history())
        .map(({ change, uid }) => `${change} ${uid}`)
        .sort(),
    };
  };

  const { stops: none, ...expected } = await run(0);
  assert.equal(none, 0);
  for (const steps of [1, 2, 5]) {
    const { stops, ...actual } = await run(steps);
    assert.ok(stops > 1, `${stops} stops`);
    assert.deepEqual(actual, expected, `stopping after ${steps}`);
  }
});

test("a first copy that's stopped partway isn't shown", async () => {
  site.feeds.events.set("bristol-manual", many(95));
  await site.stopAfter(1);
  for (let i = 0; i < 3; i++) {
    await site.advance(15 * MINUTE);
    await site.events("bristol", "LHR");
    const { feeds } = await site.events("bristol");
    assert.deepEqual([feeds[0].checked, feeds[0].events], [null, []]);
    assert.equal((await site.subscribe("bristol=all")).status, 503);
  }
  await site.stopAfter(0);
  await site.finishWork();
  await site.advance(15 * MINUTE);
  assert.equal((await site.shown("bristol", "LHR")).length, 95);
});

test("changes that are only partly saved aren't shown the next day", async () => {
  site.feeds.events.set("bristol-manual", [
    ...many(50),
    // The site rebuilds the feed each day to show more of this.
    event(
      "forever@google.com",
      "Forever",
      "20261201",
      "20261202",
      "RRULE:FREQ=YEARLY",
    ),
  ]);
  await site.events("bristol", "LHR");
  const before = await site.shown("bristol");
  site.feeds.events.set("bristol-manual", many(95, "Other"));
  await site.stopAfter(1);
  await site.advance(15 * MINUTE);
  await site.events("bristol", "LHR").catch(() => {});
  await site.stopAfter(0);
  await loseNewText();
  // Tomorrow it's rebuilt anyway, but it isn't ready.
  site.feeds.fault = "error";
  await site.advance(DAY);
  await site.tick();
  assert.deepEqual(await site.shown("bristol"), before);
  site.feeds.fault = undefined;
  await site.events("bristol", "MAN");
  assert.equal((await site.shown("bristol")).length, 95);
});

test("events don't disappear while they expire or return", async () => {
  const old = bookwhenEvent("x", "s1", "Old", "20260901");
  const other = bookwhenEvent("x", "s2", "Other", "20270301");
  site.feeds.events.set("brighton-movingstillness", [old, other]);
  await site.events("brighton", "LHR");
  await site.stopAfter(1);
  for (const events of [[other], [old, other]]) {
    site.feeds.events.set("brighton-movingstillness", events);
    await site.advance(15 * MINUTE);
    await site.events("brighton", "LHR").catch(() => {});
    for (let i = 0; i < 8; i++) {
      const shown = await site.shown("brighton");
      assert.ok(shown.includes("2026-09-01T19:00:00 Old"));
      await (await site.store()).runAlarm().catch(() => {});
    }
  }
});

test("an alarm finishes work without another refresh", async () => {
  site.feeds.events.set("bristol-manual", many(10));
  // Stops once everything is saved, but not yet ready to send.
  await site.stopAfter(1);
  await site.events("bristol", "LHR").catch(() => {});
  await site.finishWork();
  assert.equal((await site.shown("bristol")).length, 10);
  assert.equal(site.feeds.requests.length, 1);
});

test("one unreadable event doesn't affect the others", async () => {
  const broken = { uid: "broken@google.com", lines: ["DTSTART:nonsense"] };
  site.feeds.events.set("bristol-manual", [jam, broken]);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);
  assert.equal((await site.subscribe("bristol=all")).status, 200);
  await site.finishWork();
  assert.deepEqual(await (await site.store()).emails(), [
    "An event in bristol-manual couldn't be read",
  ]);
});

test("filters hide events, including past ones, in one region", async () => {
  site.feeds.events.set("bristol-manual", [
    jam,
    event("1@google.com", "Old [not in southwest]", "20250101", "20250102"),
    event(
      "2@google.com",
      "Course [no long]",
      "20270101",
      "20270102",
      "RRULE:FREQ=DAILY;COUNT=5",
    ),
    event("3@google.com", "Class [no long]", "20270101", "20270102"),
  ]);
  assert.equal((await site.shown("bristol", "LHR")).length, 1 + 1 + 5 + 1);
  assert.deepEqual(await site.shown("southwest", "LHR"), [
    "2026-12-18T19:00:00 Jam",
    "2027-01-01 Class [no long]",
  ]);
  const titles = async (query: string) =>
    (await (await site.subscribe(query)).text()).match(/SUMMARY/g)?.length;
  assert.equal(await titles("bristol=all"), 4);
  assert.equal(await titles("southwest=all"), 2);
});

test("unfinished copies of Bookwhen events are stored but not shown", async () => {
  const titles = [
    "Copy of: Class",
    "copy 2 of: Class",
    "Copycat workshop",
    "A copy of: nothing",
  ];
  const events = titles.map((title, i) =>
    bookwhenEvent("x", `s${i}`, title, "20261220"),
  );
  site.feeds.events.set("brighton-movingstillness", events);
  // Only Bookwhen does this, so elsewhere it could be a real title.
  site.feeds.events.set("bristol-manual", [
    event("1@google.com", "Copy of: Class", "20261220", "20261221"),
  ]);
  const text = await (await site.subscribe("brighton=all")).text();
  assert.deepEqual(
    [...text.matchAll(/SUMMARY:(.*)\r/g)].map((match) => match[1]).sort(),
    ["A copy of: nothing", "Copycat workshop"],
  );
  assert.equal((await site.shown("brighton")).length, 2);
  assert.equal((await site.shown("bristol", "LHR")).length, 1);

  await site.finishWork();
  const history = await site.history("brighton-movingstillness");
  assert.equal(history.length, 4);

  // It appears once the organiser renames it.
  events[0].lines[events[0].lines.length - 1] = "SUMMARY:New class";
  await site.advance(MINUTE);
  assert.ok(
    (await site.shown("brighton", "LHR")).some((t) => t.endsWith("New class")),
  );
});

test("large feeds are stored in several rows", async () => {
  const events = many(300);
  for (const e of events) e.lines.push(`DESCRIPTION:${"é".repeat(5000)}`);
  site.feeds.events.set("bristol-manual", events);
  assert.equal((await site.shown("bristol", "LHR")).length, 300);
  const text = await (await site.subscribe("bristol=all")).text();
  assert.equal(text.match(/BEGIN:VEVENT/g)?.length, 300);
  const [{ chunks }] = await site.query<{ chunks: number }>(
    `SELECT count(*) AS chunks FROM outputs
      WHERE format = 'ics' AND region = 'bristol' AND state = 'live'`,
  );
  assert.ok(chunks > 1);
});

test("existing steps for upgrading the database haven't changed", () => {
  const hashes = upgrades.map((sql) =>
    createHash("sha256").update(sql).digest("hex").slice(0, 16),
  );
  // Tests start with an empty database, so wouldn't notice that a deployed one
  // is missing a change. If this fails, undo your edit and add a new step. Only
  // add to this list, never change what's in it.
  assert.deepEqual(hashes, [
    "b499ccd980c5c8e1",
    "4f53c14c5c4346f0",
    "3a0f305bbae658aa",
    "c05ca85bcac20965",
    "4ee746a1d20d3ef5",
    "941b3bdea8f69183",
    "50940559043bc0d6",
  ]);
});

test("restarting doesn't repeat upgrades or lose anything", async () => {
  site.feeds.events.set("bristol-manual", many(3));
  await site.events("bristol", "LHR");
  await site.restart();
  assert.equal((await site.shown("bristol")).length, 3);
  const [{ value }] = await site.query<{ value: string }>(
    "SELECT value FROM meta WHERE key = 'upgrades'",
  );
  assert.equal(Number(value), upgrades.length);
});

for (const from of [1, 4, 6]) {
  test(`a database after upgrade ${from} is upgraded`, async () => {
    const old = bookwhenEvent("x", "s1", "Old", "20261201");
    const future = bookwhenEvent("x", "s2", "Future", "20270301");
    site.feeds.events.set("brighton-movingstillness", [old, future]);
    await site.events("brighton", "LHR");
    await site.finishWork();
    const before = await site.shown("brighton");
    const tables = async () => {
      const rows = await site.query<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type = 'table'",
      );
      return rows
        .map(({ name }) => name)
        .filter((name) => !/^(meta|test_|sqlite_|_cf)/.test(name));
    };
    const events = await site.query<Record<string, string | number>>(
      "SELECT feed, uid, ics, changed_at, state FROM events",
    );
    const { now } = site;

    for (const name of await tables()) await site.query(`DROP TABLE ${name}`);
    for (const sql of upgrades.slice(0, from)) await site.query(sql);
    await site.query(
      `INSERT INTO feeds (name, checked_at, created_at)
        VALUES ('brighton-movingstillness', ${now}, ${now})`,
    );
    for (const e of events) {
      await site.query(
        `INSERT INTO events (feed, uid, ics, changed_at, state, last_start)
          VALUES ('${e.feed}', '${e.uid}', '${e.ics}', ${e.changed_at},
            '${e.state}', 32503680000000)`,
      );
    }
    await site.query(
      `INSERT INTO outbox (id, at, feed, uid, change)
        VALUES ('waiting', '2026-12-16T12:00:00Z', 'x', 'x', 'added')`,
    );
    await site.query(
      `UPDATE meta SET value = '${from}' WHERE key = 'upgrades'`,
    );
    await (await site.store()).forgetVersion();
    await site.restart();
    assert.deepEqual(await site.shown("brighton"), before);
    // Changes that were waiting for the history still get there.
    assert.ok((await site.history()).some(({ id }) => id === "waiting"));
    await site.advance(MINUTE);
    const { feeds } = await site.events("brighton", "LHR");
    assert.equal(feeds[0].checked, new Date(site.now).toISOString());
  });
}

/** Acts as if new code was deployed. Returns how many rows that wrote. */
async function redeploy(): Promise<number> {
  await (await site.store()).forgetVersion();
  await site.restart();
  return (await site.store()).rowsWritten();
}

/** Returns how many rows it wrote, including any work left until later. */
async function countRows(task: () => Promise<unknown>): Promise<number> {
  await site.finishWork();
  const before = await (await site.store()).rowsWritten();
  await task();
  if (await (await site.store()).hasAlarm()) await site.finishWork();
  return (await (await site.store()).rowsWritten()) - before;
}

/** Fails if it's far below the limit too, so that the limit stays useful. */
function checkRows(name: string, rows: number, limit: number): void {
  if (process.env.SHOW_ROWS) console.error(`${name}: ${rows}`);
  assert.ok(rows <= limit && rows >= limit / 3, `${name} wrote ${rows} rows`);
}

/** About as much as the real feeds have, at the end of 2026. */
async function fillSite(): Promise<void> {
  const past = (id: string, count: number) =>
    Array.from({ length: count }, (_, i) =>
      bookwhenEvent("x", id + i, `Class ${i}`, `2026${pad(1 + (i % 9))}15`),
    );
  site.feeds.events.set("bristol-manual", many(250));
  site.feeds.events.set("london-manual", many(130));
  site.feeds.events.set("ricknodine", past("r", 500));
  site.feeds.events.set("mariechabert", past("m", 200));
  site.feeds.events.set("uk-manual", many(20));
  await refreshAll(site);
  await site.finishWork();
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Everything that visitors can get, and the events behind it. */
async function results() {
  return {
    events: await site.query("SELECT * FROM events ORDER BY feed, uid"),
    outputs: await site.query(
      "SELECT * FROM outputs ORDER BY region, feed, format, state, chunk",
    ),
  };
}

// Cloudflare allows 100,000 rows to be written a day, shared by everything in
// the account. If we exceed it, the live site can't show any events until
// midnight UTC. The spec has a table of these figures. To see them, set
// SHOW_ROWS=1.

test("deployments write few rows", async () => {
  await fillSite();
  const before = await results();
  assert.equal(before.events.length, 1100);
  // Changing a secret counts as a deployment too.
  checkRows("Same results", await redeploy(), 9);
  assert.deepEqual(await results(), before);

  await makeOutdated();
  checkRows("Changing every event", await redeploy(), 1250);
  assert.deepEqual(await results(), before);

  // Nothing's left to do, so starting again is free.
  await site.restart();
  assert.ok((await (await site.store()).rowsWritten()) < 5);
});

test("refreshing and editing feeds writes few rows", async () => {
  await fillSite();
  const visit = await countRows(async () => {
    await site.advance(MINUTE);
    await site.events("bristol", "LHR");
  });
  checkRows("Refreshing one feed", visit, 1);
  const london = await countRows(async () => {
    await site.advance(MINUTE);
    await site.events("london", "LHR");
  });
  checkRows("Visiting London", london, 7);

  const events = site.feeds.events.get("bristol-manual")!;
  events[0].lines[events[0].lines.length - 1] = "SUMMARY:New name";
  const edit = await countRows(async () => {
    await site.advance(MINUTE);
    const shown = await site.shown("bristol", "LHR");
    assert.ok(shown.some((title) => title.endsWith("New name")));
  });
  checkRows("Editing an event", edit, 25);
});

test("adding events writes few rows", async () => {
  const COUNT = 600;
  site.feeds.events.set("bristol-manual", many(COUNT));
  const load = await countRows(() => site.events("bristol", "LHR"));
  checkRows("First load, for each event", load / COUNT, 5);

  const send = (path: string, body: unknown) =>
    site.fetch(path, {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
      body: JSON.stringify(body),
    });
  const events = Array.from({ length: COUNT }, (_, i) => ({
    feed: "ricknodine",
    uid: `bwnp-x-ev-s${i}-20240601190000`,
    ics: `BEGIN:VEVENT\r\nUID:bwnp-x-ev-s${i}-20240601190000\r\nDTSTART:20240601T180000Z\r\nSUMMARY:Past ${i}\r\nEND:VEVENT\r\n`,
  }));
  const imported = await countRows(async () => {
    for (let i = 0; i < COUNT; i += 10) {
      await send("/admin/import", events.slice(i, i + 10));
    }
  });
  checkRows("Import, for each event", imported / COUNT, 5);

  const history = await site.history("bristol-manual");
  assert.equal(history.length, COUNT);
  await site.reset();
  const restored = await countRows(async () => {
    for (const batch of batchHistory(history)) {
      await send("/admin/restore", batch);
    }
  });
  checkRows("Restore, for each event", restored / COUNT, 5);
});

/** As if the old code had called everything "Old". */
async function makeOutdated(): Promise<void> {
  await site.query(
    `UPDATE events SET json = replace(json, '"title":"', '"title":"Old '),
      subscription_ics = replace(subscription_ics, 'SUMMARY:', 'SUMMARY:Old ')`,
  );
  await site.query(
    `UPDATE outputs SET hash = 'old', body = iif(format = 'json',
      replace(body, '"title":"', '"title":"Old '),
      replace(body, 'SUMMARY:', 'SUMMARY:Old '))`,
  );
}

/** Restarts with new code, but doesn't do any work yet. */
async function startNewVersion(): Promise<void> {
  await (await site.store()).forgetVersion();
  await (await site.store()).restart().catch(() => {});
}

/** Checks that nobody sees some of a feed's old results with some new ones. */
async function checkComplete(): Promise<void> {
  const { feeds } = await site.events("bristol");
  const events = feeds[0].events!;
  const old = events.filter(({ title }) => title.startsWith("Old "));
  assert.equal(events.length, 95);
  assert.ok(old.length === 0 || old.length === 95, `${old.length} old`);
  const text = await (await site.subscribe("bristol=all")).text();
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  assert.equal(count(/SUMMARY:/g), 95);
  assert.ok([0, 95].includes(count(/SUMMARY:Old /g)));
}

/** Two feeds, one of which checkComplete looks at. */
async function fillTwoFeeds() {
  site.feeds.events.set("bristol-manual", many(95));
  site.feeds.events.set("ricknodine", many(15, "London"));
  await refreshAll(site);
  await site.finishWork();
  return results();
}

const isFinished = async () => {
  const [row] = await site.query<{ finished: number }>(
    `SELECT value ->> '$.finished' AND value ->> '$.version' <> 'old'
      AS finished FROM meta WHERE key = 'progress'`,
  );
  return !!row?.finished;
};

test("being stopped once while processing everything is fine", async () => {
  const before = await fillTwoFeeds();
  // Early, partway through the events, and partway through the outputs.
  for (const steps of [1, 6, 16]) {
    await makeOutdated();
    await site.stopAfter(steps);
    await startNewVersion();
    await (await site.store()).runAlarm().catch(() => {});
    assert.equal(await isFinished(), false);
    await checkComplete();
    await site.stopAfter(0);
    await site.finishWork();
    assert.deepEqual(await results(), before, `stopped after ${steps}`);
  }
});

test("processing everything finishes even if it's always stopped", async () => {
  const before = await fillTwoFeeds();
  await makeOutdated();
  await startNewVersion();
  await site.stopAfter(1);
  let stops = 0;
  for (; !(await isFinished()); stops++) {
    assert.ok(stops < 50, "It isn't making progress");
    await (await site.store()).runAlarm().catch(() => {});
    await checkComplete();
  }
  assert.ok(stops > 5, `${stops} stops`);
  await site.finishWork();
  assert.deepEqual(await results(), before);
});

test("a new version starts again if the last one didn't finish", async () => {
  const before = await fillTwoFeeds();
  await startNewVersion();
  await site.stopAfter(1);
  for (let i = 0; i < 6; i++) {
    await (await site.store()).runAlarm().catch(() => {});
  }
  assert.equal(await isFinished(), false);
  // The new version gives different results for the events that were done too.
  await makeOutdated();
  await startNewVersion();
  await checkComplete();
  await site.stopAfter(0);
  await site.finishWork();
  assert.deepEqual(await results(), before);
});

test("feeds can change while everything is processed again", async () => {
  await fillTwoFeeds();
  const rename = (title: string) => {
    const events = many(95);
    for (const e of events.slice(0, 50)) e.lines[2] = `SUMMARY:${title}`;
    site.feeds.events.set("bristol-manual", events);
  };
  const countTitled = async (title: string) =>
    (await site.shown("bristol")).filter((event) => event.endsWith(title))
      .length;

  // At the same time.
  await makeOutdated();
  await startNewVersion();
  await (await site.store()).set("step delay", 20);
  rename("Edited");
  await site.advance(MINUTE);
  const work = (await site.store()).runAlarm();
  await site.events("bristol", "LHR");
  await work;
  await (await site.store()).set("step delay", 0);
  await checkComplete();
  assert.equal(await countTitled("Edited"), 50);

  // After being stopped partway.
  await makeOutdated();
  await startNewVersion();
  await site.stopAfter(3);
  for (let i = 0; i < 2; i++) {
    await (await site.store()).runAlarm().catch(() => {});
  }
  rename("Again");
  await site.advance(MINUTE);
  await site.events("bristol", "LHR").catch(() => {});
  await checkComplete();
  await site.stopAfter(0);
  // Only some of the feed's changes were saved, so it needs another refresh.
  await (await site.store()).runAlarm();
  await checkComplete();
  await site.advance(15 * MINUTE);
  await site.events("bristol", "LHR");
  await checkComplete();
  assert.equal(await countTitled("Again"), 50);
  assert.equal(await countTitled("Edited"), 0);
  const [{ old }] = await site.query<{ old: number }>(
    `SELECT count(*) AS old FROM events
      WHERE json LIKE '%"title":"Old %' OR subscription_ics LIKE '%:Old %'`,
  );
  assert.equal(old, 0);
});

test("a deployment while changes are half saved finishes them", async () => {
  site.feeds.events.set("bristol-manual", many(50));
  await site.events("bristol", "LHR");
  const shown = await site.shown("bristol");
  site.feeds.events.set("bristol-manual", many(95, "Other"));
  await site.stopAfter(1);
  await site.advance(15 * MINUTE);
  await site.events("bristol", "LHR").catch(() => {});
  await site.stopAfter(0);
  await loseNewText();
  await (await site.store()).forgetVersion();
  await (await site.store()).restart().catch(() => {});
  for (let i = 0; i < 5; i++) await (await site.store()).runAlarm();
  assert.deepEqual(await site.shown("bristol"), shown);
  await site.advance(15 * MINUTE);
  assert.equal((await site.shown("bristol", "MAN")).length, 95);
});

/** As if the feed was too large to keep while saving it. */
async function loseNewText(): Promise<void> {
  const [{ kept }] = await site.query<{ kept: number }>(
    "SELECT count(*) AS kept FROM feeds WHERE new_text IS NOT NULL",
  );
  assert.equal(kept, 1);
  await site.query("UPDATE feeds SET new_text = NULL, new_text_at = NULL");
}

/** Refreshes Bristol, but stops after saving 10 changes. */
async function stopPartway(): Promise<void> {
  await site.stopAfter(1);
  await site.events("bristol", "LHR").catch(() => {});
  await site.stopAfter(0);
}

const historyOf = async () =>
  (await site.history("bristol-manual"))
    .map(({ change, uid }) => `${change} ${uid}`)
    .sort();

test("the alarm finishes a large change without another fetch", async () => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  site.feeds.events.set("bristol-manual", many(55));
  await site.advance(MINUTE);
  const fetchedAt = new Date(site.now).toISOString();
  await stopPartway();
  assert.deepEqual(await site.shown("bristol"), ["2026-12-18T19:00:00 Jam"]);
  const requests = site.feeds.requests.length;
  assert.equal(await (await site.store()).hasAlarm(), true);

  // It's still as if everything happened when it was fetched.
  await site.advance(MINUTE);
  await site.finishWork();
  assert.equal(site.feeds.requests.length, requests);
  const { feeds } = await site.events("bristol");
  assert.equal(feeds[0].events!.length, 55);
  assert.equal(feeds[0].checked, fetchedAt);
  const history = await site.history("bristol-manual");
  assert.equal(history.length, 1 + 55 + 1);
  assert.ok(history.slice(1).every(({ at }) => at === fetchedAt));
  const [{ saving, new_text }] = await site.query<Record<string, unknown>>(
    "SELECT saving, new_text FROM feeds WHERE name = 'bristol-manual'",
  );
  assert.deepEqual([saving, new_text], [0, null]);
});

test("a large change finishes even if it's always stopped", async () => {
  site.feeds.events.set("bristol-manual", many(75));
  await site.stopAfter(1);
  await site.events("bristol", "LHR").catch(() => {});
  for (let i = 0; i < 20; i++) {
    await (await site.store()).runAlarm().catch(() => {});
  }
  assert.equal(site.feeds.requests.length, 1);
  assert.equal((await site.shown("bristol")).length, 75);
  await site.stopAfter(0);
  await site.finishWork();
  assert.equal((await historyOf()).length, 75);
});

test("a newer copy replaces one that's half saved", async () => {
  site.feeds.events.set("bristol-manual", many(50));
  await stopPartway();
  const older = site.feeds.text("bristol-manual");
  const olderAt = site.now;
  // Only some of these were saved, and others are only in the newer copy.
  const newer = [...many(50).slice(5, 40), ...many(5, "Newer")];
  site.feeds.events.set("bristol-manual", newer);
  await site.advance(15 * MINUTE);
  await stopPartway();
  // The older copy arriving late doesn't matter.
  await (
    await site.store()
  ).save("bristol-manual", new Response(older).body! as never, "LHR", olderAt);
  await site.finishWork();
  const { feeds } = await site.events("bristol");
  assert.equal(feeds[0].events!.length, 40);
  assert.equal(feeds[0].checked, new Date(site.now).toISOString());
  const history = await historyOf();
  assert.equal(new Set(history).size, history.length);
  // Some that were saved from the older copy have to be removed again.
  const removed = history.filter((row) => row.startsWith("removed")).length;
  assert.ok(removed > 0);
  assert.equal(history.length, 40 + removed * 2);
});

/** Makes saving an event fail, as a bug might. */
const breakSaving = () =>
  site.query(`CREATE TRIGGER broken BEFORE INSERT ON events
    WHEN NEW.uid = 'bad@google.com'
    BEGIN SELECT RAISE(ABORT, 'Broken by test'); END`);
const bad = event("bad@google.com", "Bad", "20270101", "20270102");

test("failing to save doesn't stop a location from trying again", async () => {
  site.feeds.events.set("bristol-manual", [jam, bad]);
  await breakSaving();
  await site.events("bristol", "LHR");
  await site.query("DROP TRIGGER broken");
  assert.equal((await site.shown("bristol", "LHR")).length, 2);
  assert.equal(site.feeds.requests.length, 2);
});

for (const [size, events] of [
  ["small", [jam, bad]],
  ["large", [...many(30), bad]],
] as const) {
  test(`a ${size} change that never saves doesn't cause endless fetches`, async () => {
    site.feeds.events.set("bristol-manual", [...events]);
    await breakSaving();
    const visit = async (times: number) => {
      const before = site.feeds.requests.length;
      for (let i = 0; i < times; i++) {
        await site.events("bristol", ["LHR", "MAN", "CDG"][i % 3]);
        await (await site.store()).runAlarm();
        // Not even if it restarts, which loses what's in memory.
        await (await site.store()).restart().catch(() => {});
        await site.advance(11_000);
      }
      return site.feeds.requests.length - before;
    };
    const first = await visit(20);
    assert.ok(first >= 1 && first <= 3, `${first} fetches`);
    await site.advance(15 * MINUTE);
    assert.equal(await visit(20), 1);

    await site.query("DROP TRIGGER broken");
    await site.advance(15 * MINUTE);
    await site.events("bristol", "LHR");
    await site.finishWork();
    assert.equal((await site.shown("bristol")).length, events.length);
    const history = await historyOf();
    assert.equal(history.length, events.length);
  });
}

test("a change that never saves doesn't keep an alarm running", async () => {
  site.feeds.events.set("bristol-manual", [...many(30), bad]);
  await breakSaving();
  await site.events("bristol", "LHR");
  for (let i = 0; i < 3; i++) await (await site.store()).runAlarm();
  assert.equal(await (await site.store()).hasAlarm(), false);
});

test("half-saved changes appear even if nothing else changes", async () => {
  const before = many(50);
  site.feeds.events.set("bristol-manual", before);
  await site.events("bristol", "LHR");
  const other = many(95, "Other");
  site.feeds.events.set("bristol-manual", [...before, ...other]);
  await site.stopAfter(1);
  await site.advance(15 * MINUTE);
  await site.events("bristol", "LHR").catch(() => {});
  await site.stopAfter(0);
  await loseNewText();
  // The organiser deletes exactly those that weren't saved.
  site.feeds.events.set("bristol-manual", [...before, ...other.slice(0, 10)]);
  await site.advance(15 * MINUTE);
  assert.equal((await site.shown("bristol", "LHR")).length, 60);
});

test("events that repeat for ever gain another day each day", async () => {
  site.feeds.events.set("bristol-manual", [
    event(
      "forever@google.com",
      "Forever",
      "20261201",
      "20261202",
      "RRULE:FREQ=DAILY",
    ),
  ]);
  const before = await site.shown("bristol", "LHR");
  site.feeds.fault = "error";
  await site.advance(DAY);
  await site.tick();
  assert.equal((await site.shown("bristol")).length, before.length + 1);
});
