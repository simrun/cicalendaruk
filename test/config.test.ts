import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { experimental_readRawConfig } from "wrangler";

const { rawConfig } = experimental_readRawConfig({
  config: path.join(import.meta.dirname, "../wrangler.jsonc"),
});
const production = rawConfig.env!.production!;

test("previews have the same settings as staging, except history and alerts", () => {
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
    "build",
    "env",
  ];
  for (const [key, value] of Object.entries(rawConfig)) {
    if (typeof value !== "object" || key === "previews") continue;
    if (onlyForStaging.includes(key)) continue;
    assert.deepEqual(previews?.[key as keyof typeof previews], value, key);
  }
  assert.deepEqual(previews?.vars, { SITE: "preview" });
  assert.equal(previews?.d1_databases, undefined);
});

test("production has everything that staging does, but its own history", () => {
  // Wrangler copies these to production by itself.
  const shared = ["assets", "migrations", "observability"];
  const different = [
    "build",
    "d1_databases",
    "env",
    "previews",
    "triggers",
    "vars",
  ];
  for (const [key, value] of Object.entries(rawConfig)) {
    if (typeof value !== "object" || different.includes(key)) continue;
    const own = production[key as keyof typeof production];
    if (shared.includes(key)) assert.equal(own, undefined, key);
    else assert.deepEqual(own, value, key);
  }

  // Staging's runs less often, but production's keeps the live site up to date.
  assert.deepEqual(production.triggers, { crons: ["*/5 * * * *"] });
  assert.deepEqual(rawConfig.triggers, { crons: ["*/30 * * * *"] });
  assert.deepEqual(production.vars, { ...rawConfig.vars, SITE: "production" });
  assert.equal(rawConfig.vars?.SITE, "staging");

  // Cloudflare refuses to send from any other address.
  assert.deepEqual(rawConfig.send_email?.[0].allowed_sender_addresses, [
    rawConfig.vars?.ALERTS_FROM,
  ]);

  const [stagingHistory] = rawConfig.d1_databases!;
  const [history] = production.d1_databases!;
  assert.equal(history.binding, stagingHistory.binding);
  assert.equal(history.database_name, "cicalendaruk-history-production");
  assert.notEqual(history.database_id, stagingHistory.database_id);
});

test("staging never has a route, so it can't take over the live site", () => {
  for (const key of ["route", "routes"] as const) {
    assert.equal(rawConfig[key], undefined);
  }
});

test("settings can only be deployed to their own Worker", () => {
  const root = path.join(import.meta.dirname, "..");
  function canDeploy(
    settings: typeof production,
    worker: string | undefined,
    branch: string,
    command = "deploy",
  ): boolean {
    const [program, ...args] = settings.build!.command!.split(" ");
    const { status, stderr } = spawnSync(program, args, {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        WRANGLER_COMMAND: command,
        WORKERS_CI_BRANCH: branch,
        ...(worker && { WRANGLER_CI_OVERRIDE_NAME: worker }),
      },
    });
    // Otherwise it failed for some other reason, such as a missing file.
    if (status) assert.match(stderr, /^Not deploying: /);
    return status === 0;
  }
  const stagingWorker = rawConfig.name!;
  const productionWorker = production.name!;
  assert.notEqual(stagingWorker, productionWorker);

  assert.ok(canDeploy(rawConfig, stagingWorker, "staging"));
  assert.ok(canDeploy(rawConfig, stagingWorker, "some-preview"));
  assert.ok(canDeploy(production, productionWorker, "main"));
  assert.ok(canDeploy(production, undefined, "", "dev"));

  assert.ok(!canDeploy(rawConfig, productionWorker, "main"));
  assert.ok(!canDeploy(production, stagingWorker, "main"));
  assert.ok(!canDeploy(production, productionWorker, "staging"));
  assert.ok(!canDeploy(production, undefined, ""));
});
