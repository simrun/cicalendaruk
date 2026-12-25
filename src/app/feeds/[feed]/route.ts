export const runtime = "edge";

import { notFound } from "next/navigation";
import { NextResponse } from "next/server";
import { NextRequest } from "next/server";

import { fetchCalendar, upstreamErrorResponse } from "@/lib/fetchCalendar";

const icsPathToEnvVar: Map<string, string> = new Map([
  // These feeds are inputs to the calendar that we are proxying:
  ["brighton-movingstillness.ics", "ICS_URL_BRIGHTON_MOVINGSTILLNESS"],
  ["bristol-manual.ics", "ICS_URL_BRISTOL_MANUAL"],
  ["ricknodine.ics", "ICS_URL_RICKNODINE"],
  ["cigoldsmiths.ics", "ICS_URL_CIGOLDSMITHS"],
  ["mariechabert.ics", "ICS_URL_MARIECHABERT"],
  ["markrietema.ics", "ICS_URL_MARKRIETEMA"],
  ["london-movingstillness.ics", "ICS_URL_LONDON_MOVINGSTILLNESS"],
  ["london-manual.ics", "ICS_URL_LONDON_MANUAL"],
  [
    "southwest-gloucestershire-manual.ics",
    "ICS_URL_SOUTHWEST_GLOUCESTERSHIRE_MANUAL",
  ],
  ["uk-manual.ics", "ICS_URL_UK_MANUAL"],
]);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ feed: string }> },
): Promise<Response> {
  const { feed } = await params;

  const envVar = icsPathToEnvVar.get(feed);
  if (!envVar) notFound();

  const targetUrl = process.env[envVar];
  if (!targetUrl) {
    return new NextResponse("Missing environment variable", {
      status: 500,
    });
  }

  let calendar: string;
  try {
    calendar = await fetchCalendar(targetUrl);
  } catch (e) {
    return upstreamErrorResponse(feed);
  }

  return new NextResponse(calendar, {
    headers: {
      // Don't let browsers cache these feeds either. (If we did increase
      // max-age, you could bypass the client-side cache by enabling "Disable
      // cache" in Chrome DevTools, or whilst Chrome DevTools is open
      // right-click the Reload button & select "Empty cache and hard reload".)
      "Cache-Control": "max-age=0",
      "Content-Type": "text/calendar; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
