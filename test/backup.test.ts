import assert from "node:assert/strict";
import {
  appendFile,
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { backUp } from "../scripts/back-up.ts";
import { batchHistory } from "../scripts/batch-history.ts";
import { readBackup } from "../scripts/history-source.ts";
import { event } from "./fake-feeds.ts";
import { intensive, jam, many, useSite } from "./helpers.ts";
import { DAY } from "./site.ts";

const site = useSite();
let root: string;
let folder: string;
let uuid = "database-1";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "backup-"));
  folder = path.join(root, "staging");
  uuid = "database-1";
  process.env.CLOUDFLARE_ACCOUNT_ID = "account";
  process.env.CLOUDFLARE_API_TOKEN = "token";
});
afterEach(() => rm(root, { recursive: true }));

/** Pretends to be Cloudflare's API, using the test site's database. */
function useApi(
  change: (rows: Record<string, unknown>[]) => unknown[] = (rows) => rows,
): void {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.host, "api.cloudflare.com");
    assert.match(url.pathname, /\/accounts\/account\/d1\/database/);
    const reply = (result: unknown) => Response.json({ success: true, result });
    if (!init?.method) {
      const name = url.searchParams.get("name")!;
      return reply([
        { uuid: "other", name: `${name}-old` },
        { uuid, name },
      ]);
    }
    assert.ok(url.pathname.endsWith(`/${uuid}/query`));
    const { sql, params } = JSON.parse(String(init.body));
    assert.match(sql, /^SELECT/);
    const { results } = await (
      await site.database()
    )
      .prepare(sql)
      .bind(...params)
      .all();
    return reply([{ results: change(results) }]);
  };
}

async function addEvents(...events: ReturnType<typeof many>): Promise<void> {
  site.feeds.install();
  site.feeds.events.set("bristol-manual", events);
  await site.events("bristol", "LHR");
  await site.finishWork();
  useApi();
}

async function contents(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of await readdir(folder)) {
    files[name] = await readFile(path.join(folder, name), "utf8");
  }
  return files;
}

test("backups add new rows, and can restore a wiped site", async () => {
  await addEvents(...many(600), jam);
  assert.deepEqual(await backUp(folder), { added: 601, total: 601 });
  const first = await contents();
  assert.deepEqual(Object.keys(first), ["2026-12.jsonl", "database.json"]);
  assert.deepEqual(await backUp(folder), { added: 0, total: 601 });
  assert.deepEqual(await contents(), first);

  await site.advance(20 * DAY);
  await addEvents(...many(600), intensive);
  assert.deepEqual(await backUp(folder), { added: 2, total: 603 });
  const second = await contents();
  assert.equal(second["2026-12.jsonl"], first["2026-12.jsonl"]);
  assert.equal(second["2027-01.jsonl"].split("\n").length, 3);

  const shown = await site.shown("bristol");
  const file = await (await site.subscribe("bristol=all")).text();
  const { now } = site;
  await site.reset();
  await site.setClock(now);
  for (const batch of batchHistory(await readBackup(folder))) {
    const response = await site.fetch("/admin/restore", {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
      body: JSON.stringify(batch),
    });
    assert.equal(response.status, 200);
  }
  await addEvents(...many(600), intensive);
  assert.deepEqual(await site.shown("bristol"), shown);
  assert.equal(await (await site.subscribe("bristol=all")).text(), file);
});

