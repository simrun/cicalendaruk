# Agent guide

See `README.md` for project setup, and `docs/spec.md` for the planned rewrite. This file covers what is easy to get wrong.

## Rules

- **Pushing to `main` deploys to production.** Only do so when explicitly asked, after checking the change on staging.
- **Ask before changing anything in Cloudflare** (settings, variables, DNS, KV, deployments).
- **Keep supporting every existing `/subscribe.ics` URL.** People's calendar apps are subscribed to them.
- **Never print or commit `ICS_URL_*` values.** Anyone with one of these links can read the calendar behind it, which is one reason the site proxies them.
- **Keep `docs/spec.md` true.** When you change how the site works or is meant to work, update it in the same commit. It describes the intended design, so list anything the code does differently under "Current state". If you find a better design, change the spec rather than follow it blindly.
- **If a document and the code disagree about what the site does now, trust the code** and fix the document.
- **Log decisions in `docs/decisions.md`,** including ones you make yourself: what, why, and who, in the format given there.

## Architecture

This describes the live site. `docs/spec.md` describes its planned replacement.

- Next.js App Router on Cloudflare **Pages** (not Workers), built with `@cloudflare/next-on-pages`.
- Pages are prerendered. The only server code is two edge routes that proxy calendar feeds: `src/app/feeds/[feed]/route.ts` and `src/app/subscribe.ics/route.ts`.
- Each feed's upstream URL comes from an `ICS_URL_*` variable. Production and preview have separate values in Cloudflare, so a new feed needs its variable added to **both**, followed by a new deployment. A missing one returns a 500 with "Missing environment variable".
- Next.js is deliberately newer than `@cloudflare/next-on-pages` supports (15.5.2 at most), because 15.5.2 has a remote code execution bug. The `overrides` entry in `package.json` allows this. Test feeds and pages on staging after any Next.js upgrade.
- Wrangler is not listed in `package.json`. It is installed as a peer dependency of `@cloudflare/next-on-pages`, so run it with `npx wrangler` after `npm ci`.

## Checking a change

There are no automated tests. Run:

```sh
npm run lint
npx tsc --noEmit
npx @cloudflare/next-on-pages   # the production build
```

To run the build locally with a sample feed (put any `.ics` file in `/tmp/fixtures`):

```sh
python3 -m http.server 9999 --bind 127.0.0.1 --directory /tmp/fixtures &
npx wrangler pages dev .vercel/output/static --port 8788 \
  --binding ICS_URL_BRISTOL_MANUAL=http://127.0.0.1:9999/sample.ics
curl http://localhost:8788/feeds/bristol-manual.ics
```

## Staging

Pushing any branch other than `main` creates a preview deployment. Branch URLs are shortened, so look them up rather than guessing:

```sh
API=https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects/cicalendaruk
AUTH="Authorization: Bearer $CLOUDFLARE_API_TOKEN"

# Recent previews: ID, branch, stage, status, URL
curl -s -H "$AUTH" "$API/deployments?env=preview&per_page=5" | jq -r '.result[] |
  [.id, .deployment_trigger.metadata.branch, .latest_stage.name, .latest_stage.status, .url] | @tsv'

# Build log for one deployment
curl -s -H "$AUTH" "$API/deployments/<id>/history/logs" | jq -r '.result.data[].line'
```

URLs can return 404 for up to a minute after a deployment succeeds, so retry before investigating. Then check the pages you changed and at least one feed, such as `/feeds/uk-manual.ics`. It should return 200 and contain `BEGIN:VCALENDAR`.

## Logs

Pages does not store request logs. They can only be watched live, in the Cloudflare dashboard or with `npx wrangler pages deployment tail`.

## Claude Code cloud sessions

- `CLOUDFLARE_API_TOKEN` is a dummy value. The proxy swaps in a real, read-only token for requests to `api.cloudflare.com`.
- `wrangler pages deployment tail` fails because the token is read-only, and the proxy doesn't support WebSockets anyway. Ask the user to check the dashboard's live logs.
- The local Workers runtime can't reach the real feeds, so use a sample feed as above, or staging.
- For lookups, prefer `cf`, Wrangler or the REST API to the Cloudflare connector, which often prompts the user. For example: `cf pages deployments list --project-name cicalendaruk`.
- For changes, use the connector, after the user agrees. The token can't make them.
- `cf` is a wrapper installed by the environment's setup script, because `cf` ignores the proxy by default. If it fails with `fetch failed`, the workaround has probably stopped working, so use Wrangler or the REST API and tell the user.
