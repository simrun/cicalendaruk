import type { FeedName, feeds } from "../config.ts";
import type { CalendarStore } from "./store.ts";

export type Env = {
  STORE: DurableObjectNamespace<CalendarStore>;
  VERSION: WorkerVersionMetadata;
  /** Optional, so that the site works while it's being set up. */
  HISTORY?: D1Database;
  /** Allows using /admin. Only set it while it's needed. */
  ADMIN_TOKEN?: string;
} & { [name in FeedName as (typeof feeds)[name]["secret"]]?: string };
