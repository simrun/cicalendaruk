// Used by several tests.
import assert from "node:assert/strict";
import { after, afterEach, before } from "node:test";

import { feedNames } from "../src/config.ts";
import { event, type FakeEvent } from "./fake-feeds.ts";
import { MINUTE, Site } from "./site.ts";

/** Starts an empty site for each test in this file. */
export function useSite(): Site {
  const site = new Site();
  before(() => site.start());
  afterEach(() => site.reset());
  after(() => site.stop());
  return site;
}

export const jam = event(
  "jam@google.com",
  "Jam",
  "20261218T190000Z",
  "20261218T210000Z",
  "DESCRIPTION:https://example.com/jam",
);
export const intensive = event(
  "i@google.com",
  "Intensive",
  "20270101",
  "20270104",
);

/** Puts at least one event in every feed. */
export function fillFeeds(site: Site): void {
  for (const name of feedNames) {
    site.feeds.events.set(name, [
      event(
        `${name}@example`,
        `Event from ${name}`,
        "20261219T190000",
        "20261219T210000",
      ),
    ]);
  }
}

/** Runs the timer until it has refreshed every feed. */
export async function refreshAll(site: Site): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await site.tick();
    await site.advance(5 * MINUTE);
  }
}

export function many(count: number, title = "Class"): FakeEvent[] {
  return Array.from({ length: count }, (_, i) =>
    event(
      `${title}-${i}@google.com`,
      `${title} ${i}`,
      `202701${String((i % 28) + 1).padStart(2, "0")}T190000`,
      `202701${String((i % 28) + 1).padStart(2, "0")}T210000`,
    ),
  );
}

export async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(condition());
}
