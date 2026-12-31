// Every region, calendar feed and subscription. To add a feed, add it to
// `feeds` and to one or more `regions`, then add its secret in Cloudflare.

export interface Feed {
  /** The secret holding its address. Never log or display the value. */
  secret: string;
  /** Decides what a disappearing event means. See store.ts. */
  source: "google" | "bookwhen";
  /** Completes the sentence "We couldn't load events from …". */
  label: string;
  color: string;
  textColor?: string;
}

export const feeds = {
  "brighton-movingstillness": {
    secret: "ICS_URL_BRIGHTON_MOVINGSTILLNESS",
    source: "bookwhen",
    label: "Brighton",
    color: "teal",
  },
  "bristol-manual": {
    secret: "ICS_URL_BRISTOL_MANUAL",
    source: "google",
    label: "Bristol",
    color: "green",
  },
  "southwest-gloucestershire-manual": {
    secret: "ICS_URL_SOUTHWEST_GLOUCESTERSHIRE_MANUAL",
    source: "google",
    label: "Stroud & Gloucestershire",
    color: "gold",
    textColor: "black",
  },
  ricknodine: {
    secret: "ICS_URL_RICKNODINE",
    source: "bookwhen",
    label: "Rick Nodine",
    color: "blue",
  },
  cigoldsmiths: {
    secret: "ICS_URL_CIGOLDSMITHS",
    source: "bookwhen",
    label: "CI Goldsmiths",
    color: "gold",
    textColor: "black",
  },
  mariechabert: {
    secret: "ICS_URL_MARIECHABERT",
    source: "bookwhen",
    label: "Marie Chabert",
    color: "salmon",
  },
  markrietema: {
    secret: "ICS_URL_MARKRIETEMA",
    source: "bookwhen",
    label: "Mark Rietema",
    color: "orange",
  },
  "london-movingstillness": {
    secret: "ICS_URL_LONDON_MOVINGSTILLNESS",
    source: "bookwhen",
    label: "Moving Stillness",
    color: "purple",
  },
  "london-manual": {
    secret: "ICS_URL_LONDON_MANUAL",
    source: "google",
    label: "other London organisers",
    color: "green",
  },
  "uk-manual": {
    secret: "ICS_URL_UK_MANUAL",
    source: "google",
    label: "the rest of the UK",
    color: "red",
  },
} as const satisfies Record<string, Feed>;

export type FeedName = keyof typeof feeds;
export const feedNames = Object.keys(feeds) as FeedName[];

/** What filters can check. A repeating event is described by its first date. */
export interface CalendarEvent {
  title: string;
  description: string;
  location: string;
  url?: string;
  start: Date;
  end: Date;
  /** How many days it covers. A daily series counts as multi-day. */
  days: number;
  recurring: boolean;
  feed: FeedName;
}

/** Returns true for events to show. Changes also apply to past events. */
export type Filter = (event: CalendarEvent) => boolean;

/**
 * When an organiser duplicates a Bookwhen event, the copy is in their feed until
 * they rename it, dated about now. We store these, but never show them.
 */
export function isUnfinishedCopy(feed: FeedName, title: string): boolean {
  return (
    feeds[feed].source === "bookwhen" && /^\s*copy( \d+)? of\b/i.test(title)
  );
}

export interface RegionFeed {
  feed: FeedName;
  filter?: Filter;
}

export interface Region {
  name: string;
  /** How to write the name mid-sentence, if different. */
  nameInSentence?: string;
  feeds: RegionFeed[];
}

export const regions = {
  brighton: {
    name: "Brighton",
    feeds: [{ feed: "brighton-movingstillness" }],
  },
  london: {
    name: "London",
    feeds: [
      { feed: "ricknodine" },
      { feed: "cigoldsmiths" },
      { feed: "mariechabert" },
      { feed: "markrietema" },
      { feed: "london-movingstillness" },
      { feed: "london-manual" },
      // It isn't maintained well enough to have its own page yet.
      { feed: "uk-manual" },
    ],
  },
  southwest: {
    name: "The South West",
    nameInSentence: "the South West",
    feeds: [
      { feed: "bristol-manual" },
      { feed: "southwest-gloucestershire-manual" },
    ],
  },
  bristol: {
    name: "Bristol",
    feeds: [{ feed: "bristol-manual" }],
  },
  gloucestershire: {
    name: "Stroud & Gloucestershire",
    feeds: [{ feed: "southwest-gloucestershire-manual" }],
  },
} as const satisfies Record<string, Region>;

