import type { HistoryRow } from "../src/worker/history.ts";

/**
 * Splits a history into small requests, without separating rows about the same
 * event, since the site needs them together to work out its state.
 */
export function batchHistory(rows: HistoryRow[]): HistoryRow[][] {
  const groups = [...groupByEvent(rows).values()];
  const batches: HistoryRow[][] = [];
  for (let i = 0; i < groups.length; i += 10) {
    batches.push(groups.slice(i, i + 10).flat());
  }
  return batches;
}

/** How many events each feed would have. */
export function summarise(
  rows: HistoryRow[],
): Map<string, { current: number; past: number }> {
  const counts = new Map<string, { current: number; past: number }>();
  for (const group of groupByEvent(rows).values()) {
    const { feed, change } = group.at(-1)!;
    const count = counts.get(feed) ?? { current: 0, past: 0 };
    counts.set(feed, count);
    if (change === "removed" || !group.some((row) => row.ics)) continue;
    if (change === "expired" || change === "imported") count.past++;
    else count.current++;
  }
  return counts;
}

function groupByEvent(rows: HistoryRow[]): Map<string, HistoryRow[]> {
  return Map.groupBy(rows, ({ feed, uid }) => `${feed} ${uid}`);
}
