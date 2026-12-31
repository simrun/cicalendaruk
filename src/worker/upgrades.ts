/**
 * Steps that create the Durable Object's database, and later change it. Each
 * runs once, in order.
 *
 * NEVER EDIT A STEP that production has run: databases that already ran it
 * won't run it again. Add another to the end, such as "ALTER TABLE events ADD …".
 */
export const upgrades: string[] = [
  `
  -- See FeedRow in store.ts.
  CREATE TABLE feeds (
    name TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    checked_at INTEGER,
    shown_at INTEGER,
    tokens_full_at INTEGER NOT NULL DEFAULT 0,
    next_output INTEGER,
    empty_since INTEGER,
    saving INTEGER NOT NULL DEFAULT 0,
    new_text TEXT,
    new_text_at INTEGER,
    failed_saves INTEGER NOT NULL DEFAULT 0,
    failed_at INTEGER,
    time_zones TEXT NOT NULL DEFAULT '{}'
  );
  -- "past" events have left their feed for being old, but we still show
  -- them. Events that the organiser removed are only in the history.
  CREATE TABLE events (
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    ics TEXT NOT NULL,
    changed_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    -- 1 if it was added to its feed after it started. See bookwhen.ts.
    late INTEGER NOT NULL DEFAULT 0,
    -- 1 if we know that it was added to its feed before it started.
    early INTEGER NOT NULL DEFAULT 0,
    -- The rest is worked out from the above, or null if it can't be read.
    json TEXT,
    subscription_ics TEXT,
    hidden_in TEXT,
    last_start INTEGER,
    continues INTEGER,
    PRIMARY KEY (feed, uid)
  );
  -- Events of each feed joined together, ready to send.
  CREATE TABLE outputs (
    region TEXT NOT NULL,
    feed TEXT NOT NULL,
    format TEXT NOT NULL,
    state TEXT NOT NULL,
    chunk INTEGER NOT NULL,
    body TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (region, feed, format, state, chunk)
  );
  -- Changes that aren't in the permanent history yet. AUTOINCREMENT would write
  -- another row each time.
  CREATE TABLE outbox (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    at TEXT NOT NULL,
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    change TEXT NOT NULL,
    ics TEXT
  );
  -- Locations that a feed's website is refusing.
  CREATE TABLE failures (
    location TEXT NOT NULL,
    feed TEXT NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (location, feed)
  );
  CREATE TABLE alerts (
    problem TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    raised_at INTEGER NOT NULL,
    sent_at INTEGER
  );
  `,
];