test("every column of the history survives a backup and restore", async () => {
  await addEvents(jam, intensive);
  await site.advance(DAY);
  await addEvents(intensive);
  const readAll = async () =>
    (
      await (
        await site.database()
      )
        .prepare("SELECT * FROM history ORDER BY id")
        .all<Record<string, unknown>>()
    ).results;

  // Ask the database, so that there's no list here to forget to update.
  const columns = (
    await (
      await site.database()
    )
      .prepare("PRAGMA table_info(history)")
      .all<{ name: string }>()
  ).results.map(({ name }) => name);
  assert.ok(columns.includes("ics"));

  // Losing a column is only noticeable if it has a value, so add a row where
  // they all do.
  const [example] = (await readAll()).filter(({ ics }) => ics);
  const full = columns.map((name) =>
    name === "id" ? "full" : (example[name] ?? "1"),
  );
  await (
    await site.database()
  )
    .prepare(
      `INSERT INTO history (${columns.join()}) VALUES (${columns.map(() => "?").join()})`,
    )
    .bind(...full)
    .run();
  const original = await readAll();

  const explain = (missing: string[], where: string) =>
    `The history's ${missing.join(" and ")} column is missing from ${where}. Add it to format() in scripts/back-up.ts, readDatabase() in scripts/history-source.ts, appendHistory() in src/worker/history.ts, and the outbox in src/worker/store.ts and upgrades.ts.`;
  await backUp(folder);
  const lines = await readBackup(folder);
  assert.equal(lines.length, original.length);
  const notSaved = columns.filter((name) =>
    lines.some((line) => !Object.hasOwn(line, name)),
  );
  assert.deepEqual(notSaved, [], explain(notSaved, "the backup"));

  await site.reset();
  for (const batch of batchHistory(lines)) {
    await site.fetch("/admin/restore", {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
      body: JSON.stringify(batch),
    });
  }
  await site.finishWork();
  const restored = await readAll();
  assert.equal(restored.length, original.length);
  const notRestored = columns.filter((name) =>
    restored.some((row, i) => row[name] !== original[i][name]),
  );
  assert.deepEqual(notRestored, [], explain(notRestored, "restored rows"));
  assert.deepEqual(restored, original);
});

test("a history that lost or changed rows doesn't affect the backup", async () => {
  await addEvents(jam, intensive);
  await backUp(folder);
  const before = await contents();
  const isRow = (row: Record<string, unknown>) => "ics" in row;

  useApi((rows) => rows.filter((row) => !isRow(row) || row.n !== 1));
  await assert.rejects(backUp(folder), /Only got 1 of the history's 2 rows/);

  const loseOne = (rows: Record<string, unknown>[]) =>
    rows
      .filter((row) => !isRow(row) || row.n !== 1)
      .map((row) => ("total" in row ? { total: 1 } : row));
  useApi(loseOne);
  await assert.rejects(backUp(folder), /lost 1 rows and changed 0/);

  useApi((rows) =>
    rows.map((row) => (row.n === 1 ? { ...row, ics: "" } : row)),
  );
  await assert.rejects(backUp(folder), /lost 0 rows and changed 1/);

  useApi((rows) => rows.flatMap((row) => (isRow(row) ? [] : { total: 0 })));
  await assert.rejects(backUp(folder), /empty/);

  globalThis.fetch = async () =>
    Response.json({ success: false }, { status: 500 });
  await assert.rejects(backUp(folder), /status 500/);
  assert.deepEqual(await contents(), before);
});

test("an empty history isn't backed up", async () => {
  await addEvents();
  await assert.rejects(backUp(folder), /empty|no such table/i);
  assert.deepEqual(await contents(), {});
});

test("backups of different sites can't be mixed", async () => {
  await addEvents(jam);
  await backUp(folder);
  const before = await contents();
  // Such as if the site's database is replaced.
  uuid = "database-2";
  await assert.rejects(backUp(folder), /different database/);
  assert.deepEqual(await contents(), before);

  await assert.rejects(backUp(path.join(root, "other")), /must be called/);
  await cp(folder, path.join(root, "production"), { recursive: true });
  await assert.rejects(backUp(path.join(root, "production")), /different/);
  await rm(path.join(folder, "database.json"));
  uuid = "database-1";
  await assert.rejects(backUp(folder), /different database/);
});

test("a damaged backup isn't used", async () => {
  await addEvents(jam, event("a", "Another", "20270101", "20270102"));
  await backUp(folder);
  const file = path.join(folder, "2026-12.jsonl");
  const text = await readFile(file, "utf8");
  await writeFile(file, text.slice(0, -10));
  await assert.rejects(backUp(folder), /cut off/);
  await writeFile(file, text);
  await appendFile(file, '{"id":"1","change":"other"}\n');
  await assert.rejects(backUp(folder), /line 3 isn't a history row/);
});
