import type { Env } from "./env.ts";

/** Makes it obvious whether an alert is about the live site. */
export function describeSite(
  site: Env["SITE"],
  subject: string,
  text: string,
): { subject: string; text: string } {
  const isLive = site === "production";
  return {
    subject: `[${isLive ? "Live site" : "Staging"}] ${subject}`,
    text: `${text}\n\n${
      isLive
        ? "This is about the live site, cicalendar.uk."
        : "This is about staging, which is only for testing, so visitors to the live site aren't affected."
    }`,
  };
}
