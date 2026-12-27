import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { experimental_readRawConfig } from "wrangler";

test("previews have the same settings as staging, except history and alerts", () => {
  const { rawConfig } = experimental_readRawConfig({
    config: path.join(import.meta.dirname, "../wrangler.jsonc"),
  });
  const { previews } = rawConfig;
  // Previews don't inherit these, so it's easy to forget to add them.
  // Migrations and assets do apply to previews, but have to be set outside them.
  const onlyForStaging = [
    "send_email",
    "vars",
    "d1_databases",
    "triggers",
    "migrations",
    "assets",
  ];
  for (const [key, value] of Object.entries(rawConfig)) {
    if (typeof value !== "object" || key === "previews") continue;
    if (onlyForStaging.includes(key)) continue;
    assert.deepEqual(previews?.[key as keyof typeof previews], value, key);
  }
  assert.deepEqual(previews?.vars, { SITE: "preview" });
  assert.equal(previews?.d1_databases, undefined);
});
