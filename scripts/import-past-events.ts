// Imports past events that only the merged London calendar still has. It only
// says what it would do, unless you add --import.
//
//   node scripts/import-past-events.ts https://site.example [--import]
//
// Needs the ICS_URL_* variables. To import, it also needs ADMIN_TOKEN, with
// the same value as the Worker's ADMIN_TOKEN secret. Delete that afterwards.
// It's safe to run again, since the site skips events it already has.
import { feedNames, feeds, type FeedName } from "../src/config.ts";
import { isCompleteCalendar } from "../src/worker/ics.ts";
import { planImport } from "./plan-import.ts";

const [site, option] = process.argv.slice(2);
if (!site || (option && option !== "--import")) {
  console.error("Usage: import-past-events.ts <site address> [--import]");
  process.exit(1);
}

async function download(variable: string): Promise<string> {
  const url = process.env[variable];
  if (!url) throw new Error(`${variable} isn't set`);
  // Don't show the original error, as it could include the secret address.
  const response = await fetch(url).catch(() => undefined);
  const text = await response?.text();
  if (!response?.ok || !text || !isCompleteCalendar(text)) {
    throw new Error(`Couldn't download ${variable}`);
  }
  return text;
}

const current: Partial<Record<FeedName, string>> = {};
for (const feed of feedNames)
  current[feed] = await download(feeds[feed].secret);
const merged = await download("ICS_URL_LONDON");

const { events, unmatched } = planImport(merged, current, Date.now());
console.log(`Found ${events.length} past events to import:`);
for (const [feed, group] of Map.groupBy(events, (event) => event.feed)) {
  console.log(`  ${feed}: ${group.length}`);
}
if (unmatched.length) {
  console.log(`Couldn't tell which feed these ${unmatched.length} came from:`);
  for (const event of unmatched) console.log(`  ${event}`);
}

if (option === "--import") {
  let added = 0;
  for (let i = 0; i < events.length; i += 10) {
    const response = await fetch(new URL("/admin/import", site), {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` },
      body: JSON.stringify(events.slice(i, i + 10)),
    });
    if (!response.ok) {
      throw new Error(`Import failed with status ${response.status}`);
    }
    added += ((await response.json()) as { added: number }).added;
  }
  console.log(`Added ${added}. The rest were already there.`);
}
