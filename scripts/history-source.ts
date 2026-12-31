import type { HistoryRow } from "../src/worker/history.ts";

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
