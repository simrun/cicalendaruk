import type { Page } from "@playwright/test";

import { regionConfig, regionNames, type FeedName } from "../../src/config.ts";
import { event, weeklySeries } from "../fake-feeds.ts";
import { DAY, HOUR, MINUTE, type Site } from "../site.ts";
import { expect, test } from "./fixtures.ts";

const jam = event(
  "jam@google.com",
  "Friday jam",
  "20261218T190000Z",
  "20261218T210000Z",
  "DESCRIPTION:Book at https://example.com/jam",
);

async function open(
  { site, page }: { site: Site; page: Page },
  path: string,
): Promise<void> {
  await page.goto(new URL(path, site.url).href);
}

test("the homepage links to every region", async ({ site, page }) => {
  await open({ site, page }, "/");
  for (const region of regionNames) {
    const { name } = regionConfig[region];
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${region}$`));
    await expect(page.locator(".nav")).toHaveText(
      new RegExp(`CI Calendar UK\\s*›\\s*${name}`),
    );
    await expect(page.locator(".fc-toolbar-title")).toHaveText("Dec ’26");
    await page.getByRole("link", { name: "CI Calendar UK" }).click();
  }
});

for (const region of regionNames) {
  test(`${region} shows its events in their colours`, async ({
    site,
    page,
  }) => {
    const { feeds } = regionConfig[region];
    for (const { feed } of feeds) {
      site.feeds.events.set(feed, [
        event(feed, `By ${feed}`, "20261219T190000", "20261219T210000"),
      ]);
    }
    await open({ site, page }, `/${region}`);
    for (const { feed } of feeds) {
      const shown = page.locator('[data-date="2026-12-19"] .fc-event', {
        hasText: `By ${feed}`,
      });
      await expect(shown).toBeAttached();
      await expect(shown).not.toHaveCSS(
        "background-color",
        "rgb(55, 136, 216)",
      );
    }
    await expect(page.locator("#status")).toBeEmpty();
  });
}

test("clicking an event opens its page in a new tab", async ({
  site,
  page,
  context,
}) => {
  site.feeds.events.set("bristol-manual", [jam]);
  await open({ site, page }, "/bristol");
  const opened = context.waitForEvent("page");
  await page.getByText("Friday jam").click();
  expect((await opened).url()).toBe("https://example.com/jam");
  await expect(page).toHaveURL(/\/bristol$/);
});

test("visitors can look at other months", async ({ site, page }) => {
  site.feeds.events.set("bristol-manual", [
    event("old@google.com", "Long ago", "20241105", "20241106"),
    ...weeklySeries(),
  ]);
  await open({ site, page }, "/bristol");
  await expect(page.locator(".fc-event")).toHaveCount(5);
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.locator(".fc-toolbar-title")).toHaveText("Jan ’27");
  await page.getByRole("button", { name: "today" }).click();
  for (let i = 0; i < 25; i++) {
    await page.getByRole("button", { name: "Previous month" }).click();
  }
  await expect(page.locator(".fc-toolbar-title")).toHaveText("Nov ’24");
  await expect(page.getByText("Long ago")).toBeVisible();
});

test("all-day and multi-day events cover the right days", async ({
  site,
  page,
}) => {
  site.feeds.events.set("uk-manual", [
    event("1", "Festival", "20261211", "20261214"),
    event("2", "Retreat", "20261222T180000Z", "20261224T110000Z"),
  ]);
  await open({ site, page }, "/london");
  const daysCovered = async (title: string) => {
    const event = page.locator(".fc-event", { hasText: title });
    await expect(event).toHaveCount(1);
    const [bar, day] = await Promise.all([
      event.boundingBox(),
      page.locator(".fc-daygrid-day").first().boundingBox(),
    ]);
    return Math.round(bar!.width / day!.width);
  };
  expect(await daysCovered("Festival")).toBe(3);
  expect(await daysCovered("Retreat")).toBe(3);
});

test("past events are dimmed", async ({ site, page }) => {
  site.feeds.events.set("bristol-manual", [
    event("1", "Yesterday", "20261215T190000", "20261215T210000"),
    jam,
  ]);
  await open({ site, page }, "/bristol");
  await expect(page.locator(".fc-event", { hasText: "Yesterday" })).toHaveCSS(
    "opacity",
    "0.4",
  );
  await expect(page.locator(".fc-event", { hasText: "Friday jam" })).toHaveCSS(
    "opacity",
    "1",
  );
});

test("the stored copy shows first, then any changes", async ({
  site,
  page,
}) => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  await site.advance(MINUTE);
  site.feeds.events.set("bristol-manual", [
    event(
      "jam@google.com",
      "Moved jam",
      "20261219T190000Z",
      "20261219T210000Z",
    ),
  ]);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*refresh=*", async (route) => {
    await held;
    await route.continue();
  });
  await open({ site, page }, "/bristol");
  await expect(page.getByText("Friday jam")).toBeVisible();
  release();
  await expect(page.getByText("Moved jam")).toBeVisible();
  await expect(page.getByText("Friday jam")).toHaveCount(0);
});

test("the page says if some feeds can't be loaded", async ({ site, page }) => {
  site.feeds.events.set("bristol-manual", [jam]);
  site.feeds.fault = "captcha";
  site.feeds.faultyFeeds = ["southwest-gloucestershire-manual"];
  await open({ site, page }, "/southwest");
  await expect(page.locator("#status")).toHaveText(
    "⚠️ Some events are missing. We couldn’t load events from Stroud & Gloucestershire. Please try again later.",
  );
  await expect(page.getByText("Friday jam")).toBeVisible();
});

test("the page says if nothing can be loaded", async ({ site, page }) => {
  site.feeds.fault = "captcha";
  const message =
    "⚠️ Sorry, we couldn’t load any events. Please try again later.";
  await open({ site, page }, "/southwest");
  await expect(page.locator("#status")).toHaveText(message);

  // Such as when Cloudflare's daily limit is reached.
  await page.route("**/events/*", (route) => route.fulfill({ status: 429 }));
  await page.reload();
  await expect(page.locator("#status")).toHaveText(message);
  await expect(page.locator(".fc-daygrid-day").first()).toBeVisible();
});

test("the page says if events are more than an hour old", async ({
  site,
  page,
  context,
}) => {
  const feeds: FeedName[] = [
    "bristol-manual",
    "southwest-gloucestershire-manual",
  ];
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("southwest", "LHR"); // At 12:00
  site.feeds.fault = "error";
  const later = async (time: number) => {
    await site.advance(time);
    await context.clock.setFixedTime(site.now);
    await open({ site, page }, "/southwest");
    await expect(page.getByText("Friday jam")).toBeVisible();
  };
  await later(HOUR);
  await expect(page.locator("#status")).toBeEmpty();
  await later(MINUTE);
  await expect(page.locator("#status")).toHaveText(
    "⚠️ Showing events from 12:00. Newer changes might be missing.",
  );
  site.feeds.faultyFeeds = [feeds[1]];
  await later(DAY);
  await expect(page.locator("#status")).toHaveText(
    "⚠️ Showing events from 16 December at 12:00 for Stroud & Gloucestershire. Newer changes might be missing.",
  );
});

test("reloading once after an edit is enough", async ({
  site,
  page,
  context,
}) => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  // Too soon to fetch it again.
  await site.advance(4000);
  site.feeds.events.set("bristol-manual", [
    event(
      "jam@google.com",
      "Edited jam",
      "20261219T190000Z",
      "20261219T210000Z",
    ),
  ]);
  await context.clock.install({ time: site.now });
  let refreshes = 0;
  page.on("requestfinished", (request) => {
    if (request.url().includes("refresh=")) refreshes++;
  });
  await open({ site, page }, "/bristol");
  await expect(page.getByText("Friday jam")).toBeVisible();
  await expect.poll(() => refreshes).toBe(1);

  await site.advance(7000);
  await context.clock.runFor(7000);
  await expect(page.getByText("Edited jam")).toBeVisible();
  expect(refreshes).toBe(2);
  // It only asks once more.
  await site.advance(MINUTE);
  await context.clock.runFor(MINUTE);
  expect(refreshes).toBe(2);
});

test("coming back to an open page checks for changes, once", async ({
  site,
  page,
  context,
}) => {
  await context.clock.install({ time: site.now });
  const refreshes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("refresh=")) refreshes.push(request.url());
  });
  const change = async (title: string) => {
    site.feeds.events.set("bristol-manual", [
      event("jam@google.com", title, "20261219", "20261220"),
    ]);
    await site.advance(2 * MINUTE);
    await context.clock.runFor(2 * MINUTE);
  };
  site.feeds.events.set("bristol-manual", [jam]);
  await open({ site, page }, "/bristol");
  await expect(page.getByText("Friday jam")).toBeVisible();
  await expect.poll(() => refreshes.length).toBe(1);

  // A page that's just left open doesn't check.
  await change("From another window");
  expect(refreshes.length).toBe(1);

  await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
  await expect(page.getByText("From another window")).toBeVisible();
  expect(refreshes.length).toBe(2);

  await change("From another tab");
  await page.evaluate(`
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  `);
  await context.clock.runFor(MINUTE);
  expect(refreshes.length).toBe(2);

  await page.evaluate(`
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  `);
  await expect(page.getByText("From another tab")).toBeVisible();
  await context.clock.runFor(MINUTE);
  expect(refreshes.length).toBe(3);
});

test("a late reply doesn't replace a newer one", async ({
  site,
  page,
  context,
}) => {
  site.feeds.events.set("bristol-manual", [jam]);
  await site.events("bristol", "LHR");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let refreshes = 0;
  await page.route("**/*refresh=*", async (route) => {
    const response = await route.fetch();
    if (++refreshes === 2) await held;
    await route.fulfill({ response });
  });
  await context.clock.install({ time: site.now });
  await open({ site, page }, "/bristol");
  await expect(page.getByText("Friday jam")).toBeVisible();
  await expect.poll(() => refreshes).toBe(1);
  const comeBack = async () => {
    await site.advance(MINUTE);
    await context.clock.runFor(MINUTE);
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
  };

  // This reply says that nothing has changed, but takes a while to arrive.
  await comeBack();
  await expect.poll(() => refreshes).toBe(2);
  site.feeds.events.set("bristol-manual", [
    event("jam@google.com", "Newer jam", "20261219", "20261220"),
  ]);
  await comeBack();
  await expect(page.getByText("Newer jam")).toBeVisible();

  const late = page.waitForEvent("requestfinished");
  release();
  await late;
  await page.waitForTimeout(200);
  await expect(page.getByText("Newer jam")).toBeVisible();
});

test("links on the subscribe pages are right", async ({ site, page }) => {
  // Staging links to itself, so this replaces cicalendar.uk.
  const { host } = site.url;
  await open({ site, page }, "/london");
  await page.getByRole("button", { name: "subscribe to calendar" }).click();
  await expect(page).toHaveURL(/\/london\/subscribe$/);

  const check = async (query: string, name: string) => {
    const webcal = `webcal://${host}/subscribe.ics?${query}`;
    const https = `https://${host}/subscribe.ics?${query}`;
    // The script changes these, so might not have finished.
    const hrefs = () =>
      page
        .locator("details a[data-other]")
        .evaluateAll((links) => [
          ...new Set(links.map((link) => link.getAttribute("href")!)),
        ]);
    await expect
      .poll(async () => (await hrefs()).sort())
      .toEqual(
        [
          `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
          webcal,
          https,
          ...["outlook.office.com", "outlook.live.com"].map(
            (outlook) =>
              `https://${outlook}/calendar/0/addfromweb?name=${encodeURIComponent(name)}&url=${encodeURIComponent(https)}`,
          ),
        ].sort(),
      );
    await page.getByText("Other", { exact: true }).click();
    await expect(page.getByRole("link", { name: https })).toBeVisible();
    await page.getByText("Other", { exact: true }).click();
    await expect(page.locator("details")).toContainText([`“${name}”`]);
  };
  await check("london=all&restofuk=multiday", "CI London & UK");
  await page.getByLabel("Include rest of UK").uncheck();
  await check("london=all", "CI London");
  await page.getByLabel("Include rest of UK").check();
  await check("london=all&restofuk=multiday", "CI London & UK");
});

