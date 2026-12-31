import { defineConfig, devices } from "@playwright/test";

const london = { locale: "en-GB", timezoneId: "Europe/London" };

export default defineConfig({
  testDir: "test/browser",
  // Each worker runs its own copy of the site.
  workers: 2,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], ...london },
    },
    { name: "mobile", use: { ...devices["Pixel 7"], ...london } },
  ],
});
