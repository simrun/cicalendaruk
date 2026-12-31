import {
  Calendar,
  type EventApi,
  type EventContentArg,
} from "@fullcalendar/core";
import dayGrid from "@fullcalendar/daygrid";

import type { RegionEvents } from "../api.ts";
import { LONDON, toWall, wallToString } from "../time.ts";

const HOUR = 60 * 60 * 1000;

const element = document.querySelector<HTMLElement>("#calendar")!;
const status = document.querySelector<HTMLElement>("#status")!;
const region = element.dataset.region!;
const eventsUrl = `/events/${region}.json`;

const calendar = new Calendar(element, {
  plugins: [dayGrid],
  initialView: "dayGridMonth",
  firstDay: 1,
  // Events are in UK time, wherever the visitor is, so "now" should be too.
  now: () => wallToString(toWall(Date.now(), LONDON), false),
  eventDisplay: "block",
  eventClassNames: classNamesForEvent,
  displayEventTime: false,
  height: "100%",
  headerToolbar: {
    start: "title",
    end: "subscribe today prev,next",
  },
  customButtons: {
    subscribe: {
      text: "subscribe to\ncalendar",
      click: () => location.assign(`/${region}/subscribe`),
    },
  },
  titleFormat: ({ date }) => {
    // Short enough for phones. toLocaleString can return "Sept".
    const month = date.marker
      .toLocaleString("en", { month: "short", timeZone: "UTC" })
      .slice(0, 3);
    return `${month} ’${date.marker.getUTCFullYear() % 100}`;
  },
  eventClick: (info) => {
    // Don't navigate away from the calendar.
    info.jsEvent.preventDefault();
    if (info.event.url) window.open(info.event.url, "_blank");
  },
});
calendar.render();

// Reading every event is slow, and they don't change while drawing a month.
let visibleEvents: { start: Date; events: EventApi[] } | undefined;

function getVisibleEvents({ view }: EventContentArg): EventApi[] {
  const { activeStart, activeEnd } = view;
  if (visibleEvents?.start.valueOf() !== activeStart.valueOf()) {
    visibleEvents = {
      start: activeStart,
      events: view.calendar
        .getEvents()
        .filter(
          ({ start, end }) =>
            start && end && start < activeEnd && end > activeStart,
        ),
    };
  }
  return visibleEvents!.events;
}

/** Adds a class counting how many events overlap at once with the event. */
function classNamesForEvent(arg: EventContentArg): string {
  const { start, end } = arg.event;
  const { activeStart, activeEnd } = arg.view;
  const events = getVisibleEvents(arg);
  const lastMoment = Math.min(activeEnd.valueOf(), end?.valueOf() ?? Infinity);

  let most = 0;
  const day = new Date(Math.max(activeStart.valueOf(), start?.valueOf() ?? 0));
  day.setHours(0, 0, 0, 0);
  while (day.valueOf() < lastMoment) {
    const nextDay = new Date(day);
    nextDay.setDate(day.getDate() + 1);
    most = Math.max(
      most,
      events.filter((event) => event.start! < nextDay && event.end! > day)
        .length,
    );
    day.setTime(nextDay.valueOf());
  }
  return `up-to-${most - 1}-overlapping-events`;
}

function showEvents({ feeds }: RegionEvents): void {
  calendar.batchRendering(() => {
    visibleEvents = undefined;
    for (const source of calendar.getEventSources()) source.remove();
    for (const { name, color, textColor, events } of feeds) {
      calendar.addEventSource({
        id: name,
        color,
        textColor,
        events,
      });
    }
  });
}

const formatList = (names: string[]) =>
  new Intl.ListFormat("en-GB").format(names);

