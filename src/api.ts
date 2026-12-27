// What the Worker sends to the pages.

import type { FeedName } from "./config.ts";

/** Response to /events/<region>.json. */
export interface RegionEvents {
  /** Changes if the events do. */
  version: string;
  /** The time on the server, to compare with `checked`. */
  now: string;
  feeds: {
    name: FeedName;
    label: string;
    color: string;
    textColor?: string;
    /**
     * When we started fetching this copy, or null if we never have. It includes
     * any changes that organisers made before then.
     */
    checked: string | null;
    /** Left out if the browser said that it already has this version. */
    events?: Occurrence[];
  }[];
}

/** One date of an event, in the form that FullCalendar expects. */
export interface Occurrence {
  title: string;
  /** UK time, like "2026-12-26T18:30:00", or "2026-12-26" for a whole day. */
  start: string;
  /** For a whole day, this is the day after it finishes. */
  end?: string;
  url?: string;
}
