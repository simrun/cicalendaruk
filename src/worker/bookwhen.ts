/**
 * Works out which events organisers copied, moved or corrected in Bookwhen, from
 * how its feeds change. For how Bookwhen behaves, the rules and the reasons for
 * them, see "Copied and moved Bookwhen events" in docs/spec.md.
 */
import { fromWall, LONDON } from "../time.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A new start this close to the old one is a correction, not another date. */
const CORRECTION = DAY;
/** Copies might be adjusted a little before they're moved to the right date. */
const COPY_NEARBY = 3 * HOUR;

/** Returns undefined for other calendars, or if Bookwhen changes its IDs. */
export function parseId(
  uid: string,
): { series: string; start: number } | undefined {
  const [, series, day, time] =
    /^(.*-ev-[^-]+)-(\d{8})(\d{6})$/.exec(uid) ?? [];
  if (!series) return;
  const [, y, mo, d, h, mi, s] = /(....)(..)(..)(..)(..)(..)/
    .exec(day + time)!
    .map(Number);
  return { series, start: fromWall(Date.UTC(y, mo - 1, d, h, mi, s), LONDON) };
}

export interface Comparison {
  /**
   * Events that have left the feed. They're `early` if we know that they were
   * added before they started. If they aren't `late` either, we don't know.
   */
  vanished: Map<string, { late: boolean; early: boolean }>;
  /** When an event that vanished was due to finish. */
  endOf: (uid: string) => number;
  /** IDs that we've never had, or that were removed. */
  added: string[];
  /** Other events in the feed, now or just before. */
  others: string[];
  /** Whether one of `others` was late, or is called "Copy of", now or before. */
  isCopy: (uid: string) => boolean;
  /** When the previous complete copy of the feed was from, if there was one. */
  previousCopyAt: number | null;
  /** When this one is from. */
  copyAt: number;
}

/**
 * Finds events that are `late`, and the old versions of events that moved, if
 * they were `replaced`, or were `reused` after they happened. It might not be
 * able to tell, in which case they aren't in either.
 */
export function compareCopies({
  vanished,
  endOf,
  added,
  others,
  isCopy,
  previousCopyAt,
  copyAt,
}: Comparison): Record<"late" | "replaced" | "reused", Set<string>> {
  const oldVersions = Map.groupBy(
    [...vanished].flatMap(([uid, when]) => {
      const id = parseId(uid);
      return id ? [{ uid, ...when, ...id }] : [];
    }),
    ({ series }) => series,
  );
  const late = new Set<string>();
  const replaced = new Set<string>();
  const moved = new Map<
    string,
    { series: string; start: number; early: boolean }
  >();
  for (const uid of added) {
    const id = parseId(uid);
    if (!id) continue;
    const distance = (old: { start: number }) => Math.abs(old.start - id.start);
    const olds = oldVersions.get(id.series) ?? [];
    // Which date of a series moved where is a guess.
    const [nearest] = olds.toSorted((a, b) => distance(a) - distance(b));
    // Being new isn't enough, as we might not have fetched the feed for a while.
    const wasMissing = previousCopyAt !== null && id.start <= previousCopyAt;
    if (wasMissing && (!nearest || nearest.late)) late.add(uid);

    for (const old of olds) {
      moved.set(old.uid, old);
      const wasCorrected = distance(old) <= CORRECTION;
      if (old.late || wasCorrected || endOf(old.uid) > copyAt) {
        replaced.add(old.uid);
      }
    }
  }
  // Organisers copy an event that happened before they reuse it. Without a copy,
  // it was probably postponed.
  const reused = new Set<string>();
  for (const [uid, old] of moved) {
    // Copies are often dated about now, so might be copies of each other. But
    // they start before they're created, so they're never early.
    if (replaced.has(uid) || !old.early) continue;
    const hasCopy = [...added, ...others].some((other) => {
      const id = parseId(other);
      return (
        id?.start === old.start &&
        id.series !== old.series &&
        (late.has(other) || isCopy(other))
      );
    });
    if (hasCopy) reused.add(uid);
  }
  return { late, replaced, reused };
}

/**
 * Finds late events that are probably copies, because there's an original at
 * about the same time.
 *
 * @param originals Every other event in the feed, even if it has expired.
 */
export function findCopies(
  late: Iterable<string>,
  originals: Iterable<string>,
): Set<string> {
  const lateUids = [...late];
  if (!lateUids.length) return new Set();
  const starts = [...originals].flatMap((uid) => parseId(uid)?.start ?? []);
  return new Set(
    lateUids.filter((uid) => {
      const id = parseId(uid);
      return (
        id && starts.some((start) => Math.abs(start - id.start) <= COPY_NEARBY)
      );
    }),
  );
}
