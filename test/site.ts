import path from "node:path";

import { createTestHarness } from "wrangler";

import type { RegionEvents } from "../src/api.ts";
import type { FeedName, RegionName } from "../src/config.ts";
import type { Env } from "../src/worker/env.ts";
import type { HistoryRow } from "../src/worker/history.ts";
import { FakeFeeds } from "./fake-feeds.ts";
import type { CalendarStore } from "./worker/index.ts";

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A Wednesday. */
export const START = Date.parse("2026-12-16T12:00:00Z");

// Miniflare frees an object in the Worker when Node no longer needs its own copy.
// If a call to it was still on its way, because the computer is slow, that fails
// with "false == true". So never free them. There are too few to matter.
globalThis.FinalizationRegistry = class {
  register() {}
  unregister() {}
} as unknown as typeof FinalizationRegistry;

// Otherwise it looks up its location on the internet.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";

/** Runs the site locally, with fake feeds and a fake clock. */
export class Site {
  feeds = new FakeFeeds();
  now = START;
  url!: URL;
  #server = createTestHarness({
    workers: [
      {
        configPath: path.join(import.meta.dirname, "worker/wrangler.jsonc"),
        secrets: { ...FakeFeeds.secrets, ADMIN_TOKEN: "test-token" },
      },
    ],
  });

  async start(): Promise<void> {
    this.feeds.install();
    ({ url: this.url } = await this.#server.listen());
    await this.setClock(START);
  }

  async stop(): Promise<void> {
    await this.#server.close();
  }

  /** Goes back to an empty site. */
  async reset(): Promise<void> {
    await this.#server.reset();
    this.feeds = new FakeFeeds();
    await this.start();
  }

  /** Restarts the Durable Object, as deploying does. */
  async restart(): Promise<void> {
    await (await this.store()).restart().catch(() => {});
    await this.finishWork();
  }

  /** Get this again after the object restarts, as the old one won't work. */
  async store(): Promise<DurableObjectStub<CalendarStore>> {
    const env = await this.#server.getWorker<Env>().getEnv();
    return env.STORE.getByName("main") as DurableObjectStub<CalendarStore>;
  }

  async query<T>(sql: string): Promise<T[]> {
    const storage = await this.#server
      .getWorker()
      .getDurableObjectStorage("STORE", { name: "main" });
    return (await storage.exec(sql)) as T[];
  }

  /** Stops each run of the Durable Object after this many steps, if not 0. */
  async stopAfter(steps: number): Promise<void> {
    await (await this.store()).set("steps per run", steps);
  }

  async setClock(time: number): Promise<void> {
    this.now = time;
    await (await this.store()).set("clock", time);
  }

  async advance(milliseconds: number): Promise<void> {
    await this.setClock(this.now + milliseconds);
  }

  fetch(address: string, init?: RequestInit): Promise<Response> {
    return this.#server.fetch(address, init as never) as never;
  }

  /** What a page gets, after asking for a refresh if `location` is given. */
  async events(region: RegionName, location?: string): Promise<RegionEvents> {
    const response = await this.fetch(
      `/events/${region}.json${location ? "?refresh=" : ""}`,
      { headers: { "X-Test-Location": location ?? "LHR" } },
    );
    if (!response.ok) throw new Error(`Status ${response.status}`);
    return response.json() as Promise<RegionEvents>;
  }

  /** Titles and starting times on a region's page. */
  async shown(region: RegionName, location?: string): Promise<string[]> {
    return (await this.events(region, location)).feeds
      .flatMap((feed) => feed.events ?? [])
      .map(({ title, start }) => `${start} ${title}`)
      .sort();
  }

  /** Runs the timer. */
  async tick(): Promise<void> {
    await this.#server.getWorker().scheduled({ cron: "*/5 * * * *" });
  }

  /** Runs whatever the alarm would, until there's nothing left. */
  async finishWork(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      await (await this.store()).runAlarm().catch(() => {});
      const [{ left }] = await this.query<{ left: number }>(
        `SELECT (SELECT count(*) FROM outbox) +
          (SELECT count(*) FROM feeds WHERE next_output IS NOT NULL) +
          NOT EXISTS (SELECT 1 FROM meta
            WHERE key = 'progress' AND value ->> '$.finished'
              AND value ->> '$.version' <> 'old')
          AS left`,
      );
      if (!left) return;
    }
    throw new Error("Work didn't finish");
  }

  async history(feed?: FeedName): Promise<HistoryRow[]> {
    const { HISTORY } = await this.#server.getWorker<Env>().getEnv();
    const { results } = await HISTORY!
      .prepare("SELECT * FROM history WHERE feed = coalesce(?, feed)")
      .bind(feed ?? null)
      .all();
    return results as never;
  }

  async database(): Promise<D1Database> {
    return (await this.#server.getWorker<Env>().getEnv()).HISTORY!;
  }

  async subscribe(query: string, init?: RequestInit): Promise<Response> {
    return this.fetch(`/subscribe.ics?${query}`, init);
  }
}
