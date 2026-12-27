# CICalendar.UK spec

How the site should work, and why. This is a living document: keep it matching the code, and list any differences in [Current state](#current-state).

It's our best current understanding, not a contract. If you learn something during implementation that changes the best design, change the design, then update this file and add an entry to the [decision log](decisions.md). Each section gives its reasoning so you can tell whether it still applies.

Labels: **(unverified)** means nobody has tested it yet. **(proposed)** means the maintainers haven't reviewed it yet.

## Current state

As of 26 December 2026, **the live site is still the old one**: a Next.js app on Cloudflare Pages, built from `main`. The rewrite is a prototype on the branch `claude/affectionate-knuth-49d99f`. It covers everything here except:

- **Alert emails** are ready, but the domain and addresses aren't set up in Cloudflare.
- **Past events** haven't been imported. The importer is ready: `scripts/import-past-events.ts`.
- **Dependency updates** are set up, but only take effect once they're on `main`.
- **Backups** are ready, but the private repo doesn't exist yet.
- **Production** isn't configured. `wrangler.jsonc` only describes staging.
- Things marked **(unverified)**.

What the rewrite changes for people using the site:

| Today                                                                                                                                             | After                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Every visit and subscription fetches from Google or Bookwhen                                                                                      | Serve a stored copy, refreshed in the background |
| If Google blocks the Cloudflare IP address we're using, events are missing                                                                        | Show the last good copy                          |
| London subscriptions are merged by [an Apps Script](https://github.com/johnmellor/GAS-ICS-Sync), which can delete events if it can't fetch a feed | Merge all regions ourselves                      |
| Bookwhen events disappear after about 3 months, except in the merged London calendar                                                              | Keep every event forever                         |
| West of the UK, month titles are a month behind                                                                                                   | Titles are right everywhere                      |

## Goals

1. **Little maintenance.** Volunteers run this with little spare time. Security updates should need no attention.
2. **Events are always shown**, even when Google or Bookwhen blocks the Cloudflare location handling a request. This isn't aimed at us: Cloudflare customers share IP addresses, so other customers' scraping or attacks can get an address we're using blocked.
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

- **The Worker fetches; the Durable Object doesn't.** Google blocks some of Cloudflare's shared IP addresses, in bursts, because of what other customers do with them. Different Cloudflare locations have different addresses, so usually only some are blocked. A Durable Object runs in one place, so if that place were blocked, everything would be. The Worker runs near each visitor.
- **There is one Durable Object**, so one place decides which feeds need refreshing and nothing can conflict. Traffic is far below what one can handle.
- **Pages are static files**, which are free and keep working if the Worker's daily limit is reached.

### Why not something simpler?

- **Static files rebuilt on a timer:** edits would take up to a full interval to appear, and we couldn't fetch from visitors' locations.
- **Workers KV:** the free plan allows 1,000 writes a day, and changes can take a minute to reach other locations. An attempt in April 2026 (`5a0605b`) was reverted, almost certainly because the KV binding was missing from `env.production` in `wrangler.toml`.
- **The Google Calendar API:** it might avoid the blocks, but Bookwhen would still need ICS, and two mechanisms are harder to maintain than one. Reconsider if blocks get much worse.
- **Next.js on Workers:** supported, but it's a lot of dependencies and security updates for a few simple pages.

## Refreshing feeds

| When                                  | Refreshes a feed if its copy is older than     |
| ------------------------------------- | ---------------------------------------------- |
| Someone opens a page or returns to it | 10 seconds                                     |
| Every 5 minutes, on a timer           | 30 minutes                                     |
| A calendar app fetches a subscription | 45 minutes, meaning the timer didn't manage it |

So copies are normally at most 35 minutes old, or 45 if many feeds are due at once, however recently someone opened a page.

- **The stored copy is always served immediately.** On a page, the new version replaces it a second or two later if anything changed.
- **Pages ask twice:** first for the stored copy, then to refresh it. The second reply waits for the refresh, and leaves out the events if they haven't changed. So the page always knows whether it's up to date, without having to guess how long to wait.
- **A refresh finishes even if the visitor leaves,** because the Worker passes it to `waitUntil`. Otherwise Cloudflare may cancel it, which wastes that visitor's location and delays anyone else from trying. This worked on staging. The local runtime doesn't cancel work when a visitor disconnects, so the test only imitates that.
- **Reloading once after an edit is enough.** If a feed was fetched just before a page asked, it's too soon to fetch again, so the copy might not have an edit that was just made. The page then asks once more, as soon as it's allowed. A copy's age counts from when its fetch started, since it might not have later edits.
- **Old events are never sent as if they were new.** Changes take a moment to process after they're saved, so the store records separately when it last got a copy of each feed, and which copy it's sending. A visitor waits for the second to catch up, for up to 10 seconds.
- **The Durable Object hands out the work.** It tells the Worker handling a request which feeds to refresh, if any. It asks only one at a time per feed, and at most once every 10 seconds.
- **If a location fails to fetch a feed,** it isn't asked for that feed again for 15 minutes, and the next request from another location gets a turn straight away. `request.cf.colo` gives the location. This achieves what random delays between locations would, without waiting. In December 2026, `.ics` requests came through at least 4 locations every hour, typically 8.
- **The timer runs every 5 minutes and refreshes up to 3 feeds that are due,** so one run never handles them all. We can't choose where it runs.
- **Responses must be complete calendars.** Google sometimes returns a CAPTCHA page, sometimes with a success status. Anything without both `BEGIN:VCALENDAR` and `END:VCALENDAR` counts as a failure and never replaces a good copy.
- **If a copy is still more than an hour old after trying to refresh it, the page says so,** such as "Showing events from 14:05".

Expected load is about 720 fetches a day for the 10 current feeds, or 1,060 for all 17 planned ones. Today's site makes 800–900.

## Processing a feed

Fully parsing the London feeds takes 60–130 ms of CPU. The free plan allows Workers 10 ms per request. Durable Objects have been allowed far more in practice (John ran 300 requests of 70–250 ms), but Cloudflare's docs are ambiguous: they give a 30-second limit, and also say Workers limits apply. So **we use the extra time but must not depend on it.**

### Only parse what changed

1. Split the text into events, grouped by `UID`, so a series is handled together with its changed dates.
2. Compare each group with the stored text, ignoring order and `DTSTAMP`. Store the ones that differ.
3. Parse only the groups that differ, using `ical.js`.

**Why ignore `DTSTAMP`?** In these feeds it records when the file was generated, not when the event was edited, so it can change on every fetch. Comparing it would make every event look new. Google also shuffles the order.

**Look up time zones by name instead of using the feed's definitions.** Bookwhen's only start from the most recent clock change, so they give the wrong time for older events. It also means that changes to them don't matter.

On staging, checking a feed that hasn't changed takes about 2 ms.

### Keep heavy work out of the Worker

Its 10 ms limit matters more than the Durable Object's, since Cloudflare's docs are clear about it. Refreshing all 7 London feeds in one request first took 8–14 ms on staging, mostly for unzipping them and converting them to text. So the Worker asks for feeds uncompressed, and passes them to the Durable Object without reading them. That averages about 6 ms: 16 samples took 4–12 ms, with one over 10. Other requests take 0–5 ms.

Cloudflare tolerates occasional overruns. If it did stop a refresh, the page would still show its stored events.

If a page ever needs more feeds than that, it could ask for a few at a time in separate requests.

### Work in small, saved steps

Large jobs, such as the first import, a new filter or a big change, mark events as needing work and then process about 10 at a time (roughly 5–6 ms).

- **Save after every batch, and keep going** for up to about 200 ms of work per run. Schedule a Durable Object alarm for whatever is left.
- **If Cloudflare stops a run early, finished batches are kept.** The alarm retries and continues from there. So if the limit fell to 10 ms, big jobs would take more runs instead of failing.
- **Save changed events before processing them,** about 40 at a time, so a stopped run doesn't need another fetch.
- **Keep serving the previous version of a feed until all of its changes are ready,** so nobody sees half of them.
- **Process everything again after each deployment,** in case the code, filters or regions changed. Nobody has to remember to trigger it.
- **Count batches, not time.** On Cloudflare the clock doesn't move while code is running, so the code can't measure its own CPU use.
- **`await` storage between batches.** Writes with no `await` between them are saved as a single unit, so a stopped run could lose them all.
- **Schedule the alarm before starting,** and reschedule it in the handler: Cloudflare retries a failed alarm only 6 times.

Cloudflare sometimes logs an alarm as `canceled`, probably because another job rescheduled it just as it was starting. That's harmless, since the rescheduled one does the same work, but Cloudflare's metrics count it as an error.

Saving progress after a CPU limit is **(unverified)**, because the local runtime doesn't enforce the limit. The tests simulate it by aborting the Durable Object after every step.

**On staging**, the first load of every feed took up to 119 ms in one call, and Cloudflare didn't stop it.

**Cold starts:** the first update after a restart took very roughly 10–30 ms, as the code isn't optimised yet. The same steps help, since each retry resumes where the last stopped, but only if a single step fits within the limit. Cloudflare also tolerates occasional overruns.

## Storage

### Live data (Durable Object, SQLite)

For serving the site. It can be rebuilt from the history below, using `scripts/restore-history.ts`.

- One row per event, with its original text and its expanded dates.
- For each region and feed, all of its events joined together, ready to send. A request only reads these, which matters because the free plan allows 5 million rows read a day and London alone has over 1,000 events. After an edit, only that feed is joined again.
- Past events that have left their feed are joined separately, so they're rarely rewritten.
- Rows can't exceed 2 MB, so large feeds are split.
- Events that organisers removed are deleted. They're still in the history.

### History (D1)

A private, append-only record of every change to every feed. Once Bookwhen drops an event, our copy may be the only one, so it needs protecting from bugs in the serving code.

- **Each row** is one event added, changed, removed, expired or imported: when, which feed, its `UID`, and its full ICS text if that changed. This is enough to reconstruct any feed at any time.
- **The Durable Object creates the table and triggers itself,** so there are no separate database migrations to run.
- **Restoring:** `scripts/restore-history.ts` rebuilds a site's events from a history, including expired and imported ones but not removed ones. The history can be another site's, and is copied too. So a history isn't always in order: sort it by time. Events that the site already has are kept, as they're probably newer. It also checks the site's own history, so that it doesn't bring back events that organisers have since removed. Tests check that a wiped site gives identical pages and subscriptions afterwards.
- **Append-only:** database triggers reject updates and deletes, so a bug can't rewrite history. An administrator could still remove the triggers on purpose.
- **No change is lost if D1 is down.** The Durable Object saves each change to an outbox along with the live data, and clears it once D1 confirms. Each change has a unique ID, so retrying can't duplicate it.
- **Private:** the website has no route to it. Administrators can query it in the Cloudflare dashboard, and coding agents with a read-only API token.
- **Removing personal data:** organisers may ask us to erase something they deleted. That's a deliberate manual step: drop the trigger and set the row's `ics` to an empty string. The site restores the trigger when it next restarts, such as after a deployment. Then do the same in the backup, and remove the old version from its Git history, as [its README](../backup-repo/README.md#erasing-personal-data) explains. Record that it was done, but not what was removed.

Why D1: it's separate from the Durable Object, free up to 500 MB per database, and easy to query. R2 can lock files against deletion, but isn't enabled on the account and is harder to search. A private Git repo would need the site to hold a write token.

#### Backup

D1 can only be restored to points in the last 7 days on the free plan, and can't be restored at all if someone deletes the database. So a workflow in a **private** GitHub repo adds new rows to text files there every week. [`backup-repo/`](../backup-repo/README.md) has that repo's files, and explains how to set it up.

- **It fails rather than lose anything.** It compares every row already backed up with the database. If any is missing or different, it changes nothing, and GitHub emails whoever last changed the schedule.
- **Each site has its own folder,** tied to one database, so staging and production can't be mixed.
- **It only needs a token that can read D1.** Cloudflare's own export needs one that can write, and blocks the database while it runs.

## When events disappear

| What happened                                           | What we do                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Bookwhen event vanishes over 30 days after it started | It expired. Keep showing it                                                                                                                      |
| A Bookwhen event vanishes sooner                        | The organiser removed it. Hide it                                                                                                                |
| A Google event vanishes, whatever its age               | The organiser removed it. Hide it. We've seen no age limit on Google's feeds: London's goes back to August 2024, just after the site was created |
| A feed becomes completely empty                         | Probably a problem with the feed. Keep showing its events                                                                                        |

Hidden events stay in the history.

**Why 30 days?** We can only guess why a Bookwhen event vanished. Bookwhen currently drops events after 3 calendar months, but it doesn't document that, and could change it. Organisers rarely delete an event a month after it happened, and showing one by mistake does less harm than losing history. We count from when the event's last date started, because we don't know whether Bookwhen counts from the start or the end **(unverified)**, and some last over two weeks.

The last rule doesn't count events that expired. If every event vanishes but others replace them, we trust the feed. If the feed is still empty after 7 days, hide its events: feeds can be empty for good reason, as London's Moving Stillness feed was in December 2026, and nobody should have to step in when an organiser cancels their only event.

If only some events vanish, we trust the feed, however many it is. The history makes it possible to restore them.

## Alerts

The site emails the maintainers when:

- a feed becomes empty
- 20 or more events vanish from a feed at once, but not all. Smaller numbers are likely to be a teacher editing a term's events
- a feed hasn't refreshed for 24 hours
- changes aren't reaching the history database for an hour
- an event can't be read

It sends one email per problem, not one per attempt. Each says whether it's about the live site or staging. Previews don't send any.

[Cloudflare Email Service](https://developers.cloudflare.com/email-service/) is free for sending to verified addresses. Emails come from `alerts@cicalendar.uk`, so the domain needs onboarding under Email Sending, and each maintainer has to verify their address. The addresses go in the Worker's `ALERTS_TO` secret, separated by commas. Keep them out of this public repo. Until that's set, alerts wait.

To check that it works, `scripts/send-test-alert.ts` sends a test and reports any problem.

This can't report the site being completely down.

## Website

- **Data:** each region's page loads one JSON list of titles, times, links and feeds, with repeating events already expanded.
  - Descriptions are 75% of the London ICS and the calendar doesn't show them. The server uses them to find each event's link, then leaves them out.
  - Expanding repeats on the server means one implementation, and about 25 KB less JavaScript. The cost is a slightly longer list, and choosing how far ahead to go: 13 months for repeating events, and no limit for others.
  - With all history since May 2024, London is about 244 KB, or 31 KB compressed.
- **FullCalendar** displays our JSON exactly as the old site displays ICS. Comparing every event shown on `/london`, `/southwest` and `/brighton` over 34 months, using the same copies of the real feeds, found one difference: a series that goes further ahead than 13 months.
- **Links** must start with `https:`, so that a feed can't run code on our site. We change `http:` ones to `https:`. They come from the event's URL, location or description.
- **Times:** send UK local times. Today, visitors abroad see repeating events in UK time but most one-off Google events in their own time zone, because Google writes the two differently.
- **Keep the look and behaviour,** especially the responsive mobile layout in `fullcalendar.css`.
- **History:** visitors can page back through everything we have.

## Subscriptions

**Never drop support for a subscription URL we've shipped.** Calendar apps are subscribed to them.

- **The code holds the only list of them.** Today that's `src/app/subscribe.ics/route.ts`; the rewrite should replace its logic with one plain list. Comments there must say never to remove an entry, and to check with a maintainer before adding one, because we'd have to support it forever.
- **Any other parameters return 404,** so we can add options later without changing what existing URLs mean.
- **`restofuk=multiday` doesn't check length.** Organisers police this themselves, and it has worked: of 13 events, only one arguably didn't belong.
- **They include every event we know of.** With all history, London & UK is about 1,655 KB, or 208 KB compressed. On the old site it was 1,752 KB, or 360 KB compressed.
- **Never return a partial calendar as a success.** Apps would treat missing events as deleted. With no stored copy at all, return a 5xx error.
- **Output is stable:** the same events give the same file, so apps can skip downloading it if they support `ETag` **(unverified for Apple)**. Events need a `DTSTAMP`, so use the time the event last changed.
- **Leave out a feed's own time zone definitions,** except for zones other than London, and send a complete one for London.
- **Event IDs will change** for London when we stop using the Apps Script. Subscriptions are read-only copies, so we expect apps to swap the old events for the new **(unverified on iOS)**. Ask someone with an iPhone to subscribe to staging before and after. If it causes duplicates, map the roughly 140 current and future events to their old IDs.
- **Compression** comes from a Cloudflare rule, described in the [README](../README.md#cloudflare-settings).

### Single feeds for other websites

Other websites import some of our feeds from `/feeds/<name>.ics`. In a week of December 2026, these were DanceResource (danceresource.org, about 80 requests a day for 8 feeds) and ConsciousDance (barefoot.dance, 6 a day for 6 feeds). The old site fetched from Google or Bookwhen each time. Now they work like subscriptions: they come from the stored copies, include every event, and return an error rather than an incomplete calendar.

`src/config.ts` lists the 9 that are used, separately from the feeds themselves, so that adding a feed doesn't commit us to another address.

## Regions, feeds and filters

One typed config file, `src/config.ts`, lists every region, its feeds, colours, and optional filters. Adding a feed should mean editing that file and adding its `ICS_URL_*` secret. Regions can have special cases; don't force them into a common shape if code is clearer.

A filter is a function that takes an event and returns whether to show it. `src/config.ts` defines what it can check. Filters belong to a feed within a region, so the same feed can be filtered differently on two pages.

- **Unfinished copies are hidden.** When an organiser duplicates a Bookwhen event, the copy is in the feed until they rename it, dated about now and called "Copy of: …" or "Copy 2 of: …". We don't show them or put them in subscriptions, but we do keep them in the history.
- **No other filters are needed yet.** They must be easy to add: likely uses are hiding events in other cities or countries, or that aren't Contact Improvisation.
- **Events are stored unfiltered,** so changing a filter also applies to history.
- **The rest of UK feed appears only on the London calendar.** It isn't maintained enough for its own page yet.
- **Feed URLs are secrets.** Never log or display them.

## Dependencies and updates

- **At runtime:** FullCalendar in the browser, `ical.js` in the Durable Object, and nothing else unless it clearly earns its place.
- **For development:** TypeScript, Wrangler, esbuild, Prettier and Playwright. Pages use plain CSS, not Tailwind. Tests use Node's own test runner and Wrangler's test harness. Node only runs builds and tests; Cloudflare maintains what runs in production.
- **Packages can't run scripts when they're installed,** which is how many malicious ones attack. `.npmrc` turns this off, and nothing needs an exception so far. Packages that visitors or the Worker use are under `dependencies`, and tools are under `devDependencies`.
- **Dependabot updates merge and deploy by themselves when all tests pass.** The tests are therefore the only safety net, so treat gaps in them as production risks.
- **How:** every day, a [workflow](../.github/workflows/merge-dependency-updates.yml) chooses one update that's ready. It runs all the tests on what `main` would become, then merges it if nothing has changed since. That matters because Cloudflare deploys whatever is on `main`, even if tests fail there.
- **Wait 3 days before taking new releases,** since malicious ones are usually caught quickly. Only security fixes for `dependencies` skip this. The workflow goes by the age of the update's newest commit, because Dependabot's own delay never applies to security fixes, and may not cover indirect packages.
- **Failed updates email the maintainers, and need dealing with within 90 days.** The workflow mentions them in a comment, and tries again every two weeks. Dependabot [pauses all updates](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-updates-stopped), including security ones, if one of its pull requests stays open that long and no user has acted on any of them. Automatic merges may not count as a user acting.
- **Only npm packages are covered.** GitHub doesn't let workflows change workflows, so the actions they use need updating by hand.

None of this has run yet **(unverified)**, as GitHub only uses it from `main`. The [launch checklist](#launch-checklist) says what to check.

## Tests

Everything a user does should have an automated test. Tests use saved sample feeds and a fake Google that can return CAPTCHAs, errors and cut-off files. They must never contact the real feeds.

- Viewing each region, on desktop and mobile, and opening an event
- Every subscription and `/feeds` URL, and rejecting unknown ones. Removing one must fail a test
- An organiser adding, editing and deleting events, including one date of a series
- Google blocking one location, then all of them, then recovering
- Bookwhen expiry, deletions, and some or all of a feed's events vanishing
- Incremental updates giving the same result as a full rebuild
- Work being interrupted partway and resumed
- History recording every change, including while D1 is down
- Filters, UK clock changes, and all-day and multi-day events

When adding a test for something important, break the code on purpose to check that the test notices.

## Staging and deployment

- **Production** will deploy when `main` is pushed.
- **Staging is a separate Worker,** `cicalendaruk-staging`, with its own Durable Object, D1 database and secrets. Workers Builds deploys the `staging` branch to it. To try some work there, push it to that branch. It's for testing everything together, including timers.
- **Other branches get a [preview](https://developers.cloudflare.com/workers/previews/)** of that Worker, each with its own address and Durable Object. Timers don't run there, so a feed only refreshes when someone opens a page, a subscription or a `/feeds` address. Previews don't keep a history, so they can't mix their changes with staging's. Their secrets are separate from staging's, under the Worker's Previews settings.
- Search engines are asked not to index `workers.dev` addresses.

### Free plan limits

| Resource                | Free limit            | Expected                                                    |
| ----------------------- | --------------------- | ----------------------------------------------------------- |
| Worker requests         | 100,000 a day         | under 10,000 a day                                          |
| Durable Object requests | 100,000 a day         | a few thousand a day                                        |
| Durable Object storage  | 5 GB                  | a few MB                                                    |
| Durable Object rows     | 100,000 written a day | 4,709 to load everything, then few unless something changes |
| D1 storage              | 500 MB per database   | estimated under 50 MB a year; measure it                    |
| Bandwidth               | no charge             | was about 1 GB a day before compression                     |

## Moving from the current site

**Keep the rewrite off `main` until step 5.** Cloudflare Pages builds the live site from `main`, so merging earlier would break it or block urgent fixes. Pages previews of the rewrite's branch will probably fail once Next.js is removed, which is harmless.

1. Build it with tests, using sample feeds.
2. Deploy to staging, and compare every page and subscription URL with the live site.
3. Copy staging's history to production, using `scripts/restore-history.ts`. Staging has been archiving since 26 December 2026, so it might have events that have since expired. Then import past events from the merged London & UK calendar, which has the only known copy of nearly 700, using `scripts/import-past-events.ts`. It uses the Bookwhen link in each to find the right feed and original ID. A trial run on the calendars of 26 December 2026 found 688 to import, and 3 that it couldn't match. It leaves out [unfinished copies](#regions-feeds-and-filters), which the Apps Script never removed.
4. Set up alert emails. **Remind John to add and verify his email address.**
5. Check staging's logs for `exceededCpu`, which means that Cloudflare stopped something for using too much CPU time. Then send some live traffic to the Worker using a temporary route, then move the domain. Removing the route returns traffic to Pages.
6. Leave the old site ready to switch back to for a couple of weeks. In the first week, look for `exceededCpu` in the Worker's logs.
7. Turn off the Apps Script. **Never delete its Google calendars.**
8. Tidy the documents, so there's less to go out of date: delete this section and anything here that the tests already cover, and cut the architecture section of `AGENTS.md` down to what would surprise someone reading the code.

Start archiving as early as possible, even before the new site is live: Brighton's past events are being lost as they expire.

## Open questions

- Which events outside the UK or a feed's region should be shown? This needs discussing with organisers.
- When should rest of UK get its own page?
- How should an event that appears in two feeds be shown? For now it appears twice, and subscriptions contain both copies with the same ID.
