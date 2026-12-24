export const runtime = "edge";

import { notFound } from "next/navigation";
import { NextResponse } from "next/server";
import { NextRequest } from "next/server";

import { mergeIcs } from "@/lib/mergeIcs";

// Regions with several feeds, which we merge ourselves. (London's feeds are
// already merged for us, by the calendars behind ICS_URL_LONDON*.)
const mergedRegions = new Map([
  [
    "northern",
    {
      calendarName: "CI Calendar Northern England",
      envVars: [
        "ICS_URL_NORTHERN_HEBDENBRIDGE_MANUAL",
        "ICS_URL_NORTHERN_LEEDS_MANUAL",
        "ICS_URL_NORTHERN_LIVERPOOL_MANUAL",
        "ICS_URL_NORTHERN_MANCHESTER_MANUAL",
        "ICS_URL_NORTHERN_SHEFFIELD_MANUAL",
      ],
    },
  ],
  [
    "southwest",
    {
      calendarName: "CI Calendar South West",
      envVars: [
        "ICS_URL_BRISTOL_MANUAL",
        "ICS_URL_SOUTHWEST_GLOUCESTERSHIRE_MANUAL",
        "ICS_URL_SOUTHWEST_DEVON_MANUAL",
      ],
    },
  ],
]);

const responseHeaders = {
  // Match other ICS providers in disallowing caching. Calendars still seem
  // to choose their own update intervals despite that.
  // TODO: Could support If-Modified-Since/If-None-Match to save bandwidth:
  // https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching#validation
  "Cache-Control": "max-age=0, private, must-revalidate",
  "Content-Type": "text/calendar; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

// DO NOT DROP SUPPORT FOR PREVIOUS URLS as users subscribe to these URLs.
export async function GET(request: NextRequest): Promise<Response> {
  const searchParams = request.nextUrl.searchParams;
  let envVar;

  if (searchParams.size === 1) {
    const [[region, filter]] = searchParams;
    const merged = mergedRegions.get(region);
    if (merged) {
      if (filter !== "all") notFound(); // We don't yet support more granular filtering.
      return mergedResponse(merged.calendarName, merged.envVars);
    }
  }

  if (searchParams.size === 1 && searchParams.has("brighton")) {
    // n.b. restofuk is not currently supported for Brighton.
    if (searchParams.get("brighton") !== "all") {
      notFound(); // We don't yet support more granular filtering.
    }
    // There is not yet a merged feed for Brighton.
    envVar = "ICS_URL_BRIGHTON_MOVINGSTILLNESS";
  } else if (searchParams.size === 1 && searchParams.has("bristol")) {
    // n.b. restofuk is not currently supported for Bristol.
    if (searchParams.get("bristol") !== "all") {
      notFound(); // We don't yet support more granular filtering.
    }
    // There is no merged feed for Bristol.
    envVar = "ICS_URL_BRISTOL_MANUAL";
  } else if (searchParams.size === 1 && searchParams.has("devon")) {
    if (searchParams.get("devon") !== "all") {
      notFound(); // We don't yet support more granular filtering.
    }
    // There is no merged feed for Devon.
    envVar = "ICS_URL_SOUTHWEST_DEVON_MANUAL";
  } else if (searchParams.size === 1 && searchParams.has("gloucestershire")) {
    if (searchParams.get("gloucestershire") !== "all") {
      notFound(); // We don't yet support more granular filtering.
    }
    // There is no merged feed for Stroud & Gloucestershire.
    envVar = "ICS_URL_SOUTHWEST_GLOUCESTERSHIRE_MANUAL";
  } else {
    const allowedParams = new Set(["london", "restofuk"]);
    for (const key of searchParams.keys()) {
      if (!allowedParams.has(key)) {
        // Unsupported parameters were used.
        notFound();
      }
    }

    if (searchParams.get("london") !== "all") {
      // We don't yet support more granular filtering. Nor do we support computing
      // UK-only (since that would require filtering the London feeds).
      notFound();
    }

    if (searchParams.get("restofuk") === "multiday") {
      envVar = "ICS_URL_LONDON_UK";
    } else if (searchParams.get("restofuk") === null) {
      envVar = "ICS_URL_LONDON";
    } else {
      // Unsupported parameter value.
      notFound();
    }
  }

  const targetUrl = process.env[envVar];
  if (!targetUrl) {
    return new NextResponse("Missing environment variable", {
      status: 500,
    });
  }

  const res = await fetch(targetUrl, {
    // For now, don't cache proxied ICS files server-side, though if we could
    // stop NextJS from using stale-while-revalidate semantics (see
    // https://nextjs.org/docs/app/building-your-application/caching#time-based-revalidation)
    // it would be nice to do so.
    next: { revalidate: 0 }, // Using this instead of the more idiomatic `cache: "no-store",` due to https://github.com/cloudflare/workerd/issues/698
  });

  return new NextResponse(res.body, { headers: responseHeaders });
}

async function mergedResponse(
  calendarName: string,
  envVars: string[],
): Promise<Response> {
  const urls = envVars.flatMap((envVar) => process.env[envVar] || []);
  if (urls.length < envVars.length) {
    return new NextResponse("Missing environment variable", { status: 500 });
  }

  let calendars: string[];
  try {
    calendars = await Promise.all(urls.map(fetchCalendar));
  } catch (e) {
    // Fail rather than leave out a feed, since calendar apps would respond by
    // deleting that feed's events until the next successful update. Don't log
    // the error itself in case it includes the feed's private URL.
    console.error(`Couldn't fetch every feed for ${calendarName}`);
    return new NextResponse("Couldn't fetch every feed", { status: 502 });
  }

  return new NextResponse(mergeIcs(calendarName, calendars), {
    headers: responseHeaders,
  });
}

async function fetchCalendar(url: string): Promise<string> {
  const res = await fetch(url, { next: { revalidate: 0 } }); // See above.
  const text = await res.text();
  if (!res.ok || !/^END:VCALENDAR\s*$/im.test(text)) {
    throw new Error("Upstream didn't return a complete calendar");
  }
  return text;
}
