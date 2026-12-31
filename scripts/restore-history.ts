// Restores a site's events from a history database, which can belong to
// another site. This only says what it would do, unless you add --restore.
//
//   node scripts/restore-history.ts https://site.example <database ID> [--restore]
//
// Needs CLOUDFLARE_ACCOUNT_ID, and a CLOUDFLARE_API_TOKEN that can read D1. To
// restore, it also needs ADMIN_TOKEN, with the same value as the Worker's
// ADMIN_TOKEN secret. Delete that afterwards.
//
// It's safe to run again. Events that the site already has don't change, except
// for the time that calendar apps are told they last changed.
import { batchHistory, summarise } from "./batch-history.ts";
import { readDatabase } from "./history-source.ts";
import { postToAdmin } from "./post-to-admin.ts";

const [site, database, option] = process.argv.slice(2);
if (!site || !database || (option && option !== "--restore")) {
  console.error(
    "Usage: restore-history.ts <site address> <database ID> [--restore]",
  );
  process.exit(1);
}

const rows = await readDatabase(database);
if (!rows.length) throw new Error("There's no history there");

console.log(`Read ${rows.length} changes. Events to restore:`);
for (const [feed, { current, past }] of summarise(rows)) {
  console.log(`  ${feed}: ${current} current, ${past} past`);
}

if (option === "--restore") {
  let restored = 0;
  for (const batch of batchHistory(rows)) {
    restored += (
      await postToAdmin<{ restored: number }>(site, "/admin/restore", batch)
    ).restored;
  }
  console.log(`Restored ${restored}. The rest were already there.`);
}
