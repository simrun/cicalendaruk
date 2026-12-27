/**
 * Works out what organisers did in Bookwhen, from the events that its feeds
 * contain.
 *
 * An event's ID ends with its start, such as "-ev-s2f8-20260926150000", so
 * changing the start makes it look as if one event vanished and another was
 * added. The part before that stays the same, but every date in a series shares
 * it. A duplicated event gets a new ID, with the same start as the original
 * until the organiser changes it.
 */
import { fromWall, LONDON } from "./time.ts";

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
  /** Events that have left the feed, and whether they were late. */
  vanished: Map<string, { late: boolean }>;
  /** IDs that we've never had, or that were removed. */
  added: string[];
  /** When the previous complete copy of the feed was from, if there was one. */
  previousCopyAt: number | null;
  /** When this one is from. */
  copyAt: number;
}

/**
 * Finds events that are:
 *
 * - `late`: added after they started. We know that if an earlier copy of the
 *   feed, from after the start, didn't have them.
 * - `replaced`: old versions of events that the organiser moved, which we
 *   shouldn't keep, even if they're old enough to have expired.
 */
export function compareCopies({
  vanished,
  added,
  previousCopyAt,
  copyAt,
}: Comparison): { late: Set<string>; replaced: Set<string> } {
  const oldVersions = Map.groupBy(
    [...vanished].flatMap(([uid, { late }]) => {
      const id = parseId(uid);
      return id ? [{ uid, late, ...id }] : [];
    }),
    ({ series }) => series,
  );
  const late = new Set<string>();
  const replaced = new Set<string>();
  for (const uid of added) {
    const id = parseId(uid);
    if (!id) continue;
    const distance = (old: { start: number }) => Math.abs(old.start - id.start);
    const olds = oldVersions.get(id.series) ?? [];
    if (!olds.length) {
      if (previousCopyAt !== null && id.start <= previousCopyAt) late.add(uid);
      continue;
    }
    // Which date of a series moved where is a guess.
    const [nearest] = olds.toSorted((a, b) => distance(a) - distance(b));
    // Otherwise, correcting an event's start could make it look like a copy.
    if (nearest.late && id.start <= copyAt) late.add(uid);
    for (const old of olds) {
      // An old date of a series can expire just as others are added, so it
      // might not have moved at all.
      if (old.late || distance(old) <= CORRECTION) replaced.add(old.uid);
    }
  }
  return { late, replaced };
}

/**
 * Finds late events that are probably copies which the organiser hasn't moved
 * yet, because there's an original at about the same time.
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
