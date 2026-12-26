import { test as base } from "@playwright/test";

import { Site } from "../site.ts";

export { expect } from "@playwright/test";

/** Gives each test an empty site, and sets the browser's clock to match. */
export const test = base.extend<{ site: Site }, { sharedSite: Site }>({
  sharedSite: [
    async ({}, use) => {
      const site = new Site();
      await site.start();
      await use(site);
      await site.stop();
    },
    { scope: "worker" },
  ],
  site: async ({ sharedSite, context }, use) => {
    await context.clock.setFixedTime(sharedSite.now);
    // Never load analytics, or the pages that events link to.
    await context.route(
      (url) => url.hostname !== sharedSite.url.hostname,
      (route) => route.fulfill({ body: "Another website" }),
    );
    await use(sharedSite);
    await sharedSite.reset();
  },
});
