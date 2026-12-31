import { setTimeout as wait } from "node:timers/promises";

/** A new token can take a while to reach all of Cloudflare's servers. */
const DELAYS = [2000, 4000, 8000, 16_000];

/**
 * Sends a request to one of a site's /admin addresses, using ADMIN_TOKEN. A 404
 * means that the server doesn't have that token, so it did nothing, and it's
 * safe to try again.
 */
export async function postToAdmin<T>(
  site: string,
  address: string,
  body?: unknown,
  delays = DELAYS,
): Promise<T> {
  const { ADMIN_TOKEN } = process.env;
  if (!ADMIN_TOKEN) throw new Error("ADMIN_TOKEN isn't set");
  const send = () =>
    fetch(new URL(address, site), {
      method: "POST",
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  let response = await send();
  for (const delay of delays) {
    if (response.status !== 404) break;
    console.log(`The site didn't accept ADMIN_TOKEN. Trying again shortly.`);
    await wait(delay);
    response = await send();
  }
  if (response.status === 404) {
    throw new Error(
      "The site still doesn't accept ADMIN_TOKEN. Check that it matches the Worker's secret.",
    );
  }
  if (!response.ok) {
    throw new Error(`${address} failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}
