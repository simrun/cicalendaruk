import assert from "node:assert/strict";
import { test } from "node:test";

import { planImport } from "../scripts/plan-import.ts";
import {
  bookwhenEvent,
  event,
  FakeFeeds,
  type FakeEvent,
} from "./fake-feeds.ts";

const NOW = Date.parse("2026-12-16T12:00:00Z");

/** As the Apps Script writes it. */
function copied(
  id: string,
  title: string,
  day: string,
  page = "",
  savedOn = "20240101",
): FakeEvent {
  return event(
    `${id}@google.com`,
    title,
    `${day}T190000Z`,
    `${day}T210000Z`,
    `DESCRIPTION:See https://chat.example/x\\n\\n\\n${page}`,
    `CREATED:${savedOn}T120000Z`,
  );
}

test("past events are matched to their original feed and ID", () => {
  const feeds = new FakeFeeds();
  feeds.events.set("ricknodine", [
    bookwhenEvent("rick", "s1", "Class", "20261209"),
  ]);
  feeds.events.set("london-manual", [
    event("jam@google.com", "Jam", "20250601T190000Z", "20250601T210000Z"),
  ]);
  const current = {
    ricknodine: feeds.text("ricknodine"),
    "london-manual": feeds.text("london-manual"),
  };

  const page = "https://bookwhen.com/rick/e/ev-";
  feeds.events.set("london-manual", [
    copied("1", "Class", "20261209", `${page}s1-20261209190000`),
    copied("2", "Old class", "20250501", `${page}s2-20250501190000`),
    copied("3", "Cancelled", "20261202", `${page}s3-20261202190000`),
    copied("4", "Jam", "20250601"),
    copied("5", "Mystery", "20250101"),
    copied("6", "Other", "20250102", "https://bookwhen.com/other/e/ev-s4-1"),
  ]);
  const plan = planImport(feeds.text("london-manual"), current, NOW);

  assert.deepEqual(plan.unmatched.toSorted(), [
    "2025-01-01T19:00:00Z Mystery",
    "2025-01-02T19:00:00Z Other",
  ]);
  assert.equal(plan.events.length, 1);
  const [{ feed, uid, ics }] = plan.events;
  assert.equal(feed, "ricknodine");
  assert.equal(uid, "bwnp-rick-ev-s2-20250501190000");
  assert.match(ics, /^BEGIN:VEVENT\r\nUID:bwnp-rick-ev-s2-20250501190000\r\n/);
  assert.match(ics, /DESCRIPTION:See https:\/\/chat\.example\/x\r\n/);
  assert.match(ics, /URL.*:https:\/\/bookwhen\.com\/rick\/e\/ev-s2-/);
  assert.match(ics, /END:VEVENT\r\n$/);
});

test("unfinished copies and duplicate dates aren't imported", () => {
  const feeds = new FakeFeeds();
  feeds.events.set("mariechabert", [
    bookwhenEvent("marie", "s1", "Class", "20261209"),
  ]);
  const current = { mariechabert: feeds.text("mariechabert") };
  const page = (id: string, day: string) =>
    `https://bookwhen.com/marie/e/ev-${id}-${day}190000`;
  feeds.events.set("london-manual", [
    copied("1", "Copy of: Class", "20250501", page("s2", "20250501")),
    copied("2", "Copy 3 of: Class", "20250502", page("s3", "20250502")),
    // All four link to the first date, and one also has its own page.
    copied("3", "Course", "20250104", page("s4", "20250101")),
    copied("4", "Course", "20250102", page("s4", "20250101")),
    copied("5", "Course", "20250101", page("s4", "20250101")),
    copied("6", "Course", "20250103", page("s4", "20250101")),
    copied("7", "Course", "20250103", page("s4", "20250103")),
    event(
      "8@google.com",
      "Monday Contact Improv Jam",
      "20250809T060000Z",
      "20250809T070000Z",
      `DESCRIPTION:${page("s5", "20250809")}`,
    ),
  ]);
  const plan = planImport(feeds.text("london-manual"), current, NOW);
  assert.deepEqual(plan.unmatched, []);
  assert.deepEqual(
    plan.events
      .map(({ uid, ics }) => `${uid} ${/DTSTART:(\d+)/.exec(ics)![1]}`)
      .sort(),
    ["20250101", "20250102", "20250103", "20250104"].map(
      (day) => `bwnp-marie-ev-s4-${day}190000 ${day}`,
    ),
  );
});

test("copies that were saved after they started are leftovers", () => {
  const feeds = new FakeFeeds();
  feeds.events.set("mariechabert", [
    bookwhenEvent("marie", "s1", "Class", "20261209"),
  ]);
  feeds.events.set("ricknodine", [
    bookwhenEvent("rick", "s1", "Class", "20261209"),
  ]);
  const current = {
    mariechabert: feeds.text("mariechabert"),
    ricknodine: feeds.text("ricknodine"),
  };
  const page = (id: string, day: string, account = "marie") =>
    `https://bookwhen.com/${account}/e/ev-${id}-${day}190000`;
  feeds.events.set("london-manual", [
    copied("1", "Jam", "20250303", page("s2", "20250303"), "20250201"),
    copied("2", "Silent jam", "20250303", page("s3", "20250303"), "20250423"),
    copied("3", "Dress-up jam", "20250303", page("s4", "20250303"), "20250521"),
    // These are genuine: another teacher's, two saved beforehand, and two saved
    // late with nothing they could be a copy of.
    copied(
      "4",
      "Class",
      "20250303",
      page("s5", "20250303", "rick"),
      "20250423",
    ),
    copied("5", "Class", "20250303", page("s6", "20250303"), "20250302"),
    copied("6", "Late", "20250304", page("s7", "20250304"), "20250423"),
    copied("7", "Late too", "20250304", page("s8", "20250304"), "20250423"),
  ]);
  const plan = planImport(feeds.text("london-manual"), current, NOW);
  const ids = (events: { uid: string }[]) =>
    events.map(({ uid }) => /ev-(s\d)/.exec(uid)![1]).sort();
  assert.deepEqual(ids(plan.leftovers), ["s3", "s4"]);
  assert.deepEqual(ids(plan.events), ["s2", "s5", "s6", "s7", "s8"]);
});
