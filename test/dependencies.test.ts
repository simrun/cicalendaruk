import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { chooseUpdate, type Update } from "../scripts/dependency-updates.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-01-15T05:41:00Z");

const update = (
  number: number,
  days: number,
  change: Partial<Update> = {},
) => ({
  number,
  branch: `dependabot/npm_and_yarn/tools-${number}`,
  head: `sha-${number}`,
  onlyDependabot: true,
  committedAt: NOW - days * DAY,
  ...change,
});
const choose = (...updates: Update[]) => chooseUpdate(updates, NOW)?.number;
const branch = (group: string) => `dependabot/npm_and_yarn/${group}-1a2b3c`;

test("updates wait 3 days, except security fixes for the site", () => {
  assert.equal(choose(), undefined);
  assert.equal(choose(update(1, 2.9)), undefined);
  assert.equal(choose(update(1, 3)), 1);
  assert.equal(choose(update(1, 0, { branch: branch("site") })), undefined);
  assert.equal(
    choose(update(1, 0, { branch: branch("tools-security") })),
    undefined,
  );
  const urgent = update(2, 0, { branch: branch("site-security") });
  assert.equal(choose(update(1, 9), urgent, update(3, 5)), 2);
  assert.equal(choose(update(1, 5), update(3, 9)), 3);
});

test("updates that people changed aren't merged", () => {
  assert.equal(choose(update(1, 9, { onlyDependabot: false })), undefined);
});

test("failed updates are tried again after two weeks", () => {
  const failed = (days: number) =>
    update(1, 30, { failedAt: NOW - days * DAY });
  assert.equal(choose(failed(13)), undefined);
  assert.equal(choose(failed(13), update(2, 4)), 2);
  assert.equal(choose(failed(14)), 1);
});

test("packages can't run scripts, and the groups have the right names", async () => {
  const read = (file: string) =>
    readFile(path.join(import.meta.dirname, "..", file), "utf8");
  assert.match(await read(".npmrc"), /^ignore-scripts=true$/m);
  assert.match(await read(".github/dependabot.yml"), /^ {6}site-security:$/m);

  // Only what visitors or the Worker use, since these skip the delay.
  const { dependencies } = JSON.parse(await read("package.json"));
  assert.deepEqual(Object.keys(dependencies).sort(), [
    "@fullcalendar/core",
    "@fullcalendar/daygrid",
    "ical.js",
  ]);
});
