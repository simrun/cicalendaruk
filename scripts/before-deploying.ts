// Wrangler runs this before it builds the Worker, because of "build" in
// wrangler.jsonc. First, it stops one site's settings from being deployed to the
// other's Worker.
//
// Workers Builds replaces the name in wrangler.jsonc with that of the Worker
// that it's building. So if production's build left out `--env production`, it
// would give production staging's history database.
import { writeCodeHash } from "./hash-worker.ts";

const settings = process.argv[2];
const { WRANGLER_CI_OVERRIDE_NAME, WRANGLER_COMMAND, WORKERS_CI_BRANCH } =
  process.env;

const name = `cicalendaruk-${settings}`;
if (WRANGLER_CI_OVERRIDE_NAME && WRANGLER_CI_OVERRIDE_NAME !== name) {
  console.error(
    `Not deploying: these are the settings for ${name}, but this would deploy to ${WRANGLER_CI_OVERRIDE_NAME}. Check the deploy command in its build settings.`,
  );
  process.exit(1);
}
if (
  settings === "production" &&
  WRANGLER_COMMAND !== "dev" &&
  WORKERS_CI_BRANCH !== "main"
) {
  console.error(
    "Not deploying: production is only deployed by pushing to main.",
  );
  process.exit(1);
}

// This also happens in build.ts, but that might not have run since a change.
await writeCodeHash();
