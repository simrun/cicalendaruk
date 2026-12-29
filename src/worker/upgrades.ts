/**
 * Steps that create the Durable Object's database, and later change it. Each
 * runs once, in order.
 *
 * NEVER EDIT A STEP that has been deployed: databases that already ran it won't
 * run it again. Add another to the end, such as "ALTER TABLE events ADD …".
 */
export const upgrades: string[] = [
  `
  CREATE TABLE feeds (
    name TEXT PRIMARY KEY,
    checked_at INTEGER,
    attempted_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    empty_since INTEGER,
    saving INTEGER NOT NULL DEFAULT 0,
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
    -- The rest is worked out from the above, and null until then.
    json TEXT,
    subscription_ics TEXT,
    hidden_in TEXT,
    last_start INTEGER,
    last_end INTEGER,
    continues INTEGER,
    PRIMARY KEY (feed, uid)
  );
  CREATE INDEX events_by_state ON events (feed, state);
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
  -- Work to do.
  CREATE TABLE todo_events (
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    PRIMARY KEY (feed, uid)
  ) WITHOUT ROWID;
  CREATE TABLE todo_outputs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    region TEXT NOT NULL,
    feed TEXT NOT NULL,
    format TEXT NOT NULL,
    state TEXT NOT NULL,
    UNIQUE (region, feed, format, state)
  );
  -- Changes that aren't in the permanent history yet.
  CREATE TABLE outbox (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    at TEXT NOT NULL,
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    change TEXT NOT NULL,
    ics TEXT
  );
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
  `
  -- When the events we're sending were fetched. It's behind checked_at while we
  -- process changes, so that pages don't think old events are new.
  ALTER TABLE feeds ADD shown_at INTEGER;
  UPDATE feeds SET shown_at = checked_at;
  `,
  `
  -- For telling whether an event was added to its feed after it happened. An
  -- event's is null if it might have been there before we first looked, or was
  -- imported. A feed's is null if we don't know.
  ALTER TABLE feeds ADD first_loaded_at INTEGER;
  ALTER TABLE events ADD first_seen_at INTEGER;
  `,
  `
  ALTER TABLE feeds DROP COLUMN first_loaded_at;
  ALTER TABLE events DROP COLUMN first_seen_at;
  ALTER TABLE events DROP COLUMN last_end; -- Never used.
  -- 1 if it was added to its feed after it started. See bookwhen.ts.
  ALTER TABLE events ADD late INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- These all reduce how many rows we write.
  DROP TABLE todo_events;
  DROP TABLE todo_outputs;
  DROP INDEX events_by_state;
  ALTER TABLE feeds DROP COLUMN attempted_at;
  -- Which of its outputs to build next, or null if they're up to date.
  ALTER TABLE feeds ADD next_output INTEGER;
  -- The same, but without AUTOINCREMENT, which writes another row.
  CREATE TABLE new_outbox (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    at TEXT NOT NULL,
    feed TEXT NOT NULL,
    uid TEXT NOT NULL,
    change TEXT NOT NULL,
    ics TEXT
  );
  INSERT INTO new_outbox SELECT * FROM outbox;
  DROP TABLE outbox;
  ALTER TABLE new_outbox RENAME TO outbox;
  -- 1 if we know that it was added to its feed before it started.
  ALTER TABLE events ADD early INTEGER NOT NULL DEFAULT 0;
  UPDATE events SET early = 1 WHERE last_start > unixepoch() * 1000;
  `,
  // Replaced by "progress".
  "DELETE FROM meta WHERE key IN ('version', 'position')",
  `
  -- For finishing a change that was stopped partway. See FeedRow.
  ALTER TABLE feeds ADD new_text TEXT;
  ALTER TABLE feeds ADD new_text_at INTEGER;
  ALTER TABLE feeds ADD failed_saves INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE feeds ADD failed_at INTEGER;
  `,
];
