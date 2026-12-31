import type { FeedName, feeds } from "../config.ts";
import type { CalendarStore } from "./store.ts";

export type Env = {
  STORE: DurableObjectNamespace<CalendarStore>;
  VERSION: WorkerVersionMetadata;
  /** Previews are of branches. They don't keep a history or send alerts. */
  SITE: "production" | "staging" | "preview";
  /** Optional, so that the site works while it's being set up. */
  HISTORY?: D1Database;
  /** For alerts. They wait, unsent, until all three exist. */
  EMAIL?: SendEmail;
  ALERTS_FROM?: string;
  /** Separate several addresses with commas. A secret, as this repo is public. */
  ALERTS_TO?: string;
  /** Allows using /admin. Only set it while it's needed. */
  ADMIN_TOKEN?: string;
} & { [name in FeedName as (typeof feeds)[name]["secret"]]?: string };