export type RegionName = keyof typeof regions;
export const regionNames = Object.keys(regions) as RegionName[];

/** The regions, without the narrow types that `as const` gives them. */
export const regionConfig: Record<RegionName, Region> = regions;

/** A calendar in the ICS format, made from feeds in one region. */
export interface CalendarFile {
  /** What calendar apps call it. */
  calendarName: string;
  region: RegionName;
  /** If given, only this feed. */
  only?: FeedName;
  /** Feeds that are on the region's page but not in this file. */
  without?: FeedName[];
}

export function feedsIn({ region, only, without }: CalendarFile): FeedName[] {
  return regionConfig[region].feeds
    .map(({ feed }) => feed)
    .filter((feed) => (!only || feed === only) && !without?.includes(feed));
}

export interface Subscription extends CalendarFile {
  /** Exactly these parameters, in any order. */
  query: string;
}

/**
 * Every address that calendar apps can subscribe to, as /subscribe.ics?query.
 *
 * NEVER REMOVE AN ENTRY, or change its query: people's calendar apps are
 * subscribed to it, and we have no way to tell them to change.
 *
 * Check with a maintainer before adding one, as we'd have to support it
 * forever.
 */
export const subscriptions: Subscription[] = [
  {
    query: "brighton=all",
    calendarName: "CI Brighton",
    region: "brighton",
  },
  {
    query: "bristol=all",
    calendarName: "CI Bristol",
    region: "bristol",
  },
  {
    query: "gloucestershire=all",
    calendarName: "CI Stroud & Gloucestershire",
    region: "gloucestershire",
  },
  {
    query: "southwest=all",
    calendarName: "CI South West",
    region: "southwest",
  },
  {
    query: "london=all",
    calendarName: "CI London",
    region: "london",
    without: ["uk-manual"],
  },
  {
    // "multiday" describes what organisers put in this feed. We don't check.
    query: "london=all&restofuk=multiday",
    calendarName: "CI London & UK",
    region: "london",
  },
];

export function findSubscription(
  params: URLSearchParams,
): Subscription | undefined {
  const normalise = (p: URLSearchParams) =>
    JSON.stringify([...p].map((pair) => pair.join("=")).sort());
  const wanted = normalise(params);
  return subscriptions.find(
    ({ query }) => normalise(new URLSearchParams(query)) === wanted,
  );
}

/**
 * Single feeds, served at /feeds/<name>.ics. The website used to proxy these for
 * its own pages, but now they use JSON instead. In the meantime, several other
 * websites, including DanceResource (danceresource.org) and ConsciousDance
 * (barefoot.dance), started scraping them, without asking us. That helps people
 * find events, so for now we continue serving them, to avoid breaking those
 * websites.
 *
 * DON'T REMOVE AN ENTRY for as long as we're doing that, unless you're sure that
 * nobody uses it any more.
 *
 * Check with a maintainer before adding one. Other websites might start relying
 * on it, so first consider how helpful that would be.
 */
export const feedFiles = {
  "brighton-movingstillness": {
    calendarName: "CI Calendar Brighton",
    region: "brighton",
    only: "brighton-movingstillness",
  },
  "bristol-manual": {
    calendarName: "CI Calendar Bristol",
    region: "bristol",
    only: "bristol-manual",
  },
  ricknodine: {
    calendarName: "CI Calendar London > Rick Nodine",
    region: "london",
    only: "ricknodine",
  },
  cigoldsmiths: {
    calendarName: "CI Calendar London > CI Goldsmiths",
    region: "london",
    only: "cigoldsmiths",
  },
  mariechabert: {
    calendarName: "CI Calendar London > Marie Chabert",
    region: "london",
    only: "mariechabert",
  },
  markrietema: {
    calendarName: "CI Calendar London > Mark Rietema",
    region: "london",
    only: "markrietema",
  },
  "london-movingstillness": {
    calendarName: "CI Calendar London > Moving Stillness",
    region: "london",
    only: "london-movingstillness",
  },
  "london-manual": {
    calendarName: "CI Calendar London > Other organisers",
    region: "london",
    only: "london-manual",
  },
  "uk-manual": {
    calendarName: "CI Calendar UK > Outside London",
    region: "london",
    only: "uk-manual",
  },
} as const satisfies Record<string, CalendarFile>;