/** Says if any events are missing or old, once we've tried to refresh them. */
function showProblems(feeds: RegionEvents["feeds"]): void {
  const now = Date.now();
  const missing = feeds.filter((feed) => !feed.checked);
  const old = feeds.filter(
    (feed) => feed.checked && now - Date.parse(feed.checked) > HOUR,
  );

  const messages: (string | Node)[][] = [];
  if (missing.length === feeds.length) {
    messages.push(["Sorry, we couldn’t load any events."]);
  } else if (missing.length) {
    const warning = document.createElement("strong");
    warning.textContent = "Some events are missing.";
    const names = formatList(missing.map((feed) => feed.label));
    messages.push([warning, ` We couldn’t load events from ${names}.`]);
  }
  if (messages.length) messages[0].push(" Please try again later.");
  if (old.length) {
    const oldest = new Date(
      Math.min(...old.map((feed) => Date.parse(feed.checked!))),
    );
    const isToday = now - oldest.valueOf() < 12 * HOUR;
    const time = oldest.toLocaleString("en-GB", {
      timeZone: "Europe/London",
      hour: "2-digit",
      minute: "2-digit",
      ...(!isToday && { day: "numeric", month: "long" }),
    });
    const names =
      old.length < feeds.length
        ? ` for ${formatList(old.map((feed) => feed.label))}`
        : "";
    messages.push([
      `Showing events from ${time}${names}. Newer changes might be missing.`,
    ]);
  }
  showMessages(messages);
}

function showMessages(messages: (string | Node)[][]): void {
  status.replaceChildren(
    ...messages.map((content) => {
      const message = document.createElement("p");
      message.className = "message";
      message.append("⚠️ ", ...content);
      return message;
    }),
  );
  calendar.updateSize();
}

let version: string | undefined;
/** The server's time when it sent the latest reply that we've used. */
let latest = "";

/** Returns undefined if a newer reply arrived first. */
async function load(url: string): Promise<RegionEvents | undefined> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Status ${response.status}`);
  const data: RegionEvents = await response.json();
  if (data.now < latest) return;
  latest = data.now;
  if (data.version !== version) {
    version = data.version;
    showEvents(data);
  }
  return data;
}

/** The server doesn't fetch a feed again within this long. */
const MIN_INTERVAL = 10_000;

let secondTry: ReturnType<typeof setTimeout> | undefined;

/** Asks the server to get the latest events, and shows any changes. */
async function refresh(isSecondTry = false): Promise<void> {
  const askedAt = performance.now();
  try {
    const query = new URLSearchParams({ refresh: version ?? "" });
    const reply = await load(`${eventsUrl}?${query}`);
    if (!reply) return;
    const { feeds, now } = reply;
    showProblems(feeds);
    if (isSecondTry) return;

    // An organiser might have reloaded to see an edit they just made. If a copy
    // is from before we asked, but was too recent to fetch again, then ask once
    // more when it's old enough. Only compare the server's times with each
    // other, as this device's clock could be wrong.
    const waited = performance.now() - askedAt;
    const ages = feeds
      .filter((feed) => feed.checked)
      .map((feed) => Date.parse(now) - Date.parse(feed.checked!))
      .filter((age) => age > waited && age - waited < MIN_INTERVAL);
    if (ages.length) {
      clearTimeout(secondTry);
      const delay = Math.max(0, MIN_INTERVAL - Math.min(...ages)) + 500;
      secondTry = setTimeout(() => void refresh(true), delay);
    }
  } catch (error) {
    console.error(error);
    showMessages([
      version
        ? ["We couldn’t check for new events. Please try again later."]
        : ["Sorry, we couldn’t load any events. Please try again later."],
    ]);
  }
}

// Show what the server already has straight away, then check for changes.
try {
  await load(eventsUrl);
} catch (error) {
  console.error(error);
}
await refresh();

let returnedAt = -Infinity;

/** Checks again when someone comes back to a page they left open. */
function checkOnReturn(): void {
  if (document.hidden) return;
  // Coming back to a tab can cause both of the events below.
  const now = performance.now();
  if (now - returnedAt < 1000) return;
  returnedAt = now;
  void refresh();
}
document.addEventListener("visibilitychange", checkOnReturn);
// If two windows are side by side, the page never stops being visible.
window.addEventListener("focus", checkOnReturn);
