import {
  feedFiles,
  feedNames,
  feeds,
  feedsIn,
  findSubscription,
  regionConfig,
  regions,
  type CalendarFile,
  type FeedName,
  type RegionName,
} from "../config.ts";
import type { Env } from "./env.ts";
import { isCompleteCalendar } from "./ics.ts";
import type { CalendarStore } from "./store.ts";

export { CalendarStore } from "./store.ts";

const MINUTE = 60 * 1000;

type Store = DurableObjectStub<CalendarStore>;

/** Don't reuse the result, as it stops working if the store restarts. */
function getStore(env: Env): Store {
  // The hint only matters the first time, when it's created.
  return env.STORE.getByName("main", { locationHint: "weur" });
}

/** Three-letter code of the Cloudflare location running this. */
function locationOf(request: Request): string {
  return String(request.cf?.colo ?? "unknown");
}

export default {
  async fetch(request, env, ctx) {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === "/import") return importPast(request, env);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    if (pathname === "/subscribe.ics") {
      const file = findSubscription(searchParams);
      return file ? calendarFile(request, file, env, ctx) : notFound();
    }
    const feedFile = /^\/feeds\/([a-z-]+)\.ics$/.exec(pathname)?.[1];
    if (feedFile && Object.hasOwn(feedFiles, feedFile)) {
      const file = feedFiles[feedFile as keyof typeof feedFiles];
      return calendarFile(request, file, env, ctx);
    }
    const region = /^\/events\/([a-z]+)\.json$/.exec(pathname)?.[1];
    if (region && Object.hasOwn(regions, region)) {
      return regionEvents(
        request,
        region as RegionName,
        searchParams,
        env,
        ctx,
      );
    }
    return notFound();
  },

  async scheduled(_controller, env) {
    // Timers don't say where they run. This is only used to avoid locations
    // that failed recently, so it's fine to treat them as one location.
    await refresh(env, feedNames, "timer", 30 * MINUTE, 3);
    await getStore(env).tidyUp();
  },
} satisfies ExportedHandler<Env>;

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

/**
 * Events for a region's page. The page asks twice: first for whatever we have,
 * which is immediate, then with ?refresh=<version>, which refreshes any feed
 * older than a minute before replying.
 */
async function regionEvents(
  request: Request,
  region: RegionName,
  params: URLSearchParams,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const known = params.get("refresh");
  if (known !== null) {
    const names = regionConfig[region].feeds.map(({ feed }) => feed);
    const update = () => {
      const refreshing = refresh(env, names, locationOf(request), MINUTE);
      // Finish even if the visitor leaves, or their attempt is wasted.
      ctx.waitUntil(refreshing);
      return refreshing;
    };
    await update();
    if (await getStore(env).isRefreshing(names)) {
      // Another visitor is already fetching some, or there are too many changes
      // to finish in one go, so wait for that.
      for (
        let i = 0;
        i < 20 && (await getStore(env).isRefreshing(names));
        i++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      // If their location was blocked, try from this one.
      await update();
    }
  }
  return new Response(
    await getStore(env).getRegionEvents(region, known ?? undefined),
    {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

/** A subscription, or a single feed for another website. */
async function calendarFile(
  request: Request,
  file: CalendarFile,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  // The timer should have done this, so it's only a backup.
  const refreshing = refresh(
    env,
    feedsIn(file),
    locationOf(request),
    45 * MINUTE,
  );
  ctx.waitUntil(refreshing);

  let result = await getStore(env).getCalendarFile(file);
  if (!result) {
    await refreshing;
    result = await getStore(env).getCalendarFile(file);
  }
  if (!result) {
    // It must be an error. Apps could treat an incomplete calendar as meaning
    // that the other events were deleted.
    return new Response("Couldn't fetch calendar", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    });
  }

  const headers = {
    // Calendars seem to choose their own update intervals despite this.
    "Cache-Control": "max-age=0, private, must-revalidate",
    "Content-Type": "text/calendar; charset=utf-8",
    ETag: `"${result.etag}"`,
    "X-Content-Type-Options": "nosniff",
  };
  // Cloudflare marks ETags as weak (W/) when it compresses a response.
  const known = (request.headers.get("If-None-Match") ?? "")
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""));
  if (known.includes(headers.ETag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(result.body, { headers });
}

/**
 * Refreshes whichever feeds the store chooses, if any. A problem with one is
 * logged, and doesn't affect the others.
 */
async function refresh(
  env: Env,
  candidates: FeedName[],
  location: string,
  maxAge: number,
  limit?: number,
): Promise<void> {
  const chosen = await getStore(env).chooseFeeds(
    candidates,
    location,
    maxAge,
    limit,
  );
  await Promise.all(
    chosen.map(async (feed) => {
      const text = await fetchCalendar(env, feed, location);
      try {
        if (text === undefined) await getStore(env).fetchFailed(feed, location);
        else await getStore(env).save(feed, text);
      } catch (error) {
        console.error("Couldn't save feed", feed, error);
        await getStore(env)
          .fetchFailed(feed, location)
          .catch(() => {});
      }
    }),
  );
}

/**
 * Returns undefined if we don't get a complete calendar. Don't assume that every
 * response is one: Google sometimes returns a CAPTCHA page instead, when it
 * blocks Cloudflare's shared IP addresses.
 */
async function fetchCalendar(
  env: Env,
  feed: FeedName,
  location: string,
): Promise<string | undefined> {
  // Never log the address, or an error that might include it.
  const url = env[feeds[feed].secret];
  if (!url) {
    console.error(`Missing secret ${feeds[feed].secret}`);
    return;
  }
  let problem = "network error or timeout";
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const text = await response.text();
    if (response.ok && isCompleteCalendar(text)) return text;
    problem = `status ${response.status}, ${text.length} characters`;
  } catch {
    // Reported below.
  }
  console.error({
    message: "Didn't get a complete calendar",
    feed,
    location,
    problem,
  });
}

/** Adds past events. See scripts/import-past-events.ts. */
async function importPast(request: Request, env: Env): Promise<Response> {
  const expected = env.IMPORT_TOKEN && `Bearer ${env.IMPORT_TOKEN}`;
  const actual = request.headers.get("Authorization") ?? "";
  if (request.method !== "POST" || !expected || !sameText(actual, expected)) {
    return notFound();
  }
  const rows: unknown = await request.json();
  const isRow = (
    row: unknown,
  ): row is { feed: FeedName; uid: string; ics: string } =>
    typeof row === "object" &&
    row !== null &&
    "feed" in row &&
    feedNames.includes(row.feed as FeedName) &&
    "uid" in row &&
    typeof row.uid === "string" &&
    "ics" in row &&
    typeof row.ics === "string";
  if (!Array.isArray(rows) || rows.length > 20 || !rows.every(isRow)) {
    return new Response("Invalid events", { status: 400 });
  }
  return Response.json({ added: await getStore(env).importPast(rows) });
}

/** Takes the same time wherever the difference is, so it can't be guessed. */
function sameText(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
