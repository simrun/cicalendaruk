// Restores a site's events from a history database, or from a backup of one. It
// can belong to another site. This only says what it would do, unless you add
// --restore.
//
//   node scripts/restore-history.ts https://site.example <database ID> [--restore]
//   node scripts/restore-history.ts https://site.example <backup>/staging [--restore]
//
// To read a database, it needs CLOUDFLARE_ACCOUNT_ID, and a CLOUDFLARE_API_TOKEN
// that can read D1. To restore, it needs ADMIN_TOKEN, with the same value as the Worker's
// ADMIN_TOKEN secret. Delete that afterwards.
//
// It's safe to run again. Events that the site already has don't change, except
// for the time that calendar apps are told they last changed.
import { stat } from "node:fs/promises";

import { batchHistory, summarise } from "./batch-history.ts";
import { readBackup, readDatabase } from "./history-source.ts";

const [site, source, option] = process.argv.slice(2);
if (!site || !source || (option && option !== "--restore")) {
  console.error(
    "Usage: restore-history.ts <site address> <database ID or backup folder> [--restore]",
  );
  process.exit(1);
}

const { ADMIN_TOKEN } = process.env;

const isBackup = await stat(source).then(
  (stats) => stats.isDirectory(),
  () => false,
);
const rows = isBackup ? await readBackup(source) : await readDatabase(source);
if (!rows.length) throw new Error("There's no history there");

console.log(`Read ${rows.length} changes. Events to restore:`);
for (const [feed, { current, past }] of summarise(rows)) {
  console.log(`  ${feed}: ${current} current, ${past} past`);
}

if (option === "--restore") {
  let restored = 0;
  for (const batch of batchHistory(rows)) {
    const response = await fetch(new URL("/admin/restore", site), {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify(batch),
    });
    if (!response.ok) {
      throw new Error(`Restoring failed with status ${response.status}`);
    }
    restored += ((await response.json()) as { restored: number }).restored;
  }
  console.log(`Restored ${restored}. The rest were already there.`);
}
