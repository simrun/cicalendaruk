// Reads a history from its D1 database, or from a backup of one.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { changes, type HistoryRow } from "../src/worker/history.ts";

export interface Database {
  uuid: string;
  name: string;
}

/** Needs a token that can read D1. */
async function callCloudflare<T>(
  address: string,
  init?: RequestInit,
): Promise<T> {
  const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } = process.env;
  if (!CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) {
    throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN");
  }
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/d1/database${address}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
        "Content-Type": "application/json",
      },
    },
  );
  const body = (await response.json()) as { success: boolean; result: T };
  if (!response.ok || !body.success) {
    throw new Error(`Cloudflare returned an error: status ${response.status}`);
  }
  return body.result;
}

export async function findDatabase(name: string): Promise<Database> {
  const found = await callCloudflare<Database[]>(
    `?name=${encodeURIComponent(name)}`,
  );
  // Cloudflare also returns similar names.
  const database = found.find((candidate) => candidate.name === name);
  if (!database) throw new Error(`There's no database called ${name}`);
  return database;
}

async function query<T>(
  database: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  // SELECT works with a read-only token. Cloudflare's export API doesn't, and
  // blocks the database while it runs.
  const [{ results }] = await callCloudflare<{ results: T[] }[]>(
    `/${database}/query`,
    { method: "POST", body: JSON.stringify({ sql, params }) },
  );
  return results;
}

/** Returns every row, in the order they were written. */
export async function readDatabase(database: string): Promise<HistoryRow[]> {
  const [{ total }] = await query<{ total: number }>(
    database,
    "SELECT count(*) AS total FROM history",
  );
  const rows: HistoryRow[] = [];
  for (let after = 0; ;) {
    const page = await query<HistoryRow & { n: number }>(
      database,
      `SELECT rowid AS n, id, at, feed, uid, change, ics FROM history
        WHERE rowid > ? ORDER BY rowid LIMIT 500`,
      [after],
    );
    if (!page.length) break;
    after = page.at(-1)!.n;
    for (const { n, ...row } of page) rows.push(row);
  }
  if (rows.length < total) {
    throw new Error(`Only got ${rows.length} of the history's ${total} rows`);
  }
  return rows;
}

/** Each site's backup has one file per month, with one row per line. */
export const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;

export async function readBackup(folder: string): Promise<HistoryRow[]> {
  const files = (await readdir(folder)).filter((name) => MONTH_FILE.test(name));
  const rows: HistoryRow[] = [];
  for (const file of files.sort()) {
    const lines = (await readFile(path.join(folder, file), "utf8")).split("\n");
    if (lines.pop() !== "") throw new Error(`${file} is cut off`);
    lines.forEach((line, i) => {
      const row = JSON.parse(line) as HistoryRow;
      if (!row.id || !changes.includes(row.change)) {
        throw new Error(`${file} line ${i + 1} isn't a history row`);
      }
      rows.push(row);
    });
  }
  return rows;
}
