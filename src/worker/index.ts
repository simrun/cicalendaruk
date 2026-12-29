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
import { changes, type HistoryRow } from "./history.ts";
import { FETCH_TIMEOUT, type CalendarStore } from "./store.ts";

export { CalendarStore } from "./store.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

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

    if (pathname.startsWith("/admin/")) return admin(request, pathname, env);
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
 * older than 10 seconds before replying.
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
      const refreshing = refresh(env, names, locationOf(request), 10 * SECOND);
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
  const { chosen, startedAt } = await getStore(env).chooseFeeds(
    candidates,
    location,
    maxAge,
    limit,
  );
  await Promise.all(
    chosen.map(async (feed) => {
      try {
        const isCalendar = await refreshFeed(env, feed, location, startedAt);
        if (!isCalendar) await getStore(env).fetchFailed(feed, location);
      } catch (error) {
        // We got the feed, so this is our fault and not the location's.
        console.error("Couldn't save feed", feed, error);
        await getStore(env)
          .saveFailed(feed)
          .catch(() => {});
      }
    }),
  );
}

/**
 * Passes a feed to the store without reading it, since the free plan gives
 * Workers much less CPU time than Durable Objects. The store checks that it's a
 * calendar.
 */
async function refreshFeed(
  env: Env,
  feed: FeedName,
  location: string,
  startedAt: number,
): Promise<boolean> {
  // Never log the address, or an error that might include it.
  const url = env[feeds[feed].secret];
  if (!url) {
    console.error(`Missing secret ${feeds[feed].secret}`);
    return false;
  }
  const response = await fetch(url, {
    // Unzipping would use some of our limited CPU time.
    headers: { "Accept-Encoding": "identity" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    cache: "no-store",
  }).catch(() => undefined);
  if (!response?.ok || !response.body) {
    console.error({
      message: "Couldn't fetch feed",
      feed,
      location,
      status: response?.status ?? "network error or timeout",
    });
    await response?.body?.cancel();
    return false;
  }
  return getStore(env).save(feed, response.body, location, startedAt);
}

/**
 * For maintainers. See scripts/import-past-events.ts, restore-history.ts and
 * send-test-alert.ts. Without the right token, it looks as if nothing is here.
 */
async function admin(
  request: Request,
  pathname: string,
  env: Env,
): Promise<Response> {
  const expected = env.ADMIN_TOKEN && `Bearer ${env.ADMIN_TOKEN}`;
  const actual = request.headers.get("Authorization") ?? "";
  if (request.method !== "POST" || !expected || !sameText(actual, expected)) {
    return notFound();
  }
  if (pathname === "/admin/test-alert") {
    const problem = await getStore(env).sendTestEmail();
    return Response.json({ sent: problem === null, problem });
  }
  const paths = ["/admin/import", "/admin/remove-imported", "/admin/restore"];
  if (!paths.includes(pathname)) return notFound();
  const rows: unknown = await request.json();
  if (Array.isArray(rows)) {
    if (pathname === "/admin/import" && rows.every(isPastEvent)) {
      return Response.json({ added: await getStore(env).importPast(rows) });
    }
    if (pathname === "/admin/remove-imported" && rows.every(isEvent)) {
      return Response.json({
        removed: await getStore(env).removeImported(rows),
      });
    }
    if (pathname === "/admin/restore" && rows.every(isHistoryRow)) {
      return Response.json({ restored: await getStore(env).restore(rows) });
    }
  }
  return new Response("Invalid events", { status: 400 });
}

type Fields = Record<string, unknown>;

function isEvent(
  row: unknown,
): row is Fields & { feed: FeedName; uid: string } {
  const { feed, uid } = (row ?? {}) as Fields;
  return feedNames.includes(feed as FeedName) && typeof uid === "string";
}

function isPastEvent(
  row: unknown,
): row is { feed: FeedName; uid: string; ics: string } {
  return isEvent(row) && typeof row.ics === "string";
}

function isHistoryRow(row: unknown): row is HistoryRow {
  return (
    isEvent(row) &&
    typeof row.id === "string" &&
    !Number.isNaN(Date.parse(String(row.at))) &&
    (changes as readonly unknown[]).includes(row.change) &&
    (row.ics === null || typeof row.ics === "string")
  );
}

/** Takes the same time wherever the difference is, so it can't be guessed. */
function sameText(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
