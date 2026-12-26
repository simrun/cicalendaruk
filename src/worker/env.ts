import type { FeedName, feeds } from "../config.ts";
import type { CalendarStore } from "./store.ts";

export type Env = {
  STORE: DurableObjectNamespace<CalendarStore>;
  VERSION: WorkerVersionMetadata;
  /**
   * Set for previews of branches, which don't keep a history. Without this, a
   * missing HISTORY is treated as a mistake, so changes wait until it's fixed.
   */
  PREVIEW?: string;
  /** Optional, so that the site works while it's being set up. */
  HISTORY?: D1Database;
  /** For alerts. They wait, unsent, until all three exist. */
  EMAIL?: SendEmail;
  ALERTS_FROM?: string;
  /** Separate several addresses with commas. A secret, as this repo is public. */
  ALERTS_TO?: string;
  /** Allows importing past events. Remove it once that's done. */
  IMPORT_TOKEN?: string;
} & { [name in FeedName as (typeof feeds)[name]["secret"]]?: string };
