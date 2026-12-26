import ICAL from "ical.js";

import { feedNames, feeds, type FeedName } from "../src/config.ts";
import { splitCalendar } from "../src/worker/ics.ts";

export interface ImportedEvent {
  feed: FeedName;
  uid: string;
  ics: string;
}

type Property = [string, Record<string, string>, string, ...unknown[]];

const DAY = 24 * 60 * 60 * 1000;

/**
 * Finds past events that only the merged London calendar still has.
 *
 * The Apps Script that makes it gave each event a new ID, and added the
 * Bookwhen page to the end of the description. That page's address contains
 * the original ID, so we can restore it and tell which feed it came from.
 *
 * @param merged The merged calendar.
 * @param current What each feed has now.
 */
export function planImport(
  merged: string,
  current: Partial<Record<FeedName, string>>,
  now: number,
): { events: ImportedEvent[]; unmatched: string[] } {
  // Learn how each Bookwhen account's pages and IDs are written.
  const accounts = new Map<string, { feed: FeedName; prefix: string }>();
  const currentUids = new Set<string>();
  const currentGoogleEvents = new Set<string>();
  for (const feed of feedNames) {
    for (const [uid, ics] of splitCalendar(current[feed] ?? "").events) {
      currentUids.add(uid);
      if (feeds[feed].source === "google") {
        for (const event of parse(ics))
          currentGoogleEvents.add(describe(event));
        continue;
      }
      const account = /bookwhen\.com\/([^/]+)\/e\//.exec(unfold(ics))?.[1];
      const prefix = /^(.*-)ev-/.exec(uid)?.[1];
      if (account && prefix) accounts.set(account, { feed, prefix });
    }
  }

  const events: ImportedEvent[] = [];
  const unmatched: string[] = [];
  for (const ics of splitCalendar(merged).events.values()) {
    const [event, ...others] = parse(ics);
    const description = event.find(([name]) => name === "description");
    const link =
      /\s*(https:\/\/bookwhen\.com\/([^/\s]+)\/e\/(ev-[\w-]+))\s*$/.exec(
        String(description?.[3] ?? ""),
      );
    const account = link && accounts.get(link[2]);
    if (!account) {
      // Google's feeds still have all of their past events.
      const known = [event, ...others].some((version) =>
        currentGoogleEvents.has(describe(version)),
      );
      if (!known) unmatched.push(describe(event));
      continue;
    }

    const uid = account.prefix + link[3];
    // If it's recent but not in its feed, then the organiser removed it.
    const isOld = startOf(event) < now - 92 * DAY;
    if (currentUids.has(uid) || !isOld) continue;

    description![3] = String(description![3]).slice(0, link.index);
    const properties = event.filter(
      ([name]) => name !== "uid" && name !== "url" && name !== "dtstamp",
    );
    properties.unshift(["uid", {}, "text", uid]);
    properties.push(["url", {}, "uri", link[1]]);
    events.push({
      feed: account.feed,
      uid,
      ics: new ICAL.Component(["vevent", properties, []]).toString() + "\r\n",
    });
  }
  return { events, unmatched };
}

function parse(ics: string): Property[][] {
  const calendar = ICAL.parse(`BEGIN:VCALENDAR\r\n${ics}END:VCALENDAR`) as [
    string,
    Property[],
    [string, Property[]][],
  ];
  return calendar[2].map(([, properties]) => properties);
}

function unfold(ics: string): string {
  return ics.replace(/\r?\n[ \t]/g, "");
}

function startOf(event: Property[]): number {
  const start = String(event.find(([name]) => name === "dtstart")?.[3]);
  return Date.parse(start);
}

/** Enough to recognise the same event in both calendars. */
function describe(event: Property[]): string {
  const [start, title] = ["dtstart", "summary"].map((name) =>
    String(event.find((property) => property[0] === name)?.[3] ?? ""),
  );
  return `${start} ${title.trim()}`;
}
