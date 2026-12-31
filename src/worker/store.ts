import { DurableObject } from "cloudflare:workers";

import {
  feedNames,
  feeds,
  feedsIn,
  isUnfinishedCopy,
  regionConfig,
  regionNames,
  type CalendarEvent,
  type FeedName,
  type RegionName,
  type CalendarFile,
} from "../config.ts";
import type { RegionEvents } from "../api.ts";
import { describeSite } from "./alerts.ts";
import { compareCopies, findCopies, parseId } from "./bookwhen.ts";
import type { Env } from "./env.ts";
import {
  appendHistory,
  createHistory,
  groupByEvent,
  readHistory,
  type Change,
  type HistoryRow,
} from "./history.ts";
import {
  CALENDAR_FOOTER,
  calendarHeader,
  isCompleteCalendar,
  processEvent,
  splitCalendar,
} from "./ics.ts";
import { upgrades } from "./upgrades.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Don't refresh a feed more often than this, whoever asks. */
const MIN_INTERVAL = 10 * SECOND;
/**
 * Each feed also has a "token bucket", so that someone who keeps refreshing
 * can't send its website endless requests, or use up our daily limits. Each
 * refresh takes a token. It starts with this many, and gets one back after each
 * TOKEN_INTERVAL. So a feed that's at least that old always has one, and this
 * never limits the timer.
 */
const MAX_TOKENS = 20;
const TOKEN_INTERVAL = MINUTE;
/** After this long, the Worker gives up fetching a feed. */
export const FETCH_TIMEOUT = 10 * SECOND;
/** How long to avoid using a location for a feed after it fails. */
const BLOCKED_FOR = 15 * MINUTE;
/**
 * If a Bookwhen event vanishes without moving, treat it as expired if its last
 * date started longer ago than this, or as removed by the organiser if not. Bookwhen drops
 * events after 3 months, but doesn't document that, so leave plenty of margin in
 * case it changes. Showing an event that was removed long after it happened
 * does less harm than losing part of our history.
 */
const EXPIRES_AFTER = 30 * DAY;
/**
 * If saving a feed fails this many times without getting anywhere, leave it for
 * BLOCKED_FOR, in case something in it always fails.
 */
const MAX_FAILED_SAVES = 3;
/** If a feed is still empty after this long, it's probably deliberate. */
const TRUST_EMPTY_AFTER = 7 * DAY;
/** Email if this many events vanish at once. */
const MANY_EVENTS = 20;
/** How far ahead to show repeating events. */
const HORIZON = 396 * DAY; // 13 months

// Workers on the free plan get 10 ms of CPU time per request. Durable Objects
// have been given far more, but we don't rely on that, so work is done in steps
// that should each take a few ms, saving after each one. If Cloudflare stops us
// partway, an alarm continues from the last step that was saved. The clock
// doesn't advance while code is running, so we count steps instead of time.
const CHANGES_PER_STEP = 10;
const EVENTS_PER_STEP = 25;
const STEPS_PER_RUN = 40;

/** During an import, wait this long for more before rebuilding any outputs. */
const IMPORT_PAUSE = 5 * SECOND;

/**
 * The most text to store in each row, in UTF-16 code units, like .length. Rows
 * can't exceed 2 MB, and each code unit takes up to 3 bytes as UTF-8. (Code
 * points outside the BMP take 4, but they're 2 code units.)
 */
const MAX_CHUNK = 600_000;
/** In bytes. In 2026 the largest feed was 242 KB. */
const MAX_NEW_TEXT = 1_800_000;

type State = "live" | "past";
type Format = "json" | "ics";

type FeedRow = {
  name: FeedName;
  /** When we last got a complete copy, or null if we never have. */
  checked_at: number | null;
  /** The same, but for the events that we send, which take time to prepare. */
  shown_at: number | null;
  /** When it will have MAX_TOKENS again, or a time in the past if it does. */
  tokens_full_at: number;
  /** Which of its outputs to build next, or null if they're up to date. */
  next_output: number | null;
  created_at: number;
  empty_since: number | null;
  /** 1 while saving changes, so that nobody sees half of them. */
  saving: number;
  /**
   * While `saving`, the text that the changes came from, and when that was
   * fetched. If we're stopped, we can finish without fetching it again. Null if
   * it's too large to keep.
   */
  new_text: string | null;
  new_text_at: number | null;
  /** How often saving has failed since it last got anywhere, and when. */
  failed_saves: number;
  failed_at: number | null;
  time_zones: string;
};

type EventRow = {
  feed: FeedName;
  uid: string;
  ics: string;
  changed_at: number;
  state: State;
};

type Output = { region: RegionName; feed: FeedName; format: Format };

const allOutputs: Output[] = regionNames.flatMap((region) =>
  regionConfig[region].feeds.flatMap(({ feed }) =>
    (["json", "ics"] as const).map((format) => ({ region, feed, format })),
  ),
);

/**
 * How far we've got with processing everything again after a deployment. It's
 * only unfinished if that's happening now, or was stopped partway.
 */
type Progress = {
  version: string;
  finished: boolean;
  /** The last event that was done. Only saved after being stopped. */
  after?: EventKey;
};
type EventKey = { feed: string; uid: string };

/** An event's columns that are worked out from its text. */
type Processed = {
  json: string;
  subscription_ics: string;
  hidden_in: string;
  last_start: number;
  continues: number;
};

/**
 * Holds every event, and decides what to refresh and when. There is only one,
 * so nothing can conflict. It never fetches feeds, because it's in one place
 * and Google sometimes blocks the addresses that a location uses. Workers near
 * each visitor do that, and pass it the text.
 */
