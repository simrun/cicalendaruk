/**
 * Creates the history: a permanent record of every change to every feed.
 *
 * It's append-only. The triggers stop any update or delete, so that a bug can't
 * rewrite it. A maintainer who has to erase personal data can drop `no_update`,
 * change the row, and let this recreate the trigger.
 */
const schema = [
  `CREATE TABLE IF NOT EXISTS history (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    change TEXT NOT NULL,
    ics TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS history_by_event ON history (feed, uid, at)`,
  `CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON history
    BEGIN SELECT RAISE(ABORT, 'history is append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON history
    BEGIN SELECT RAISE(ABORT, 'history is append-only'); END`,
  // Ignore repeats, since we retry when we don't know if a write succeeded.
  // Without this, INSERT OR REPLACE could also get around the other triggers.
  `CREATE TRIGGER IF NOT EXISTS no_replace BEFORE INSERT ON history
    WHEN EXISTS (SELECT 1 FROM history WHERE id = NEW.id)
    BEGIN SELECT RAISE(IGNORE); END`,
];

/**
 * - `added` includes events that come back after being removed.
 * - `added late` is only for Bookwhen. See "Copied and moved Bookwhen events" in
 *   docs/spec.md.
 * - `removed` means that the organiser removed it, or that we imported it by
 *   mistake, so we hide it.
 * - `expired` means that it left the feed after it happened, so we still show it.
 * - `imported` is a past event from before this history began.
 */
export const changes = [
  "added",
  "added late",
  "changed",
  "removed",
  "expired",
  "imported",
] as const;
export type Change = (typeof changes)[number];

export type HistoryRow = {
  id: string;
  at: string;
  feed: string;
  uid: string;
  change: Change;
  /** Without its DTSTAMP. Null if removed or expired, as it didn't change. */
  ics: string | null;
};

export async function createHistory(db: D1Database): Promise<void> {
  await db.batch(schema.map((sql) => db.prepare(sql)));
}

export async function appendHistory(
  db: D1Database,
  rows: HistoryRow[],
): Promise<void> {
  const insert = db.prepare(
    "INSERT INTO history (id, at, feed, uid, change, ics) VALUES (?, ?, ?, ?, ?, ?)",
  );
  await db.batch(
    rows.map((row) =>
      insert.bind(row.id, row.at, row.feed, row.uid, row.change, row.ics),
    ),
  );
}

/** Every row about these events, in the order they were written. */
export async function readHistory(
  db: D1Database,
  events: { feed: string; uid: string }[],
): Promise<HistoryRow[]> {
  const select = db.prepare(
    "SELECT * FROM history WHERE feed = ? AND uid = ? ORDER BY rowid",
  );
  const results = await db.batch<HistoryRow>(
    events.map(({ feed, uid }) => select.bind(feed, uid)),
  );
  return results.flatMap((result) => result.results);
}

/**
 * Groups rows by event, oldest first. Don't rely on the order they were written,
 * since a history can include older rows that were copied from another site.
 *
 * @param rows For rows with the same time, in the order they were written.
 */
export function groupByEvent(rows: HistoryRow[]): HistoryRow[][] {
  const sorted = rows.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return [...Map.groupBy(sorted, ({ feed, uid }) => `${feed} ${uid}`).values()];
}
