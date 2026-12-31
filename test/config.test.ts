import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { experimental_readRawConfig } from "wrangler";

const { rawConfig } = experimental_readRawConfig({
  config: path.join(import.meta.dirname, "../wrangler.jsonc"),
});

test("staging never has a route, so it can't take over the live site", () => {
  for (const key of ["route", "routes"] as const) {
    assert.equal(rawConfig[key], undefined);
  }
});

test("alerts come from an address that Cloudflare lets us use", () => {
  assert.deepEqual(rawConfig.send_email?.[0].allowed_sender_addresses, [
    rawConfig.vars?.ALERTS_FROM,
  ]);
});
