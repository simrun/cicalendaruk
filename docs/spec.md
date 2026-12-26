# CICalendar.UK spec

How the site should work, and why. This is a living document: keep it matching the code, and list any differences in [Current state](#current-state).

It's our best current understanding, not a contract. If you learn something during implementation that changes the best design, change the design, then update this file and add an entry to the [decision log](decisions.md). Each section gives its reasoning so you can tell whether it still applies.

Labels: **(unverified)** means nobody has tested it yet. **(proposed)** means the maintainers haven't reviewed it yet.

## Current state

As of 26 December 2026, **none of this is built**, except the Compression Rule. The live site is a Next.js app on Cloudflare Pages, described in [AGENTS.md](../AGENTS.md). It differs from this spec in these ways:

| Today                                                                                                                                             | Intended                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Next.js on Pages, with 759 npm packages                                                                                                           | Plain TypeScript on Workers, with few packages   |
| Every visit and subscription fetches from Google or Bookwhen                                                                                      | Serve a stored copy, refreshed in the background |
| If Google blocks us, events are missing                                                                                                           | Show the last good copy                          |
| London subscriptions are merged by [an Apps Script](https://github.com/johnmellor/GAS-ICS-Sync), which can delete events if it can't fetch a feed | Merge all regions ourselves                      |
| Bookwhen events disappear after about 3 months, except in the merged London calendar                                                              | Keep every event forever                         |
| The browser parses ICS files                                                                                                                      | The browser gets a short JSON list               |
| No automated tests                                                                                                                                | Tests cover everything users do                  |

## Goals

1. **Little maintenance.** Volunteers run this with little spare time. Security updates should need no attention.
2. **Events are always shown**, even when Google or Bookwhen blocks us.
3. **Organisers see their edits almost immediately.**
4. **No event history is lost.**
5. **Free to run**, comfortably within Cloudflare's free plan.
6. **Existing subscriptions never break.**

Not goals: editing events on this site, user accounts, or replacing Google Calendar and Bookwhen as the places organisers enter events.

## Overview

```mermaid
flowchart TD
    sources["Google Calendar and Bookwhen"]
    worker["<b>Worker</b><br>runs near each visitor, or on a timer"]
    object["<b>Durable Object</b><br>one instance: compares, filters, merges, stores"]
    history[("<b>D1 database</b><br>private history, append-only")]
    users["Website (HTML, JSON) and calendar apps (ICS)"]

    sources -->|feeds| worker
    worker -->|feed text| object
    object -->|ready output| worker
    object -->|changes| history
    worker --> users
```

- **The Worker fetches; the Durable Object doesn't.** Google blocks some of Cloudflare's shared IP addresses, in bursts, and different Cloudflare locations have different addresses. A Durable Object runs in one place, so if that place were blocked, everything would be. The Worker runs near each visitor.
- **There is one Durable Object**, so one place decides which feeds need refreshing and nothing can conflict. Traffic is far below what one can handle.
- **Pages are static files**, which are free and keep working if the Worker's daily limit is reached.

### Why not something simpler?

- **Static files rebuilt on a timer:** edits would take up to a full interval to appear, and we couldn't fetch from visitors' locations.
- **Workers KV:** the free plan allows 1,000 writes a day, and changes can take a minute to reach other locations. An attempt in April 2026 (`5a0605b`) was reverted, almost certainly because the KV binding was missing from `env.production` in `wrangler.toml`.
- **The Google Calendar API:** it might avoid the blocks, but Bookwhen would still need ICS, and two mechanisms are harder to maintain than one. Reconsider if blocks get much worse.
- **Next.js on Workers:** supported, but it's a lot of dependencies and security updates for a few simple pages.

## Refreshing feeds

| Trigger                               | Refreshes a feed if its copy is older than     |
| ------------------------------------- | ---------------------------------------------- |
| Someone opens a calendar page         | 1 minute                                       |
| Timer                                 | 30 minutes                                     |
| A calendar app fetches a subscription | 31 minutes, meaning the timer didn't manage it |

- **The stored copy is always served immediately.** On a page, the new version replaces it a second or two later if anything changed.
- **The Durable Object hands out the work.** Every request already reads from it, so it can ask that request's Worker to refresh a feed in the background. It asks only one at a time per feed, and at most once a minute.
- **If a location is blocked,** it isn't asked again for a while, and the next request from another location gets a turn. `request.cf.colo` gives the location. This achieves what random delays between locations would, without waiting. In December 2026, `.ics` requests came through at least 4 locations every hour, typically 8.
- **The timer runs every 5 minutes and refreshes whichever feeds are due,** so one run never handles them all. We can't choose where it runs.
- **Responses must be complete calendars.** Google sometimes returns a CAPTCHA page, sometimes with a success status. Anything without both `BEGIN:VCALENDAR` and `END:VCALENDAR` counts as a failure and never replaces a good copy.
- **If a copy is more than an hour old, the page says so,** such as "Showing events from 14:05".

Expected load is about 720 fetches a day for the 10 current feeds, or 1,060 for all 17 planned ones. Today's site makes 800–900.

## Processing a feed

Fully parsing the London feeds takes 60–130 ms of CPU. The free plan allows Workers 10 ms per request. Durable Objects have been allowed far more in practice (John ran 300 requests of 70–250 ms), but Cloudflare's docs are ambiguous: they give a 30-second limit, and also say Workers limits apply. So **we use the extra time but must not depend on it.**

### Only parse what changed

1. Split the text into events, grouped by `UID`, so a series is handled together with its changed dates.
2. Compare each group with the stored text, ignoring order and `DTSTAMP`.
3. Parse only the groups that differ, using `ical.js`.

**Why ignore `DTSTAMP`?** In these feeds it records when the file was generated, not when the event was edited, so it can change on every fetch. Comparing it would make every event look new. Google also shuffles the order.

If the timezone definitions or other text outside the events change, reprocess the whole feed.

In a prototype on Cloudflare's local runtime, checking an unchanged feed took about 2.5 ms and one with 3 edits took 4–5 ms. These need confirming on Cloudflare itself.

### Work in small, saved steps

Large jobs, such as the first import, a new filter or a big change, mark events as needing work and then process about 10 at a time (roughly 5–6 ms).

- **Save after every batch, and keep going** for up to about 200 ms of work per run. Schedule a Durable Object alarm for whatever is left.
- **If Cloudflare stops a run early, finished batches are kept.** The alarm retries and continues from there. So if the limit fell to 10 ms, big jobs would take more runs instead of failing.
- **Save the raw text before processing it,** so a stopped run doesn't need another fetch.
- **Count batches, not time.** On Cloudflare the clock doesn't move while code is running, so the code can't measure its own CPU use.
- **`await` storage between batches.** Writes with no `await` between them are saved as a single unit, so a stopped run could lose them all.
- **Schedule the alarm before starting,** and reschedule it in the handler: Cloudflare retries a failed alarm only 6 times.

Saving progress after a CPU limit is **(unverified)**, because the local runtime doesn't enforce the limit. The tests should simulate it by aborting partway through.

**Cold starts:** the first update after a restart took very roughly 10–30 ms, as the code isn't optimised yet. The same steps help, since each retry resumes where the last stopped, but only if a single step fits within the limit. Cloudflare also tolerates occasional overruns.

## Storage

### Live data (Durable Object, SQLite)

For serving the site. It can be rebuilt from the history below.

- One row per feed with its current events, their expanded dates, and when it was last checked and changed. Storing whole feeds took half the CPU of rebuilding one large merged file on every edit.
- Past events that have left their feed, in separate rows so they're rarely rewritten.
- Rows can't exceed 2 MB.

### History (D1)

A private, append-only record of every change to every feed. Once Bookwhen drops an event, our copy may be the only one, so it needs protecting from bugs in the serving code.

- **Each row** is one event added, changed or removed: when, which feed, its `UID`, and its full ICS text. This is enough to reconstruct any feed at any time.
- **Append-only:** database triggers reject updates and deletes, so a bug can't rewrite history. An administrator could still remove the triggers on purpose.
- **No change is lost if D1 is down.** The Durable Object saves each change to an outbox along with the live data, and clears it once D1 confirms. Each change has a unique ID, so retrying can't duplicate it.
- **Private:** the website has no route to it. Administrators can query it in the Cloudflare dashboard, and coding agents with a read-only API token.
- **Removing personal data:** organisers may ask us to erase something they deleted. That's a deliberate manual step: drop the trigger, redact the row, restore the trigger. Record that it was done, but not what was removed.

Why D1: it's separate from the Durable Object, free up to 500 MB per database, and easy to query. R2 can lock files against deletion, but isn't enabled on the account and is harder to search. A private Git repo would need the site to hold a write token.

D1 can only be restored to points in the last 7 days on the free plan, so an occasional export elsewhere is worth considering.

## When events disappear

| What happened                                   | What we do                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Bookwhen event vanishes at about 3 months old | It expired. Keep showing it                                                                                                                      |
| A Bookwhen event vanishes sooner                | The organiser removed it. Hide it                                                                                                                |
| A Google event vanishes, whatever its age       | The organiser removed it. Hide it. We've seen no age limit on Google's feeds: London's goes back to August 2024, just after the site was created |
| Every event vanishes from a feed                | Probably a problem with the feed. Keep showing them                                                                                              |

Hidden events stay in the history.

The last rule doesn't count events that expired. If the feed is still empty after 7 days, hide its events **(proposed)**: feeds can be empty for good reason, as London's Moving Stillness feed was in December 2026, and nobody should have to step in when an organiser cancels their only event.

If only some events vanish, we trust the feed, however many it is. The history makes it possible to restore them.

## Alerts

The site emails the maintainers when:

- every event vanishes from a feed
- many events vanish from a feed at once, but not all: to begin with, at least 5 and a quarter of the feed
- a feed hasn't refreshed for 24 hours
- changes aren't reaching the history database

It sends one email per problem, not one per attempt. [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) is free for sending to verified addresses. It needs `cicalendar.uk` onboarded under Email Sending, and each maintainer's address verified. Keep those addresses out of this public repo.

This can't report the site being completely down.

## Website

- **Data:** each region's page loads one JSON list of titles, times, links and feeds, with repeating events already expanded.
  - Descriptions are 75% of the London ICS and the calendar doesn't show them. The server uses them to find each event's link, then leaves them out.
  - Expanding repeats on the server means one implementation, and about 25 KB less JavaScript. The cost is a slightly longer list, and choosing how far ahead to go: 13 months for repeating events, and no limit for others.
  - With all history since May 2024, London is about 244 KB, or 31 KB compressed.
- **FullCalendar** displays JSON exactly as it does ICS: a comparison of 8 feeds over 30 months, in London and New York time zones, found no differences.
- **Times:** send UK local times. Today, visitors abroad see repeating events in UK time but most one-off Google events in their own time zone, because Google writes the two differently.
- **Keep the look and behaviour,** especially the responsive mobile layout in `fullcalendar.css`.
- **History:** visitors can page back through everything we have.

## Subscriptions

**Never drop support for one of these URLs.** Calendar apps are subscribed to them.

| URL                                           | Contents                                 |
| --------------------------------------------- | ---------------------------------------- |
| `/subscribe.ics?london=all`                   | London                                   |
| `/subscribe.ics?london=all&restofuk=multiday` | London and rest of UK                    |
| `/subscribe.ics?bristol=all`                  | Bristol                                  |
| `/subscribe.ics?brighton=all`                 | Brighton                                 |
| `/subscribe.ics?gloucestershire=all`          | Stroud and Gloucestershire               |
| `/subscribe.ics?southwest=all`                | Bristol, plus Stroud and Gloucestershire |

- **Any other parameters return 404,** so we can add options later without changing what existing URLs mean.
- **`restofuk=multiday` doesn't check length.** Organisers police this themselves, and it has worked: of 13 events, only one arguably didn't belong.
- **They go back 13 months.** London would be about 860 KB before compression, half its current size. Google and Bookwhen events go back equally far.
- **Never return a partial calendar as a success.** Apps would treat missing events as deleted. With no stored copy at all, return a 5xx error.
- **Output is stable:** the same events give the same file, so apps can skip downloading it if they support `ETag` **(unverified for Apple)**. Events need a `DTSTAMP`, so use the time the event last changed.
- **Event IDs will change** for London when we stop using the Apps Script. Subscriptions are read-only copies, so we expect apps to swap the old events for the new **(unverified on iOS)**. Ask someone with an iPhone to subscribe to staging before and after. If it causes duplicates, map the roughly 140 current and future events to their old IDs.
- **Compression** comes from a Cloudflare rule, described in the [README](../README.md#cloudflare-settings).

## Regions, feeds and filters

One typed config file lists every region, its feeds, colours, and optional filters. Adding a feed should mean editing that file and adding its `ICS_URL_*` secret. Regions can have special cases; don't force them into a common shape if code is clearer.

```ts
interface CalendarEvent {
  title: string;
  description: string;
  location: string;
  url?: string;
  start: Date;
  end: Date;
  days: number; // A daily series counts as multi-day.
  recurring: boolean;
  feed: FeedName;
}
type Filter = (event: CalendarEvent) => boolean; // true = show
```

- **No filters are needed yet.** They must be easy to add: likely uses are hiding events in other cities or countries, or that aren't Contact Improvisation.
- **Events are stored unfiltered,** so changing a filter also applies to history.
- **The rest of UK feed appears only on the London calendar.** It isn't maintained enough for its own page yet.
- **Feed URLs are secrets.** Never log or display them.

## Dependencies and updates

- **At runtime:** FullCalendar in the browser, `ical.js` in the Durable Object, and nothing else unless it clearly earns its place.
- **For development:** TypeScript, Wrangler and test tools. Node only runs builds and tests; Cloudflare maintains what runs in production.
- **Dependabot updates merge and deploy by themselves when all tests pass.** The tests are therefore the only safety net, so treat gaps in them as production risks.
- **Failed updates should email the maintainers, and need dealing with within 90 days.** Dependabot [pauses all updates](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-updates-stopped), including security ones, if one of its pull requests stays open that long and no user has acted on any of them. Automatic merges may not count as a user acting.
- **Wait a few days before taking new releases,** except security fixes, since malicious releases are usually caught quickly **(proposed)**.

## Tests

Everything a user does should have an automated test. Tests use saved sample feeds and a fake Google that can return CAPTCHAs, errors and cut-off files. They must never contact the real feeds.

- Viewing each region, on desktop and mobile, and opening an event
- Every subscription URL, and rejecting unknown ones
- An organiser adding, editing and deleting events, including one date of a series
- Google blocking one location, then all of them, then recovering
- Bookwhen expiry, deletions, and some or all of a feed's events vanishing
- Incremental updates giving the same result as a full rebuild
- Work being interrupted partway and resumed
- History recording every change, including while D1 is down
- Filters, UK clock changes, and all-day and multi-day events
- The table of [subscription URLs](#subscriptions) matching the code: read the URLs from this file, check that each one works, and check that the code supports no others

## Staging and deployment

- Pushing to `main` deploys to production. Other branches get their own [Worker Preview](https://developers.cloudflare.com/workers/previews/), with its own Durable Object. They need a separate D1 database, so testing never touches the real history.
- Timers don't run in previews, so staging needs another way to trigger one.

### Free plan limits

| Resource                | Free limit          | Expected                                 |
| ----------------------- | ------------------- | ---------------------------------------- |
| Worker requests         | 100,000 a day       | under 10,000 a day                       |
| Durable Object requests | 100,000 a day       | a few thousand a day                     |
| Durable Object storage  | 5 GB                | a few MB                                 |
| D1 storage              | 500 MB per database | estimated under 50 MB a year; measure it |
| Bandwidth               | no charge           | was about 1 GB a day before compression  |

## Moving from the current site

**Keep the rewrite off `main` until step 5.** Cloudflare Pages builds the live site from `main`, so merging earlier would break it or block urgent fixes. Pages previews of the rewrite's branch will probably fail once Next.js is removed, which is harmless.

1. Build it with tests, using sample feeds.
2. Deploy to staging, and compare every page and subscription URL with the live site.
3. Import past events from the merged London calendar, which has the only known copy of about 750. Nearly all link to their Bookwhen page, so they can be matched to the right feed.
4. Set up alert emails. **Remind John to add and verify his email address.**
5. Send some live traffic to the Worker using a temporary route, then move the domain. Removing the route returns traffic to Pages.
6. Leave the old site ready to switch back to for a couple of weeks.
7. Turn off the Apps Script. **Never delete its Google calendars.**
8. Tidy the documents, so there's less to go out of date: delete this section and anything here that the tests already cover, and cut the architecture section of `AGENTS.md` down to what would surprise someone reading the code.

Start archiving as early as possible, even before the new site is live: Brighton's past events are being lost as they expire.

## Open questions

- Which events outside the UK or a feed's region should be shown? This needs discussing with organisers.
- When should rest of UK get its own page?
- Should pages keep Tailwind, or use plain CSS to save dependencies?
- How should an event that appears in two feeds be shown?
