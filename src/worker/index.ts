import { DurableObject } from "cloudflare:workers";

interface Env {
  CALENDAR: DurableObjectNamespace<CalendarStore>;
}

/** Placeholder, to find out what deploying to staging needs. */
export class CalendarStore extends DurableObject<Env> {
  sqliteWorks(): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 AS one").one().one === 1;
  }
}

export default {
  async fetch(_request, env) {
    const store = env.CALENDAR.getByName("main");
    return Response.json(
      { sqliteWorks: await store.sqliteWorks() },
      { headers: { "X-Robots-Tag": "noindex" } },
    );
  },
} satisfies ExportedHandler<Env>;
