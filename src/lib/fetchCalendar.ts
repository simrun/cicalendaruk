import { NextResponse } from "next/server";

/**
 * Fetches an ICS calendar, throwing if we don't get a complete one.
 *
 * Don't assume every response is a calendar: Google sometimes returns a CAPTCHA
 * page instead, when it blocks Cloudflare's shared IP addresses.
 */
export async function fetchCalendar(url: string): Promise<string> {
  const res = await fetch(url, {
    // For now, don't cache proxied ICS files server-side, so that editors see
    // the results of their edits immediately. If we wanted to cache files for
    // e.g. 60 seconds we could instead use `next: { revalidate: 60 },` but note
    // that NextJS uses stale-while-revalidate semantics (see
    // https://nextjs.org/docs/app/building-your-application/caching#time-based-revalidation)
    // so the first request after it expires will see arbitrarily(?) stale data.
    // (For debugging server-side caching, note that enabling "Disable cache" in
    // Chrome DevTools bypasses this server-side cache, presumably because that
    // causes Chrome to send `Cache-Control: no-cache` and `Pragma: no-cache`
    // request headers.)
    next: { revalidate: 0 }, // Using this instead of the more idiomatic `cache: "no-store",` due to https://github.com/cloudflare/workerd/issues/698
  });
  const text = await res.text();
  if (
    !res.ok ||
    !/^\s*BEGIN:VCALENDAR\s/i.test(text) ||
    !/\sEND:VCALENDAR\s*$/i.test(text)
  ) {
    throw new Error("Upstream didn't return a complete calendar");
  }
  return text;
}

/**
 * Response for when fetchCalendar throws. It must be an error, since calendar
 * apps could treat a successful response without a feed's events as meaning that
 * they were deleted.
 */
export function upstreamErrorResponse(feedName: string): Response {
  // Don't log the error itself in case it includes the feed's private URL.
  console.error(`Couldn't fetch a complete calendar for ${feedName}`);
  return new NextResponse("Couldn't fetch calendar", {
    status: 502,
    headers: { "Cache-Control": "no-store" },
  });
}