test("unticking the box before the page finishes loading works", async ({
  site,
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/assets/subscribe-*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(new URL("/london/subscribe", site.url).href, {
    waitUntil: "commit",
  });
  await page.getByLabel("Include rest of UK").uncheck();
  release();
  await page.getByText("Other", { exact: true }).click();
  await expect(page.locator("a.break-anywhere").last()).toHaveAttribute(
    "href",
    `https://${site.url.host}/subscribe.ics?london=all`,
  );
});

test("every address on the subscribe pages works", async ({ site, page }) => {
  for (const region of regionNames) {
    await open({ site, page }, `/${region}/subscribe`);
    const addresses = await page
      .locator("a.break-anywhere")
      .evaluateAll((links) =>
        links.flatMap((link) => [
          link.getAttribute("href")!,
          link.getAttribute("data-other") ?? [],
        ]),
      );
    for (const address of new Set(addresses.flat())) {
      const { pathname, search } = new URL(address);
      const response = await site.fetch(pathname + search);
      expect(response.status, address).toBe(200);
    }
  }
});

test("unknown pages say so", async ({ site, page }) => {
  await open({ site, page }, "/nowhere");
  await expect(page.getByText("Sorry, this page doesn’t exist.")).toBeVisible();
});

test.describe("abroad", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("today is the date in the UK", async ({ site, page, context }) => {
    // It's still 6pm on 31 December in California.
    await context.clock.setFixedTime("2027-01-01T02:00:00Z");
    await open({ site, page }, "/bristol");
    await expect(page.locator(".fc-toolbar-title")).toHaveText("Jan ’27");
    await expect(page.locator(".fc-day-today")).toHaveAttribute(
      "data-date",
      "2027-01-01",
    );
  });

  test("events show in UK time", async ({ site, page }) => {
    site.feeds.events.set("bristol-manual", [
      // 4pm the previous day in California.
      event("1", "New Year", "20270101T000000Z", "20270101T010000Z"),
    ]);
    await open({ site, page }, "/bristol");
    await expect(page.locator(".fc-toolbar-title")).toHaveText("Dec ’26");
    await expect(
      page.locator('[data-date="2027-01-01"]').getByText("New Year"),
    ).toBeVisible();
  });
});

test("titles wrap onto more lines when there's room", async ({
  site,
  page,
}) => {
  const long = "A long title that needs to wrap onto several lines to be read";
  site.feeds.events.set("bristol-manual", [
    event("1", long, "20261208T190000", "20261208T210000"),
    ...[1, 2, 3, 4, 5, 6, 7].map((i) =>
      event(`busy-${i}`, long, "20261210T190000", "20261210T210000"),
    ),
  ]);
  await open({ site, page }, "/bristol");
  const height = async (day: string) =>
    (await page
      .locator(`[data-date="${day}"] .fc-event`)
      .first()
      .boundingBox())!.height;
  await expect(page.locator(".fc-event")).toHaveCount(8);
  expect(await height("2026-12-08")).toBeGreaterThan(25);
  expect(await height("2026-12-10")).toBeLessThan(25);
});
