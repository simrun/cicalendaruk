import type { FeedName, feeds } from "../config.ts";
import type { CalendarStore } from "./store.ts";

export type Env = {
  STORE: DurableObjectNamespace<CalendarStore>;
  VERSION: WorkerVersionMetadata;
} & { [name in FeedName as (typeof feeds)[name]["secret"]]?: string };
