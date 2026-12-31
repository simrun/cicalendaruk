// Imports past events that only the merged London calendar still has. It also
// removes any leftover copies that it imported before it knew how to recognise
// them. It only says what it would do, unless you add --import.
//
//   node scripts/import-past-events.ts https://site.example [--import]
//
// Needs the ICS_URL_* variables. ICS_URL_LONDON must be the London-only calendar,
// since the one that includes the rest of the UK starts 2 weeks later. To import, it also needs ADMIN_TOKEN, with
// the same value as the Worker's ADMIN_TOKEN secret. Delete that afterwards.
// It's safe to run again, since the site skips events it already has.
import { feedNames, feeds, type FeedName } from "../src/config.ts";
import { isCompleteCalendar } from "../src/worker/ics.ts";
import { planImport } from "./plan-import.ts";
import { postToAdmin } from "./post-to-admin.ts";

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

const { events, leftovers, unmatched } = planImport(
  merged,
  current,
  Date.now(),
);
console.log(`Found ${events.length} past events to import:`);
for (const [feed, group] of Map.groupBy(events, (event) => event.feed)) {
  console.log(`  ${feed}: ${group.length}`);
}
console.log(
  `Leaving out ${leftovers.length} leftover copies, and removing any that were imported before:`,
);
for (const { feed, ics } of leftovers) {
  const [start, title] = [/^DTSTART.*:(.*)$/m, /^SUMMARY.*?:(.*)$/m].map(
    (pattern) => pattern.exec(ics)?.[1].trim(),
  );
  console.log(`  ${feed}: ${start} ${title}`);
}
if (unmatched.length) {
  console.log(`Couldn't tell which feed these ${unmatched.length} came from:`);
  for (const event of unmatched) console.log(`  ${event}`);
}

if (option === "--import") {
  let added = 0;
  for (let i = 0; i < events.length; i += 10) {
    const batch = events.slice(i, i + 10);
    added += (
      await postToAdmin<{ added: number }>(site, "/admin/import", batch)
    ).added;
  }
  console.log(`Added ${added}. The rest were already there.`);

  let removed = 0;
  for (let i = 0; i < leftovers.length; i += 10) {
    const batch = leftovers
      .slice(i, i + 10)
      .map(({ feed, uid }) => ({ feed, uid }));
    removed += (
      await postToAdmin<{ removed: number }>(
        site,
        "/admin/remove-imported",
        batch,
      )
    ).removed;
  }
  console.log(`Removed ${removed} leftover copies.`);
}
