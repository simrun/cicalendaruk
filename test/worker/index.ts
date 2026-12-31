// The real Worker, with controls that let tests change the time, stop it
// partway, and break the things it depends on.
import { regionConfig } from "../../src/config.ts";
import type { Env } from "../../src/worker/env.ts";
import worker from "../../src/worker/index.ts";
import { CalendarStore as RealStore } from "../../src/worker/store.ts";

// No region needs a filter yet, so add one to test them.
regionConfig.southwest.feeds[0].filter = (event) =>
  !event.title.includes("[not in southwest]") &&
  !(event.recurring && event.days > 1 && event.title.includes("[no long]"));

type Setting =
  | "clock"
  | "steps per run"
  | "step delay"
  | "times stopped"
  | "history down"
  | "email down"
  | "no history"
  | "no email"
  | "preview";

export class CalendarStore extends RealStore {
  /** Since it last started, counted like Cloudflare's limits. */
  #rowsWritten: () => number;
  #rowsRead: () => number;

  constructor(ctx: DurableObjectState, env: Env) {
    let rows = 0;
    const cursors: SqlStorageCursor<never>[] = [];
    const { storage } = ctx;
    const { sql } = storage;
    const exec = sql.exec.bind(sql);
    sql.exec = ((query: string, ...values: unknown[]) => {
      const cursor = exec(query, ...values);
      if (!query.includes("test_")) {
        rows += cursor.rowsWritten;
        // It only knows how many it read once they've been used.
        cursors.push(cursor as never);
      }
      return cursor;
    }) as typeof sql.exec;
    const setAlarm = storage.setAlarm.bind(storage);
    storage.setAlarm = (time) => {
      rows++;
      // Alarms for later only run if the test asks. On a slow computer, they
      // could otherwise interrupt it, as they don't use its fake clock.
      const isLater = Number(time) > Date.now();
      return setAlarm(isLater ? Date.now() + 1e9 : time);
    };
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS test_settings (key TEXT PRIMARY KEY, value);
      CREATE TABLE IF NOT EXISTS test_emails (subject TEXT, body TEXT);
    `);
    const { HISTORY } = env;
    const isSet = (key: Setting) =>
      ctx.storage.sql
        .exec("SELECT 1 FROM test_settings WHERE key = ? AND value", key)
        .toArray().length > 0;
    const history = {
      prepare: (sql: string) => HISTORY!.prepare(sql),
      batch: (statements: D1PreparedStatement[]) => {
        if (this.setting("history down")) throw new Error("D1 is down");
        return HISTORY!.batch(statements);
      },
    } as D1Database;
    super(ctx, {
      ...env,
      HISTORY: isSet("no history") ? undefined : history,
      SITE: isSet("preview") ? "preview" : "staging",
    });
    this.#rowsWritten = () => rows;
    this.#rowsRead = () => cursors.reduce((sum, c) => sum + c.rowsRead, 0);
  }

  setting(key: Setting): number | undefined {
    return this.ctx.storage.sql
      .exec<{ value: number }>(
        "SELECT value FROM test_settings WHERE key = ?",
        key,
      )
      .toArray()[0]?.value;
  }

  set(key: Setting, value: number): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO test_settings VALUES (?, ?)",
      key,
      value,
    );
  }

  protected override now(): number {
    return this.setting("clock") ?? Date.now();
  }

  #steps = 0;

  /** Stops abruptly after "steps per run", like a CPU limit would. */
  protected override async onStepSaved(): Promise<void> {
    const delay = this.setting("step delay");
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const limit = this.setting("steps per run");
    // Loses anything that isn't saved yet, so don't wait for storage here.
    if (limit && ++this.#steps >= limit) this.ctx.abort("Stopped by test");
  }

  async restart(): Promise<void> {
    await this.ctx.storage.sync();
    this.ctx.abort("Stopped by test");
  }

  protected override canSendEmail(): boolean {
    return !this.setting("no email");
  }

  protected override async sendEmail(
    subject: string,
    body: string,
  ): Promise<void> {
    if (this.setting("email down")) throw new Error("Email is down");
    this.ctx.storage.sql.exec(
      "INSERT INTO test_emails VALUES (?, ?)",
      subject,
      body,
    );
  }

  emails(): string[] {
    return this.ctx.storage.sql
      .exec<{ subject: string }>("SELECT subject FROM test_emails")
      .toArray()
      .map(({ subject }) => subject);
  }

  rowsWritten(): number {
    return this.#rowsWritten();
  }

  rowsRead(): number {
    return this.#rowsRead();
  }

  hasAlarm(): Promise<boolean> {
    return this.ctx.storage.getAlarm().then((time) => time !== null);
  }

  /** Alarms can't be called from outside. */
  runAlarm(): Promise<void> {
    return this.alarm();
  }

  /** Acts as if new code was deployed. */
  async forgetVersion(): Promise<void> {
    // Keeps how far the old version got, in case it hadn't finished.
    this.ctx.storage.sql.exec(
      `UPDATE meta SET value = json_set(value, '$.version', 'old')
        WHERE key = 'progress'`,
    );
    await this.ctx.storage.sync();
  }
}

export default {
  ...worker,
  async fetch(request, env, ctx) {
    const colo = request.headers.get("X-Test-Location") ?? "LHR";
    const background: Promise<unknown>[] = [];
    const response = worker.fetch(
      new Request(request, { cf: { colo } }) as Parameters<
        typeof worker.fetch
      >[0],
      env,
      {
        waitUntil(promise: Promise<unknown>) {
          background.push(promise);
          ctx.waitUntil(promise);
        },
      } as ExecutionContext,
    );
    if (request.headers.has("X-Test-Leave")) {
      // Cloudflare cancels a request's work when the visitor leaves, unless it
      // was passed to waitUntil. The local runtime doesn't, but does the same
      // once there's been a response, so reply early.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return new Response("The visitor left");
    }
    // Finish any refresh first, or it could still be running during the test's
    // next request. If the test is stopping work partway, that would fail too.
    const result = await response;
    await Promise.allSettled(background);
    return result;
  },
} satisfies ExportedHandler<Env>;
