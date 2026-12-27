import ICAL from "ical.js";

import {
  feedNames,
  feeds,
  isUnfinishedCopy,
  type FeedName,
} from "../src/config.ts";
import { splitCalendar } from "../src/worker/ics.ts";
import { LONDON, toWall, wallToString } from "../src/worker/time.ts";

export interface ImportedEvent {
  feed: FeedName;
  uid: string;
  ics: string;
}

type Property = [string, Record<string, string>, string, ...unknown[]];

const DAY = 24 * 60 * 60 * 1000;

/**
 * Copies that an organiser had renamed, but not yet moved to the right date,
 * when the Apps Script saved them. They're on the wrong day of the week.
 */
const leftovers = [
  "2025-08-09T06:00:00Z Monday Contact Improv Jam",
  "2025-10-28T08:00:00Z Monday CI Jam : Dress up jam",
];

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

  const unmatched: string[] = [];
  const found: {
    feed: FeedName;
    prefix: string;
    page: string;
    id: string;
    event: Property[];
  }[] = [];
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

    const title = textOf(event, "summary");
    if (isUnfinishedCopy(account.feed, title)) continue;
    if (leftovers.includes(describe(event))) continue;
    description![3] = String(description![3]).slice(0, link.index);
    found.push({ ...account, page: link[1], id: link[3], event });
  }

  // Sometimes several dates link to the page for one of them. That one keeps
  // the ID, so put it first.
  found.sort((a, b) => Number(isOnLinkedDate(b)) - Number(isOnLinkedDate(a)));
  const events = new Map<string, ImportedEvent>();
  for (const item of found) {
    const { feed, prefix, page, event } = item;
    let uid = prefix + item.id;
    if (events.has(uid)) {
      uid = prefix + item.id.replace(/\d{14}$/, ukDigits(startOf(event)));
      // That date also has its own page, so this is a duplicate.
      if (events.has(uid)) continue;
    }
    // If it's recent but not in its feed, then the organiser removed it.
    const isOld = startOf(event) < now - 92 * DAY;
    if (currentUids.has(uid) || !isOld) continue;

    const properties = event.filter(
      ([name]) => name !== "uid" && name !== "url" && name !== "dtstamp",
    );
    properties.unshift(["uid", {}, "text", uid]);
    properties.push(["url", {}, "uri", page]);
    events.set(uid, {
      feed,
      uid,
      ics: new ICAL.Component(["vevent", properties, []]).toString() + "\r\n",
    });
  }
  return { events: [...events.values()], unmatched };
}

/** Bookwhen IDs end with when the event starts, such as 20260409100000. */
function ukDigits(time: number): string {
  return wallToString(toWall(time, LONDON), false).replace(/\D/g, "");
}

function isOnLinkedDate({
  id,
  event,
}: {
  id: string;
  event: Property[];
}): boolean {
  return id.endsWith(ukDigits(startOf(event)));
}

function textOf(event: Property[], name: string): string {
  return String(event.find((property) => property[0] === name)?.[3] ?? "");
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
    textOf(event, name),
  );
  return `${start} ${title.trim()}`;
}
