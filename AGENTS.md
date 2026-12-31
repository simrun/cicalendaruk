# Agent guide

See `README.md` for project setup, and `docs/spec.md` for how the site works and why. This file covers what is easy to get wrong.

**This code isn't live yet.** cicalendar.uk still runs the old site, a Next.js app on Cloudflare Pages, from the `old-site` branch. See `AGENTS.md` there before changing it, but it deploys from `old-site` now, not `main`. The [launch checklist](docs/spec.md#launch-checklist) says what's left.

## Rules

- **Pushing to `old-site` deploys to cicalendar.uk,** until the launch. Only push to it when explicitly asked.
- **Ask before changing anything in Cloudflare** (settings, variables, DNS, KV, deployments).
- **Keep supporting every existing `/subscribe.ics` URL.** People's calendar apps are subscribed to them. They're listed in `src/config.ts`, along with the `/feeds/*.ics` ones that we keep for now, because other websites scrape them.
- **Never print or commit `ICS_URL_*` values.** Anyone with one of these links can read the calendar behind it, which is one reason the site proxies them.
- **Keep `docs/spec.md` true.** When you change how the site works or is meant to work, update it in the same commit. It describes the intended design, so list anything the code does differently under "Current state". If you find a better design, change the spec rather than follow it blindly.
- **If a document and the code disagree about what the site does now, trust the code** and fix the document.
- **Log decisions in `docs/decisions.md`,** including ones you make yourself: what, why, and who, in the format given there.

## Architecture

- `src/config.ts` lists every feed, region and subscription.
- `src/worker/index.ts` is a Worker that handles requests and fetches feeds.
- `src/worker/store.ts` is the only Durable Object. It decides what to refresh, and stores and processes events. It never fetches feeds itself, because Google might block its location.
- `src/worker/bookwhen.ts` has the rules for events that organisers copy or move.
- `src/site/` has the pages, which `scripts/build.ts` turns into static files in `dist/`.
- Adding a feed needs its `ICS_URL_*` secret added in Cloudflare too. If it's missing, the log says "Missing secret", and the page says that it couldn't load those events.

Things that are easy to break:

- **Keep heavy work out of the Worker.** The free plan gives it 10 ms of CPU time per request, and just reading several feeds as text used more than that. The Durable Object gets far more in practice.
- **Durable Object work must be split into small steps,** with `#stepSaved()` between them. The free plan might limit each run to 10 ms of CPU time.
- **Write as few Durable Object rows as possible.** Everything in the Cloudflare account shares a daily limit, and the site stops working if we exceed it. The [spec](docs/spec.md#free-plan-limits) says what writes them. Every deployment processes all events again, so that must only write what's different.
- **To change a database, never edit the SQL that created it,** once production has run it, because existing databases won't run it again. Add a step to `src/worker/upgrades.ts`. The D1 history in `src/worker/history.ts` has no such steps yet, so it would need them.
- **The Durable Object can lose its memory whenever it's idle for 10 seconds.** Tests don't do that unless they call `restart()`.
- **Never return some of a subscription's feeds without the others.** Apps would delete the missing events.
- **Cloudflare's clock doesn't move while code is running,** so code can't time itself.
- **`dist/` isn't rebuilt automatically.** Tests and `wrangler dev` use whatever is there, but `npm test` and `npm run dev` build it first.

## Checking a change

```sh
npm run check   # formatting and types
npm test        # everything, in a minute or two
node --test test/processing.test.ts       # one file
npx playwright test --project=mobile      # only browser tests; build first
```

Tests run the real Worker locally with fake feeds and a fake clock. They must never contact the real feeds, and make up all their events, because this repo is public.

Add a test for anything that matters, and check that it fails when the code is wrong.

To try the site locally, put some `.ics` files in a folder, serve it, and set the addresses in `.dev.vars`:

```sh
python3 -m http.server 9999 --bind 127.0.0.1 --directory /tmp/fixtures &
echo ICS_URL_BRISTOL_MANUAL=http://127.0.0.1:9999/sample.ics >> .dev.vars
npm run dev
curl 'http://localhost:8787/events/bristol.json?refresh='
curl 'http://localhost:8787/cdn-cgi/handler/scheduled'   # run the timer
```

If `ICS_URL_*` variables are already set in your shell, `.dev.vars` still wins.