export class CalendarStore extends DurableObject<Env> {
  #sql = this.ctx.storage.sql;
  /** Makes jobs that wait for storage run one at a time. */
  #lastJob: Promise<unknown> = Promise.resolve();
  #historyReady = false;
  /**
   * When we last asked a Worker to fetch each feed. This isn't saved, since it
   * only matters for a few seconds. Losing it might cause an extra fetch.
   */
  #attemptedAt = new Map<FeedName, number>();
  /** Whether an alarm has started, but is waiting for another job. */
  #alarmIsWaiting = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#upgradeDatabase();
    for (const name of feedNames) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO feeds (name, created_at) VALUES (?, ?)",
        name,
        this.now(),
      );
    }
    this.#startVersion();
  }

  #upgradeDatabase(): void {
    this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)",
    );
    const done = Number(this.#getMeta("upgrades") ?? 0);
    upgrades.slice(done).forEach((sql, i) =>
      this.ctx.storage.transactionSync(() => {
        this.#sql.exec(sql);
        this.#setMeta("upgrades", String(done + i + 1));
      }),
    );
  }

  // Tests override these.
  protected now(): number {
    return Date.now();
  }
  protected async onStepSaved(): Promise<void> {}
  protected canSendEmail(): boolean {
    const { EMAIL, ALERTS_FROM, ALERTS_TO } = this.env;
    return Boolean(EMAIL && ALERTS_FROM && ALERTS_TO);
  }
  protected async sendEmail(subject: string, text: string): Promise<void> {
    const { EMAIL, ALERTS_FROM, ALERTS_TO, SITE } = this.env;
    await EMAIL!.send({
      from: { email: ALERTS_FROM!, name: "CI Calendar UK" },
      to: ALERTS_TO!.split(",").map((address) => address.trim()),
      ...describeSite(SITE, subject, text),
    });
  }

  // ---------------------------------------------------------------------------
  // Reading

  /** Events for a region's page, as JSON. See RegionEvents. */
  getRegionEvents(region: RegionName, knownVersion?: string): Uint8Array {
    const parts = regionConfig[region].feeds.map(({ feed }) => ({
      feed,
      ...this.#output(region, feed, "json"),
    }));
    const version = parts.map((part) => part.hash).join("-");
    const entries = parts.map(({ feed, body }) => {
      const { label, color, ...rest } = feeds[feed];
      const checked = this.#feed(feed).shown_at;
      const details: RegionEvents["feeds"][number] = {
        name: feed,
        label,
        color,
        ...("textColor" in rest && { textColor: rest.textColor }),
        checked:
          body === undefined || !checked
            ? null
            : new Date(checked).toISOString(),
      };
      const json = JSON.stringify(details);
      if (version === knownVersion) return json;
      return `${json.slice(0, -1)},"events":[${body ?? ""}]}`;
    });
    const now = new Date(this.now()).toISOString();
    return encode(
      `{"version":"${version}","now":"${now}","feeds":[${entries.join()}]}`,
    );
  }

  /**
   * Returns null if we've never had a copy of one of the feeds. Never leave a
   * feed out, since calendar apps would think that its events were deleted.
   */
  getCalendarFile(
    file: CalendarFile,
  ): { body: Uint8Array; etag: string } | null {
    const { region, calendarName } = file;
    const bodies: string[] = [];
    const hashes: string[] = [];
    const timeZones: Record<string, string> = {};
    for (const feed of feedsIn(file)) {
      const { body, hash } = this.#output(region, feed, "ics");
      if (body === undefined) return null;
      bodies.push(body);
      hashes.push(hash);
      Object.assign(timeZones, JSON.parse(this.#feed(feed).time_zones));
    }
    const text = bodies.join("");
    const used = Object.keys(timeZones)
      .sort()
      .filter((id) => text.includes(`TZID=${id}`))
      .map((id) => timeZones[id]);
    return {
      body: encode(calendarHeader(calendarName, used) + text + CALENDAR_FOOTER),
      etag: hashes.join("-"),
    };
  }

  #output(
    region: RegionName,
    feed: FeedName,
    format: Format,
  ): { body?: string; hash: string } {
    const rows = this.#sql
      .exec<{ state: State; body: string; hash: string }>(
        `SELECT state, body, hash FROM outputs
          WHERE region = ? AND feed = ? AND format = ? ORDER BY state, chunk`,
        region,
        feed,
        format,
      )
      .toArray();
    // Importing past events isn't enough. We need a copy of the feed itself.
    const ready =
      this.#feed(feed).checked_at !== null &&
      (["live", "past"] as const).every((state) =>
        rows.some((row) => row.state === state),
      );
    if (!ready) return { hash: "0" };
    const bodies = rows.map((row) => row.body).filter(Boolean);
    return {
      body: bodies.join(format === "json" ? "," : ""),
      hash: rows.map((row) => row.hash).join(""),
    };
  }

  #feed(name: FeedName): FeedRow {
    return this.#sql
      .exec<FeedRow>("SELECT * FROM feeds WHERE name = ?", name)
      .one();
  }

  // ---------------------------------------------------------------------------
  // Refreshing

  /**
   * Chooses which feeds the caller should fetch, most out of date first. It
   * must then call either `save` or `fetchFailed` for each.
   *
   * @param location Where the caller is, such as "LHR".
   * @param maxAge Only choose feeds that we last got longer ago than this.
   */
  chooseFeeds(
    candidates: FeedName[],
    location: string,
    maxAge: number,
    limit = Infinity,
  ): { chosen: FeedName[]; startedAt: number } {
    const now = this.now();
    const chosen = this.#sql
      .exec<{ name: FeedName }>(
        `SELECT name FROM feeds
          WHERE name IN (SELECT value FROM json_each(?))
            AND (checked_at IS NULL OR checked_at <= ?)
            AND tokens_full_at <= ?
            AND name NOT IN
              (SELECT feed FROM failures WHERE location = ? AND until > ?)
            AND NOT (failed_saves >= ? AND failed_at > ?)
          ORDER BY checked_at`,
        JSON.stringify(candidates),
        now - maxAge,
        now + (MAX_TOKENS - 1) * TOKEN_INTERVAL,
        location,
        now,
        MAX_FAILED_SAVES,
        now - BLOCKED_FOR,
      )
      .toArray()
      .map(({ name }) => name)
      .filter((name) => this.#lastAttempt(name) <= now - MIN_INTERVAL)
      .slice(0, limit);
    for (const name of chosen) this.#attemptedAt.set(name, now);
    return { chosen, startedAt: now };
  }

  /**
   * Whether any of these feeds is being fetched, or has changes that we're still
   * preparing to send.
   */
  isRefreshing(candidates: FeedName[]): boolean {
    return candidates.some((name) => {
      const attemptedAt = this.#lastAttempt(name);
      return (
        attemptedAt > this.now() - FETCH_TIMEOUT &&
        attemptedAt > (this.#feed(name).shown_at ?? 0)
      );
    });
  }

  #lastAttempt(feed: FeedName): number {
    return this.#attemptedAt.get(feed) ?? 0;
  }

  /**
   * For when the feed's website refused, or didn't send a calendar. Lets another
   * location try straight away.
   */
  fetchFailed(feed: FeedName, location: string): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO failures (location, feed, until) VALUES (?, ?, ?)",
      location,
      feed,
      this.now() + BLOCKED_FOR,
    );
    this.#attemptedAt.delete(feed);
  }

  /**
   * For when we got the feed, but failed or were stopped while saving it. That's
   * not the location's fault, so anyone can try again straight away.
   */
  saveFailed(feed: FeedName): void {
    this.#countFailedSave(feed);
    this.#attemptedAt.delete(feed);
  }

  #countFailedSave(feed: FeedName): void {
    this.#sql.exec(
      `UPDATE feeds SET failed_saves = failed_saves + 1, failed_at = ?
        WHERE name = ?`,
      this.now(),
      feed,
    );
  }

  /**
   * Saves a calendar that the caller fetched. Returns false if it isn't a
   * complete one. Google sometimes returns a CAPTCHA page instead, even with a
   * success status, when it blocks Cloudflare's shared IP addresses.
   *
   * @param startedAt From chooseFeeds. Changes made after this might be missing.
   */
  async save(
    feed: FeedName,
    body: ReadableStream<Uint8Array>,
    location: string,
    startedAt: number,
  ): Promise<boolean> {
    // The connection can fail or time out partway.
    const text = await new Response(body).text().catch(() => "");
    if (!isCompleteCalendar(text)) {
      console.error({
        message: "Didn't get a complete calendar",
        feed,
        location,
        characters: text.length,
      });
      return false;
    }
    await this.#oneAtATime(async () => {
      // Don't let a slow fetch undo a more recent one, even if that's half saved.
      const { checked_at, new_text_at } = this.#feed(feed);
      if (startedAt < Math.max(checked_at ?? 0, new_text_at ?? 0)) return;
      const hasWork = await this.#saveChanges(feed, text, startedAt);
      // If nothing changed, an alarm is already set for any other work, unless
      // we've just been deployed.
      const isNew = this.#progress()?.version !== this.env.VERSION.id;
      if (hasWork || isNew) await this.#work();
    });
    return true;
  }

  /** Finishes saving changes, after we were stopped partway. */
  async #resumeSaving({ name, new_text, new_text_at }: FeedRow): Promise<void> {
    // Count it first, in case it stops us again. Saving anything resets this.
    this.#countFailedSave(name);
    await this.ctx.storage.sync();
    try {
      await this.#saveChanges(name, new_text!, new_text_at!);
    } catch (error) {
      console.error("Couldn't finish saving", name, error);
    }
  }

  /**
   * Returns false if the feed was the same as last time.
   * @param startedAt When it was fetched, even if that was a while ago.
   */
  async #saveChanges(
    feed: FeedName,
    text: string,
    startedAt: number,
  ): Promise<boolean> {
    // All of its changes get this time, even if we're stopped partway.
    const now = startedAt;
    const { events, timeZones } = splitCalendar(text);
    const previous = this.#feed(feed);
    const newHash = await hash([...events.values()].sort().join(""));
    // Carry on if there's something left to do: finishing what was stopped
    // partway, or hiding the events of a feed that has been empty for a while.
    if (
      this.#getMeta(`hash:${feed}`) === newHash &&
      !previous.saving &&
      previous.next_output === null &&
      previous.empty_since === null
    ) {
      this.#finishSaving(feed, startedAt, null, timeZones, false);
      console.log({ message: "Feed hasn't changed", feed });
      return false;
    }

    const added: string[] = [];
    const changed: string[] = [];
    const missing = new Map<string, { late: boolean; early: boolean }>();
    const known = new Map<string, { late: boolean }>();
    for (const row of this.#sql.exec<{
      uid: string;
      ics: string;
      late: number;
      early: number;
    }>(
      "SELECT uid, ics, late, early FROM events WHERE feed = ? AND state = 'live'",
      feed,
    )) {
      known.set(row.uid, { late: !!row.late });
      const ics = events.get(row.uid);
      if (ics === undefined) {
        missing.set(row.uid, { late: !!row.late, early: !!row.early });
      } else if (ics !== row.ics) changed.push(row.uid);
    }
    for (const uid of events.keys()) if (!known.has(uid)) added.push(uid);

    // Expired events that are back.
    const returned = new Set(
      this.#sql
        .exec<{ uid: string }>(
          `SELECT uid FROM events WHERE feed = ? AND state = 'past'
            AND uid IN (SELECT value FROM json_each(?))`,
          feed,
          JSON.stringify(added),
        )
        .toArray()
        .map(({ uid }) => uid),
    );

    let expired: string[] = [];
    let removed: string[] = [];
    let late = new Set<string>();
    // Removing these doesn't lose anything that visitors could see.
    const superseded = new Set<string>();
    if (feeds[feed].source === "bookwhen") {
      const comparison = compareCopies({
        vanished: missing,
        endOf: (uid) =>
          this.#read(feed, this.#ics(feed, uid))?.end.valueOf() ?? Infinity,
        added: added.filter((uid) => !returned.has(uid)),
        others: [...known.keys()],
        isCopy: (uid) =>
          known.get(uid)?.late ||
          // It might have been renamed since the last refresh.
          [events.get(uid), known.has(uid) && this.#ics(feed, uid)].some(
            (ics) =>
              ics && isUnfinishedCopy(feed, this.#read(feed, ics)?.title ?? ""),
          ),
        previousCopyAt: previous.checked_at,
        copyAt: startedAt,
      });
      late = comparison.late;
      for (const uid of comparison.replaced) superseded.add(uid);
      for (const uid of missing.keys()) {
        const happened =
          comparison.reused.has(uid) ||
          this.#lastStart(feed, uid) < now - EXPIRES_AFTER;
        if (happened && !superseded.has(uid)) expired.push(uid);
        else removed.push(uid);
      }
      // Copies don't expire. This has to be after deciding what's left.
      const gone = new Set(removed);
      const missingLate = [...missing.keys()].filter(
        (uid) => missing.get(uid)!.late,
      );
      const copies = missingLate.length
        ? findCopies(missingLate, [
            ...this.#originals(feed).filter((uid) => !gone.has(uid)),
            ...added.filter((uid) => !returned.has(uid) && !late.has(uid)),
          ])
        : new Set<string>();
      for (const uid of copies) superseded.add(uid);
      removed.push(...expired.filter((uid) => copies.has(uid)));
      expired = expired.filter((uid) => !copies.has(uid));
    } else {
      removed = [...missing.keys()];
    }
    const lost = removed.filter((uid) => !superseded.has(uid));

    // An empty feed is more likely to be broken than for every event to have
    // been cancelled, so keep showing them for a while.
    let emptySince: number | null = null;
    if (events.size === 0 && lost.length > 0) {
      emptySince = previous.empty_since ?? now;
      this.#raise(
        `empty:${feed}`,
        `Every event vanished from ${feed}`,
        `The ${feed} feed no longer has any events. That's probably a fault, so the site is still showing the ${lost.length} it had. If the feed is still empty after 7 days, the site will hide them.`,
      );
      if (now - emptySince < TRUST_EMPTY_AFTER) {
        removed = removed.filter((uid) => superseded.has(uid));
      }
    } else {
      this.#resolve(`empty:${feed}`);
      if (lost.length >= MANY_EVENTS) {
        this.#raise(
          `vanished:${feed}:${new Date(now).toISOString()}`,
          `${lost.length} events vanished from ${feed}`,
          `${lost.length} events disappeared at once from the ${feed} feed, so the site has hidden them. If that was a mistake, they'll reappear once the organiser puts them back. Their details are still in the history database.`,
        );
      }
    }

    const changes = [
      ...added.map(
        (uid) => [uid, late.has(uid) ? "added late" : "added"] as const,
      ),
      ...changed.map((uid) => [uid, "changed"] as const),
      ...expired.map((uid) => [uid, "expired"] as const),
      ...removed.map((uid) => [uid, "removed"] as const),
    ];
    if (
      changes.length > CHANGES_PER_STEP &&
      previous.new_text_at !== startedAt
    ) {
      const canKeep = encode(text).length <= MAX_NEW_TEXT;
      this.#sql.exec(
        `UPDATE feeds SET saving = 1, new_text = ?, new_text_at = ?
          WHERE name = ?`,
        canKeep ? text : null,
        canKeep ? startedAt : null,
        feed,
      );
      await this.#setAlarm(Date.now() + 30 * SECOND);
    }
    // Save both versions of an event that moved together. Otherwise, if we were
    // stopped between them, we couldn't tell that it had moved.
    const groups = Map.groupBy(changes, ([uid]) => parseId(uid)?.series ?? uid);
    let step: typeof changes = [];
    let left = changes.length;
    for (const group of groups.values()) {
      step.push(...group);
      left -= group.length;
      if (step.length < CHANGES_PER_STEP && left > 0) continue;
      const current = step;
      this.ctx.storage.transactionSync(() => {
        for (const [uid, change] of current) {
          this.#apply(feed, uid, change, events.get(uid) ?? null, now);
        }
        this.#sql.exec(
          "UPDATE feeds SET failed_saves = 0 WHERE name = ? AND failed_saves > 0",
          feed,
        );
      });
      step = [];
      // If we're stopped after this, the next refresh finds the other changes.
      if (left > 0) await this.#stepSaved();
    }
    const hasChanged =
      changes.length > 0 || previous.checked_at === null || previous.saving;
    this.#finishSaving(
      feed,
      startedAt,
      emptySince,
      timeZones,
      Boolean(hasChanged),
    );
    // So that we can see if nothing changes, without reading every event.
    this.#setMeta(`hash:${feed}`, newHash);
    console.log({
      message: "Saved feed",
      feed,
      events: events.size,
      added: added.length,
      changed: changed.length,
      expired: expired.length,
      removed: removed.length,
    });
    return true;
  }

  /** Records that we have a complete copy of the feed. */
  #finishSaving(
    feed: FeedName,
    startedAt: number,
    emptySince: number | null,
    timeZones: Record<string, string>,
    hasChanged: boolean,
  ): void {
    this.#sql.exec(
      `UPDATE feeds SET checked_at = ?1, empty_since = ?2, saving = 0,
        new_text = NULL, new_text_at = NULL, failed_saves = 0,
        time_zones = ?3,
        shown_at = iif(?4 OR next_output IS NOT NULL, shown_at, ?1),
        next_output = iif(?4, 0, next_output),
        tokens_full_at = max(tokens_full_at, ?1) + ?5
        WHERE name = ?6`,
      startedAt,
      emptySince,
      // Keep old ones, for events that we still have but the feed doesn't.
      JSON.stringify({
        ...JSON.parse(this.#feed(feed).time_zones),
        ...timeZones,
      }),
      Number(hasChanged),
      TOKEN_INTERVAL,
      feed,
    );
    this.#resolve(`stale:${feed}`);
  }

  #apply(
    feed: FeedName,
    uid: string,
    change: Change,
    ics: string | null,
    now: number,
  ): void {
    this.#forgetHash(feed);
    if (change === "removed") {
      this.#sql.exec(
        "DELETE FROM events WHERE feed = ? AND uid = ?",
        feed,
        uid,
      );
    } else if (change === "expired") {
      this.#sql.exec(
        "UPDATE events SET state = 'past' WHERE feed = ? AND uid = ?",
        feed,
        uid,
      );
    } else {
      const start = parseId(uid)?.start ?? 0;
      this.#putEvent({
        feed,
        uid,
        ics: ics!,
        changedAt: now,
        state: change === "imported" ? "past" : "live",
        late: change === "added late",
        early: change === "added" && now < start,
      });
    }
    this.#addToOutbox({
      id: crypto.randomUUID(),
      at: new Date(now).toISOString(),
      feed,
      uid,
      change,
      ics,
    });
  }

  /** The next refresh has to compare every event, as some of ours changed. */
  #forgetHash(feed: FeedName): void {
    this.#sql.exec("DELETE FROM meta WHERE key = ?", `hash:${feed}`);
  }

  /** Doesn't change whether an event that we already have is late or early. */
  #putEvent(event: {
    feed: FeedName;
    uid: string;
    ics: string;
    changedAt: number;
    state: State;
    late: boolean;
    early: boolean;
  }): void {
    const { feed, uid, ics, changedAt, state, late, early } = event;
    this.#forgetHash(feed);
    const processed = this.#process(feed, uid, ics, changedAt);
    this.#sql.exec(
      `INSERT INTO events (feed, uid, ics, changed_at, state, late, early,
          json, subscription_ics, hidden_in, last_start, continues)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET ics = excluded.ics,
          changed_at = excluded.changed_at, state = excluded.state,
          -- If it can't be read, carry on showing the previous version.
          json = coalesce(excluded.json, json),
          subscription_ics =
            coalesce(excluded.subscription_ics, subscription_ics),
          hidden_in = coalesce(excluded.hidden_in, hidden_in),
          last_start = coalesce(excluded.last_start, last_start),
          continues = coalesce(excluded.continues, continues)`,
      feed,
      uid,
      ics,
      changedAt,
      state,
      Number(late),
      Number(early),
      processed?.json ?? null,
      processed?.subscription_ics ?? null,
      processed?.hidden_in ?? null,
      processed?.last_start ?? null,
      processed?.continues ?? null,
    );
  }

  #addToOutbox({ id, at, feed, uid, change, ics }: HistoryRow): void {
    if (this.env.SITE === "preview") return;
    this.#sql.exec(
      `INSERT INTO outbox (id, at, feed, uid, change, ics)
        VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      at,
      feed,
      uid,
      change,
      ics,
    );
  }

  /** Events that a late one could be a copy of, including expired ones. */
  #originals(feed: FeedName): string[] {
    return this.#sql
      .exec<{ uid: string; hidden_in: string | null }>(
        "SELECT uid, hidden_in FROM events WHERE feed = ? AND NOT late",
        feed,
      )
      .toArray()
      .filter(
        // Unfinished copies are hidden everywhere, so they don't count.
        ({ hidden_in }) =>
          JSON.parse(hidden_in ?? "[]").length < regionNames.length,
      )
      .map(({ uid }) => uid);
  }

  /** When an event's last date starts, or Infinity if it can't be read. */
  #lastStart(feed: FeedName, uid: string): number {
    return (
      this.#sql
        .exec<{ last_start: number | null }>(
          "SELECT last_start FROM events WHERE feed = ? AND uid = ?",
          feed,
          uid,
        )
        .one().last_start ?? Infinity
    );
  }

  #ics(feed: FeedName, uid: string): string {
    return this.#sql
      .exec<{ ics: string }>(
        "SELECT ics FROM events WHERE feed = ? AND uid = ?",
        feed,
        uid,
      )
      .one().ics;
  }

  /** Returns undefined if it can't be read. */
  #read(feed: FeedName, ics: string): CalendarEvent | undefined {
    try {
      return processEvent(ics, feed, 0, this.#horizon()).event;
    } catch {
      return undefined;
    }
  }

  /**
   * Adds past events that have already left their feed, skipping any we have.
   * Returns how many it added.
   */
  importPast(
    rows: { feed: FeedName; uid: string; ics: string }[],
  ): Promise<number> {
    return this.#oneAtATime(async () => {
      let added = 0;
      this.ctx.storage.transactionSync(() => {
        for (const { feed, uid, ics } of rows) {
          const { exists } = this.#sql
            .exec<{ exists: number }>(
              `SELECT EXISTS (SELECT 1 FROM events
                WHERE feed = ? AND uid = ?) AS "exists"`,
              feed,
              uid,
            )
            .one();
          if (exists) continue;
          this.#apply(feed, uid, "imported", ics, this.now());
          // A live event might now be hidden for being a copy of it.
          this.#outputsChanged(feed);
          added++;
        }
      });
      await this.#workAfterImport();
      return added;
    });
  }

  /**
   * Removes events that were imported by mistake. Leaves any that came from
   * their feed. Returns how many it removed.
   */
  removeImported(events: { feed: FeedName; uid: string }[]): Promise<number> {
    return this.#oneAtATime(async () => {
      const groups = groupByEvent(await this.#ownHistory(events));
      let removed = 0;
      this.ctx.storage.transactionSync(() => {
        for (const group of groups) {
          const { feed, uid, change } = group.at(-1)!;
          if (change !== "imported") continue;
          this.#apply(feed as FeedName, uid, "removed", null, this.now());
          this.#outputsChanged(feed as FeedName);
          removed++;
        }
      });
      await this.#workAfterImport();
      return removed;
    });
  }

  /**
   * Restores events from a history, which can be another site's. Include every
   * row about each event. If we already have an event, ours is probably newer,
   * so it stays. Returns how many it restored.
   *
   * It also copies the rows to our own history, except for any it has.
   */
  restore(rows: HistoryRow[]): Promise<number> {
    return this.#oneAtATime(async () => {
      // Organisers might have changed or removed some of them since then.
      const ours = await this.#ownHistory(
        groupByEvent(rows).map(([{ feed, uid }]) => ({ feed, uid })),
      );
      const known = new Set(ours.map(({ id }) => id));
      const newRows = rows.filter(({ id }) => !known.has(id));

      let restored = 0;
      this.ctx.storage.transactionSync(() => {
        for (const group of groupByEvent([...ours, ...newRows])) {
          if (this.#restoreEvent(group)) restored++;
        }
        for (const row of newRows) this.#addToOutbox(row);
      });
      await this.#workAfterImport();
      return restored;
    });
  }

  /** Our own history of the events in these rows, saved or not. */
  async #ownHistory(
    events: { feed: string; uid: string }[],
  ): Promise<HistoryRow[]> {
    const waiting = events.flatMap(({ feed, uid }) =>
      this.#sql
        .exec<HistoryRow>(
          `SELECT id, at, feed, uid, change, ics FROM outbox
            WHERE feed = ? AND uid = ? ORDER BY sequence`,
          feed,
          uid,
        )
        .toArray(),
    );
    if (!this.env.HISTORY || !events.length) return waiting;
    await createHistory(this.env.HISTORY);
    return [...(await readHistory(this.env.HISTORY, events)), ...waiting];
  }

  #restoreEvent(rows: HistoryRow[]): boolean {
    const last = rows.at(-1)!;
    // Find when it last changed. Two sites can both have recorded the same
    // text, so use the first. Rows about removing or expiring have no text, and
    // nor do any that were erased for being personal.
    let source: HistoryRow | undefined;
    let isNew = true;
    for (const row of rows) {
      if (row.ics && (isNew || row.ics !== source?.ics)) source = row;
      isNew = !row.ics;
    }
    if (last.change === "removed" || !source) return false;
    const feed = last.feed as FeedName;
    const changedAt = Date.parse(source.at);

    const [ours] = this.#sql
      .exec<EventRow & { late: number; early: number }>(
        "SELECT * FROM events WHERE feed = ? AND uid = ?",
        feed,
        last.uid,
      )
      .toArray();
    const { late, early } = whenAdded(rows);
    if (ours && (!!ours.late !== late || !!ours.early !== early)) {
      this.#sql.exec(
        "UPDATE events SET late = ?, early = ? WHERE feed = ? AND uid = ?",
        Number(late),
        Number(early),
        feed,
        last.uid,
      );
      this.#outputsChanged(feed);
    }
    // If it's the same, only the time that it last changed needs restoring.
    const isSame = ours?.ics === source.ics && changedAt < ours.changed_at;
    if (ours && !isSame) return false;

    const isPast = last.change === "expired" || last.change === "imported";
    this.#putEvent({
      feed,
      uid: last.uid,
      ics: source.ics!,
      changedAt,
      state: ours?.state ?? (isPast ? "past" : "live"),
      late,
      early,
    });
    this.#outputsChanged(feed);
    return !ours;
  }

  // ---------------------------------------------------------------------------
  // Processing

  #horizon(): number {
    return this.now() + HORIZON;
  }

  /**
   * Prepares for the regions and feeds changing. The rest of what's needed after
   * a deployment is in #processEverything.
   */
  #startVersion(): void {
    if (this.#progress()?.version === this.env.VERSION.id) return;
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        `DELETE FROM outputs WHERE region || ' ' || feed NOT IN
          (SELECT value FROM json_each(?))`,
        JSON.stringify(
          allOutputs.map(({ region, feed }) => `${region} ${feed}`),
        ),
      );
      this.#sql.exec("UPDATE feeds SET next_output = 0 WHERE next_output > 0");
      // A new region can't be shown until it has these.
      for (const { region, feed, format } of allOutputs) {
        const isMissing = this.#output(region, feed, format).body === undefined;
        if (isMissing && this.#feed(feed).checked_at !== null) {
          this.#outputsChanged(feed);
        }
      }
    });
  }

  #progress(): Progress | undefined {
    const progress = this.#getMeta("progress");
    return progress ? (JSON.parse(progress) as Progress) : undefined;
  }

  #setProgress(finished: boolean, after?: EventKey): void {
    const version = this.env.VERSION.id;
    const progress: Progress = { version, finished, after };
    this.#setMeta("progress", JSON.stringify(progress));
  }

  /**
   * Processes every event and output again after each deployment, in case the
   * code, the filters or the regions changed. It only writes results that are
   * different, and when it starts and finishes, because every site in the account
   * shares a daily limit on rows written.
   *
   * If Cloudflare stops this partway, #nextStep starts again more carefully.
   */
  async #processEverything(): Promise<void> {
    this.#setProgress(false);
    await this.ctx.storage.sync();
    for (let after: EventKey | undefined = { feed: "", uid: "" }; after;) {
      after = this.#processMoreAgain(after);
      await this.#stepSaved();
    }
    for (const output of allOutputs) {
      const { checked_at, saving } = this.#feed(output.feed);
      // If only half of its changes are saved, this happens once they all are.
      if (checked_at === null || saving) continue;
      await this.#buildOutput(output);
      await this.#stepSaved();
    }
    this.#setProgress(true);
  }

  /** Rebuilds a feed's outputs. This only writes any that are different. */
  #outputsChanged(feed: FeedName): void {
    this.#sql.exec(
      "UPDATE feeds SET next_output = 0 WHERE name = ? AND next_output IS NOT 0",
      feed,
    );
  }

  /** Does any outstanding work, one saved step at a time. */
  async #work(): Promise<void> {
    if (this.#nextStep()) {
      // In case we're stopped partway.
      await this.#setAlarm(Date.now() + 30 * SECOND);
      if (this.#progress()?.version !== this.env.VERSION.id) {
        await this.#processEverything();
      }
      for (let i = 0; i < STEPS_PER_RUN; i++) {
        const step = this.#nextStep();
        if (!step) break;
        await step();
        await this.#stepSaved();
      }
    }
    await this.#scheduleAlarm();
  }

  /** Imports come in many small requests, so only rebuild outputs at the end. */
  async #workAfterImport(): Promise<void> {
    await this.#setAlarm(Date.now() + IMPORT_PAUSE);
  }

  async #stepSaved(): Promise<void> {
    // Without this, writes would be saved together at the end.
    await this.ctx.storage.sync();
    await this.onStepSaved();
  }

  #nextStep(): (() => void | Promise<void>) | undefined {
    const progress = this.#progress();
    if (progress?.version !== this.env.VERSION.id) {
      return () => this.#processEverything();
    }
    if (!progress.finished) {
      // It was stopped, so save how far we get each time, however little that is.
      const after = progress.after ?? { feed: "", uid: "" };
      return () =>
        this.ctx.storage.transactionSync(() => {
          const last = this.#processMoreAgain(after);
          this.#setProgress(!last, last);
          if (!last) this.#allOutputsChanged();
        });
    }

    const [unsaved] = this.#sql
      .exec<FeedRow>(
        "SELECT * FROM feeds WHERE new_text IS NOT NULL AND failed_saves < ? LIMIT 1",
        MAX_FAILED_SAVES,
      )
      .toArray();
    if (unsaved) return () => this.#resumeSaving(unsaved);

    // Don't replace what we have until all of a feed's changes are ready.
    const [feed] = this.#sql
      .exec<FeedRow>(
        "SELECT * FROM feeds WHERE next_output IS NOT NULL AND NOT saving LIMIT 1",
      )
      .toArray();
    if (feed) return () => this.#buildNextOutput(feed);
  }

  #allOutputsChanged(): void {
    this.#sql.exec(
      `UPDATE feeds SET next_output = 0
        WHERE checked_at IS NOT NULL AND next_output IS NOT 0`,
    );
  }

  /** Returns the last event it processed, or undefined if none were left. */
  #processMoreAgain(after: EventKey): EventKey | undefined {
    const rows = this.#sql
      .exec<EventRow>(
        `SELECT feed, uid, ics, changed_at, state FROM events
          WHERE (feed, uid) > (?, ?) ORDER BY feed, uid LIMIT ?`,
        after.feed,
        after.uid,
        EVENTS_PER_STEP,
      )
      .toArray();
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) this.#processAgain(row);
    });
    const last = rows.at(-1);
    return last && { feed: last.feed, uid: last.uid };
  }

  /** Returns whether the result was different. */
  #processAgain({ feed, uid, ics, changed_at }: EventRow): boolean {
    const processed = this.#process(feed, uid, ics, changed_at);
    if (!processed) return false;
    const { rowsWritten } = this.#sql.exec(
      `UPDATE events SET json = ?1, subscription_ics = ?2, hidden_in = ?3,
          last_start = ?4, continues = ?5
        WHERE feed = ?6 AND uid = ?7
          AND (json, subscription_ics, hidden_in, last_start, continues)
            IS NOT (?1, ?2, ?3, ?4, ?5)`,
      processed.json,
      processed.subscription_ics,
      processed.hidden_in,
      processed.last_start,
      processed.continues,
      feed,
      uid,
    );
    return rowsWritten > 0;
  }

  /** Returns undefined, and tells the maintainers, if it can't be read. */
  #process(
    feed: FeedName,
    uid: string,
    ics: string,
    changedAt: number,
  ): Processed | undefined {
    try {
      const result = processEvent(ics, feed, changedAt, this.#horizon());
      const isCopy = isUnfinishedCopy(feed, result.event.title);
      const hiddenIn = regionNames.filter(
        (region) =>
          isCopy ||
          regionConfig[region].feeds.some(
            (f) => f.feed === feed && f.filter && !f.filter(result.event),
          ),
      );
      return {
        // Without the [], ready to join to others.
        json: JSON.stringify(result.occurrences).slice(1, -1),
        subscription_ics: result.ics,
        hidden_in: JSON.stringify(hiddenIn),
        last_start: result.lastStart,
        continues: Number(result.continues),
      };
    } catch (error) {
      console.error("Couldn't process an event", feed, uid, error);
      this.#raise(
        `unreadable:${feed}:${uid}`,
        `An event in ${feed} couldn't be read`,
        `The site couldn't understand an event in the ${feed} feed, so it's missing or out of date. Its ID is ${uid}.`,
      );
    }
  }

  async #buildNextOutput({ name, next_output }: FeedRow): Promise<void> {
    const outputs = allOutputs.filter(({ feed }) => feed === name);
    const output = outputs[next_output!];
    if (output) await this.#buildOutput(output);
    const next = next_output! + 1;
    this.#sql.exec(
      `UPDATE feeds SET next_output = ?1,
        shown_at = iif(?1 IS NULL, checked_at, shown_at) WHERE name = ?2`,
      next < outputs.length ? next : null,
      name,
    );
  }

  /** Only writes it if it's different. */
  async #buildOutput(output: Output): Promise<void> {
    const { region, feed, format } = output;
    // Replace both at once, so that an event which moves between them doesn't
    // disappear or appear twice.
    const states = await Promise.all([
      this.#joinEvents(output, "past"),
      this.#joinEvents(output, "live"),
    ]);
    this.ctx.storage.transactionSync(() => {
      for (const { state, chunks } of states) {
        chunks.forEach(({ body, hash }, i) =>
          this.#sql.exec(
            `INSERT INTO outputs (region, feed, format, state, chunk, body, hash)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT DO UPDATE SET body = excluded.body, hash = excluded.hash
                WHERE hash IS NOT excluded.hash`,
            region,
            feed,
            format,
            state,
            i,
            body,
            hash,
          ),
        );
        this.#sql.exec(
          `DELETE FROM outputs WHERE region = ? AND feed = ? AND format = ?
            AND state = ? AND chunk >= ?`,
          region,
          feed,
          format,
          state,
          chunks.length,
        );
      }
    });
  }

  /** Joins a feed's events, split so that each part fits in a row. */
  async #joinEvents(
    { region, feed, format }: Output,
    state: State,
  ): Promise<{ state: State; chunks: { body: string; hash: string }[] }> {
    const column = format === "json" ? "json" : "subscription_ics";
    const late = this.#sql
      .exec<{ uid: string }>(
        "SELECT uid FROM events WHERE feed = ? AND late",
        feed,
      )
      .toArray()
      .map(({ uid }) => uid);
    const copies = late.length
      ? findCopies(late, this.#originals(feed))
      : new Set<string>();
    const parts = this.#sql
      .exec<{ uid: string; text: string }>(
        `SELECT uid, ${column} AS text FROM events
          WHERE feed = ? AND state = ? AND ${column} <> ''
            AND NOT EXISTS (SELECT 1 FROM json_each(hidden_in) WHERE value = ?)
          ORDER BY uid`,
        feed,
        state,
        region,
      )
      .toArray()
      .filter(({ uid }) => !copies.has(uid))
      .map(({ text }) => text);

    const separator = format === "json" ? "," : "";
    const chunks: string[] = [];
    let current: string[] = [];
    let length = 0;
    for (const part of parts) {
      if (length + part.length > MAX_CHUNK && current.length) {
        chunks.push(current.join(separator));
        current = [];
        length = 0;
      }
      current.push(part);
      length += part.length;
    }
    chunks.push(current.join(separator));
    return {
      state,
      chunks: await Promise.all(
        chunks.map(async (body) => ({ body, hash: await hash(body) })),
      ),
    };
  }

  // ---------------------------------------------------------------------------
  // Regular jobs

  /** Called by the timer, every few minutes. */
  tidyUp(): Promise<void> {
    return this.#oneAtATime(async () => {
      const now = this.now();
      this.#sql.exec("DELETE FROM failures WHERE until <= ?", now);

      const today = new Date(now).toISOString().slice(0, 10);
      if (this.#getMeta("day") !== today) {
        // Show another day of events that repeat for ever.
        const events = this.#sql
          .exec<EventRow>("SELECT * FROM events WHERE continues = 1")
          .toArray();
        for (let i = 0; i < events.length; i += EVENTS_PER_STEP) {
          this.ctx.storage.transactionSync(() => {
            for (const row of events.slice(i, i + EVENTS_PER_STEP)) {
              if (this.#processAgain(row)) this.#outputsChanged(row.feed);
            }
          });
          await this.#stepSaved();
        }
        this.#setMeta("day", today);
      }

      for (const { name, checked_at, created_at } of this.#sql
        .exec<FeedRow>("SELECT * FROM feeds")
        .toArray()) {
        if (!feedNames.includes(name)) continue;
        if (now - (checked_at ?? created_at) < DAY) continue;
        this.#raise(
          `stale:${name}`,
          `${name} hasn't updated for a day`,
          `The site hasn't been able to fetch the ${name} feed for 24 hours, so it's showing an old copy.`,
        );
      }

      const [oldest] = this.#sql
        .exec<{ at: string }>("SELECT at FROM outbox ORDER BY sequence LIMIT 1")
        .toArray();
      if (oldest && now - Date.parse(oldest.at) > HOUR) {
        this.#raise(
          "history",
          "Event history isn't being saved",
          "Changes to events aren't reaching the history database. They're queued, so nothing has been lost, but this needs fixing.",
        );
      } else if (!oldest) {
        this.#resolve("history");
      }

      await this.#work();
    });
  }

  /** Replaces the alarm, or removes it if the time is null. */
  async #setAlarm(time: number | null): Promise<void> {
    // Changing it would cancel an alarm that's waiting for another job. That
    // one does all outstanding work anyway, and Cloudflare retries it if we're
    // stopped first.
    if (this.#alarmIsWaiting) return;
    if (time === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(time);
  }

  async #scheduleAlarm(): Promise<void> {
    const waiting = this.#sql
      .exec<{ history: number; emails: number }>(
        `SELECT EXISTS (SELECT 1 FROM outbox) AS history,
          EXISTS (SELECT 1 FROM alerts WHERE sent_at IS NULL) AS emails`,
      )
      .one();
    // If history or email isn't set up, trying again won't help. The next
    // deployment or timer checks again.
    if (
      this.#nextStep() ||
      (waiting.history && this.env.HISTORY) ||
      (waiting.emails && this.canSendEmail())
    ) {
      await this.#setAlarm(Date.now());
    } else {
      await this.#setAlarm(null);
    }
  }

  override alarm(): Promise<void> {
    this.#alarmIsWaiting = true;
    return this.#oneAtATime(async () => {
      // Cloudflare gives up on an alarm that fails several times, so always set
      // another one first. It's cancelled if we finish everything.
      this.#alarmIsWaiting = false;
      await this.#setAlarm(Date.now() + MINUTE);
      await this.#work();
      if (this.#nextStep()) return;
      const finished = [await this.#saveHistory(), await this.#sendAlerts()];
      if (finished.every(Boolean)) await this.#scheduleAlarm();
      else await this.#setAlarm(Date.now() + 5 * MINUTE);
    });
  }

  /** Copies changes to the history. Returns false if it should try again. */
  async #saveHistory(): Promise<boolean> {
    const rows = this.#sql
      .exec<HistoryRow & { sequence: number }>(
        "SELECT * FROM outbox ORDER BY sequence LIMIT 40",
      )
      .toArray();
    if (!rows.length) return true;
    if (!this.env.HISTORY) return true;
    try {
      if (!this.#historyReady) await createHistory(this.env.HISTORY);
      this.#historyReady = true;
      await appendHistory(this.env.HISTORY, rows);
    } catch (error) {
      console.error("Couldn't save history", error);
      return false;
    }
    this.#sql.exec(
      "DELETE FROM outbox WHERE sequence <= ?",
      rows.at(-1)!.sequence,
    );
    return true;
  }

  // ---------------------------------------------------------------------------
  // Alerts

  /** Emails maintainers, unless they've already been told of this problem. */
  #raise(problem: string, subject: string, body: string): void {
    this.#sql.exec(
      `INSERT OR IGNORE INTO alerts (problem, subject, body, raised_at)
        VALUES (?, ?, ?, ?)`,
      problem,
      subject,
      body,
      this.now(),
    );
  }

  /** If the problem comes back after this, it sends another email. */
  #resolve(problem: string): void {
    this.#sql.exec("DELETE FROM alerts WHERE problem = ?", problem);
  }

  /** Returns what went wrong, or null if it was sent. */
  async sendTestEmail(): Promise<string | null> {
    if (!this.canSendEmail()) return "Email isn't set up";
    try {
      await this.sendEmail(
        "Test alert",
        "If you got this, then alerts work. You don't need to do anything.",
      );
      return null;
    } catch (error) {
      return String(error);
    }
  }

  /** Returns false if it should try again. */
  async #sendAlerts(): Promise<boolean> {
    if (!this.canSendEmail()) return true;
    const alerts = this.#sql
      .exec<{ problem: string; subject: string; body: string }>(
        "SELECT * FROM alerts WHERE sent_at IS NULL LIMIT 10",
      )
      .toArray();
    for (const { problem, subject, body } of alerts) {
      try {
        await this.sendEmail(subject, body);
      } catch (error) {
        console.error("Couldn't send an alert", error);
        return false;
      }
      this.#sql.exec(
        "UPDATE alerts SET sent_at = ? WHERE problem = ?",
        this.now(),
        problem,
      );
    }
    return true;
  }

  // ---------------------------------------------------------------------------

  #oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#lastJob.then(job);
    this.#lastJob = result.catch(() => {});
    return result;
  }

  #getMeta(key: string): string | undefined {
    return this.#sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
      .toArray()[0]?.value;
  }

  #setMeta(key: string, value: string): void {
    this.#sql.exec(
      `INSERT INTO meta VALUES (?, ?)
        ON CONFLICT DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }
}

/**
 * Whether an event was late when it was added, or known to be early. Only
 * counts from when it was last added, if it was removed before that.
 */
function whenAdded(rows: HistoryRow[]): { late: boolean; early: boolean } {
  const removedAt = rows
    .slice(0, -1)
    .findLastIndex(({ change }) => change === "removed");
  const { uid, change, at } = rows[removedAt + 1];
  const start = parseId(uid)?.start ?? 0;
  return {
    late: change === "added late",
    early: change === "added" && Date.parse(at) < start,
  };
}

/** Sending bytes saves the Worker from having to encode them. */
function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encode(text));
  return [...new Uint8Array(digest, 0, 5)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
