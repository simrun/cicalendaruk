// Restores a site's events from a history database, which can belong to another
// site. It only says what it would do, unless you add --restore.
//
//   node scripts/restore-history.ts https://site.example <database ID> [--restore]
//
// Needs CLOUDFLARE_ACCOUNT_ID, and a CLOUDFLARE_API_TOKEN that can read D1. To
// restore, it also needs IMPORT_TOKEN, with the same value as the Worker's
// IMPORT_TOKEN secret. Delete that afterwards.
//
// It's safe to run again. Events that the site already has don't change, except
// for the time that calendar apps are told they last changed.
import { batchHistory, summarise } from "./batch-history.ts";
import type { HistoryRow } from "../src/worker/history.ts";

const [site, database, option] = process.argv.slice(2);
if (!site || !database || (option && option !== "--restore")) {
  console.error(
    "Usage: restore-history.ts <site address> <database ID> [--restore]",
  );
  process.exit(1);
}

const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, IMPORT_TOKEN } =
  process.env;

async function readRows(
  after: number,
): Promise<(HistoryRow & { n: number })[]> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/d1/database/${database}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql: "SELECT rowid AS n, * FROM history WHERE rowid > ? ORDER BY rowid LIMIT 500",
        params: [after],
      }),
    },
  );
  if (!response.ok) {
    throw new Error(`Couldn't read the history: status ${response.status}`);
  }
  const { result } = (await response.json()) as {
    result: { results: (HistoryRow & { n: number })[] }[];
  };
  return result[0].results;
}

const rows: HistoryRow[] = [];
for (let after = 0; ;) {
  const page = await readRows(after);
  if (!page.length) break;
  after = page.at(-1)!.n;
  for (const { n, ...row } of page) rows.push(row);
}

console.log(`Read ${rows.length} changes. Events to restore:`);
for (const [feed, { current, past }] of summarise(rows)) {
  console.log(`  ${feed}: ${current} current, ${past} past`);
}

if (option === "--restore") {
  let restored = 0;
  for (const batch of batchHistory(rows)) {
    const response = await fetch(new URL("/restore", site), {
      method: "POST",
      headers: { Authorization: `Bearer ${IMPORT_TOKEN}` },
      body: JSON.stringify(batch),
    });
    if (!response.ok) {
      throw new Error(`Restoring failed with status ${response.status}`);
    }
    restored += ((await response.json()) as { restored: number }).restored;
  }
  console.log(`Restored ${restored}. The rest were already there.`);
}
