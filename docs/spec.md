# CICalendar.UK spec

How the site should work, and why. This is a living document: keep it matching the code, and list any differences in [Current state](#current-state).

It's our best current understanding, not a contract. If you learn something during implementation that changes the best design, change the design, then update this file and add an entry to the [decision log](decisions.md). Each section gives its reasoning so you can tell whether it still applies.

Labels: **(unverified)** means nobody has tested it yet. **(proposed)** means the maintainers haven't reviewed it yet.

## Current state

As of 29 December 2026, **cicalendar.uk still runs the old site**: a Next.js app on Cloudflare Pages, deployed from the `old-site` branch. The rewrite is on `main`, which deploys it to `cicalendaruk-production`, but that only has a workers.dev address until step 10 of the [launch checklist](#launch-checklist). It covers everything here except:

- **Past events** are only on staging so far. Production gets them in step 8.
- **Dependency updates** are new, and haven't been through a whole cycle.
- **Backups** run every week, but only of staging until step 11.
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

| When                                  | Refreshes a feed if its copy is older than         |
| ------------------------------------- | -------------------------------------------------- |
| Someone opens a page or returns to it | 10 seconds, or up to a minute if limited, as below |
| Every 5 minutes, on a timer           | 30 minutes                                         |
| A calendar app fetches a subscription | 45 minutes, meaning the timer didn't manage it     |

So copies are normally at most 35 minutes old, or 45 if many feeds are due at once, however recently someone opened a page.

**On staging, the timer only runs every 30 minutes,** so that organisers' calendars don't get twice as many requests. As each run refreshes up to 3 feeds, the 10 feeds take about 1 hour 40 minutes, or up to 2 hours. Opening a page still refreshes its feeds straight away. After a deployment, processing everything again can also wait for the timer, unless someone opens a page first.

- **The stored copy is always served immediately.** On a page, the new version replaces it a second or two later if anything changed.
- **Pages ask twice:** first for the stored copy, then to refresh it. The second reply waits for the refresh, and leaves out the events if they haven't changed. So the page always knows whether it's up to date, without having to guess how long to wait.
- **A refresh finishes even if the visitor leaves,** because the Worker passes it to `waitUntil`. Otherwise Cloudflare may cancel it, which wastes that visitor's location and delays anyone else from trying. This worked on staging. The local runtime doesn't cancel work when a visitor disconnects, so the test only imitates that.
- **Reloading once after an edit is enough.** If a feed was fetched just before a page asked, it's too soon to fetch again, so the copy might not have an edit that was just made. The page then asks once more, as soon as it's allowed. A copy's age counts from when its fetch started, since it might not have later edits.
- **Coming back to an open page checks again,** whether by returning to its tab or by clicking on its window. An organiser might have Google Calendar and our site side by side, so that ours never stops being visible. Pages that are just left open don't check.
- **Old events are never sent as if they were new.** Changes take a moment to process after they're saved, so the store records separately when it last got a copy of each feed, and which copy it's sending. A visitor waits for the second to catch up, for up to 10 seconds.
- **The Durable Object hands out the work.** It tells the Worker handling a request which feeds to refresh, if any. It asks only one at a time per feed, and at most once every 10 seconds. It only remembers this in memory, so a restart can cause an extra fetch.
- **Refreshing over and over is limited,** to protect organisers' calendars, Google and our own [daily limits](#free-plan-limits). Each feed has a token bucket: every refresh takes a token, it holds up to 20, and it gets one back every minute. When a feed has none left, visitors get the stored copy, which is about a minute old at most. From 26 to 28 December 2026, London's busiest 5 minutes had 9 page loads, so normal use shouldn't reach this.
  - **It never delays a feed that's over a minute old,** as that always has a token. So the timer, subscriptions, and visitors retrying after a location was blocked all still work.
  - It's stored as the time when the bucket will next be full, in the same row that each refresh already writes, so it adds no writes. A fetch that fails doesn't take a token, because that location is already avoided.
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

Large jobs are done in steps. Saving changes to a feed takes 10 events at a time, and processing everything again after a deployment takes 25.

**How long that takes** depends on whether the code has already run since the Durable Object started. With staging's real events on a development machine, 10 took about 1.1 ms once it had, and all 921 took about 130 ms. But the first 10 took about 20 ms, because JavaScript is slow until it has been compiled and optimised. Smaller batches wouldn't change that. Cloudflare is slower: on staging, processing all 1,100 or so events and rebuilding every output took just under 480 ms, nearly all in one call. It didn't stop that. From 26 to 28 December 2026, 362 Durable Object calls on staging used more than 10 ms, 44 used more than 100 ms, and the longest used 447 ms. All succeeded. Cloudflare's documents give 30 seconds as the default limit for Durable Objects, but also say that the Workers plan's limits apply, so we don't rely on having more than 10 ms.

- **Save after every batch, and keep going** for up to about 200 ms of work per run. Schedule a Durable Object alarm for whatever is left.
- **If Cloudflare stops a run early, finished batches are kept.** So if the limit fell to 10 ms, big jobs would take more runs instead of failing.
- **Process events as they're saved,** which writes fewer rows than saving them first. When more than 10 change at once, we also keep the feed's text until they're all saved, in case we're [stopped partway](#if-a-large-change-is-stopped-partway).
- **Keep serving the previous version of a feed until all of its changes are ready,** so nobody sees half of them.
- **Process everything again after each deployment,** in case the code, filters or regions changed. Nobody has to remember to trigger it. It only writes results that are different, and two rows to say that it has started and finished. Cloudflare counts changing a secret as a deployment, so this has to be cheap. See the [limit on rows written](#free-plan-limits).
- **If that's stopped partway, take more care.** Normally its position is only in memory, so it has to start again. If the same version had started but not finished, it saves its position after every batch from then on, so that it always makes progress. That writes about 100 more rows. A newer version starts afresh.
- **Count batches, not time.** On Cloudflare the clock doesn't move while code is running, so the code can't measure its own CPU use.
- **`await` storage between batches.** Writes with no `await` between them are saved as a single unit, so a stopped run could lose them all.
- **Schedule the alarm before starting,** and reschedule it in the handler: Cloudflare retries a failed alarm only 6 times.

Cloudflare sometimes logs an alarm as `canceled`, probably because another job rescheduled it just as it was starting. During the import into staging, that was 80 of 161. It's harmless, since the rescheduled one does the same work, and all 688 events still reached the history. But Cloudflare's metrics count it as an error.

Saving progress after a CPU limit is **(unverified)**, because the local runtime doesn't enforce the limit. The tests simulate it by aborting the Durable Object after every step.

#### If a large change is stopped partway

This is when more than 10 events in a feed change at once, such as in its first copy, and Cloudflare stops us before they're all saved.

- **What's saved:** the batches that finished, the feed's new text, and when we fetched it. Each batch saves its events and their entries for the history together. When we last got a complete copy doesn't change yet.
- **What visitors see:** the feed as it was before, on pages and in subscriptions, as neither is rebuilt until every change is saved. If it was the feed's first copy, pages say that they couldn't load those events, and subscriptions that need them return an error.
- **What finishes it:** an alarm, after about 30 seconds. It carries on from the saved text, so nobody has to visit and nothing is fetched again. It uses the time of the original fetch, so the page shows the right age, and events don't count as [late](#copied-and-moved-bookwhen-events) just because we were.
- **If someone fetches a newer copy first,** we use that and forget the older one.
- **Why nothing is lost or recorded twice:** the text is compared with the events that were saved, so those look unchanged, and anything else is still different. As an event and its history entry are saved together, neither can exist without the other. Both versions of an event that moved are also saved together, so that it still looks like a move. If a newer copy is used instead, the history doesn't get any changes that were only in the older one.

**A feed over 1.8 MB can't be kept,** as rows can't exceed 2 MB. The largest is 242 KB. One that large would need another fetch to finish: the next visitor's, or the timer's once our last complete copy is 30 minutes old.

If we're stopped after everything is saved, but before pages and subscriptions are rebuilt, an alarm finishes that too.

#### If saving keeps failing

If we fetched a feed but couldn't save it, that's our fault, not the location's. So the location isn't avoided, and the next request can try straight away. But if saving fails 3 times in a row without getting anywhere, such as because of a bug, we leave that feed for 15 minutes before each new attempt. Otherwise every visit would fetch it again. This is saved, so it survives restarts. After a day, the usual alert says that the feed hasn't updated.

#### What we've measured

**On staging**, the first load of every feed took up to 119 ms in one call, and Cloudflare didn't stop it.

**A stricter limit could still be a problem just after a restart.** Working in steps only helps if one step fits within the limit, and the first is much the slowest. Cloudflare tolerates occasional overruns.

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

- **Each row** is one event added, changed, removed, expired or imported: when, whether it was added [late](#copied-and-moved-bookwhen-events), which feed, its `UID`, and its full ICS text if that changed. This is enough to reconstruct any feed at any time.
- **The Durable Object creates the table and triggers itself,** so there are no separate database migrations to run.
- **Restoring:** `scripts/restore-history.ts` rebuilds a site's events from a history, including expired and imported ones but not removed ones. The history can be another site's, and is copied too. So a history isn't always in order: sort it by time. Events that the site already has are kept, as they're probably newer. It also checks the site's own history, so that it doesn't bring back events that organisers have since removed. Tests check that a wiped site gives identical pages and subscriptions afterwards.
- **Append-only:** database triggers reject updates and deletes, so a bug can't rewrite history. An administrator could still remove the triggers on purpose.
- **No change is lost if D1 is down.** The Durable Object saves each change to an outbox along with the live data, and clears it once D1 confirms. Each change has a unique ID, so retrying can't duplicate it.
- **Private:** the website has no route to it. Administrators can query it in the Cloudflare dashboard, and coding agents with a read-only API token.
- **Bringing back a hidden event:** the organiser puts it back in Google Calendar or Bookwhen, and it reappears at the next refresh. The text of a removed event stays in the history, but there's no tool for restoring just that one, so doing it from there would take manual work.
- **Removing personal data:** someone may ask us to erase something, such as an old event with their name in it. If the event is still in its feed, its organiser has to change or remove it there, or it would come back. The rest is a deliberate manual process, which only administrators can do:

  1. **Find the event** in the site's history database, under **D1** in Cloudflare's dashboard. This shows its feed and ID, for the `<feed>` and `<ID>` below:

     ```sql
     SELECT at, feed, uid, change FROM history WHERE ics LIKE '%part of its title%';
     ```

  2. **Hide it from the site,** if it's a past event that has left its feed but still shows. Otherwise, skip this step and the next. In the dashboard, go to **Durable Objects**, open the site's `CalendarStore`, then **Data Studio**, and enter the name `main` **(unverified)**. Run these, then open the feed's page. The event goes at the next refresh, and calendar apps drop it when they next update.

     ```sql
     DELETE FROM events WHERE feed = '<feed>' AND uid = '<ID>' AND state = 'past';
     UPDATE feeds SET next_output = 0 WHERE name = '<feed>';
     ```

  3. **Record that in the history,** so that restoring the site doesn't bring it back:

     ```sql
     INSERT INTO history (id, at, feed, uid, change)
       VALUES (lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '<feed>', '<ID>', 'removed');
     ```

  4. **Erase it from the history.** If the event is still in its feed, only do this for rows from before its organiser changed it, by adding `AND at < '<time>'`. The site creates the trigger again when it next restarts, such as after a deployment.

     ```sql
     DROP TRIGGER no_update;
     UPDATE history SET ics = '' WHERE feed = '<feed>' AND uid = '<ID>' AND ics IS NOT NULL;
     ```

  5. **Erase it from the backup** too, including from its Git history, as [its README](../backup-repo/README.md#erasing-personal-data) explains.
  6. Record that it was done, but not what was removed.

Why D1: it's separate from the Durable Object, free up to 500 MB per database, and easy to query. R2 can lock files against deletion, but isn't enabled on the account and is harder to search. A private Git repo would need the site to hold a write token.

#### Backup

D1 can only be restored to points in the last 7 days on the free plan, and can't be restored at all if someone deletes the database. So a workflow in a **private** GitHub repo adds new rows to text files there every week. [`backup-repo/`](../backup-repo/README.md) has that repo's files, and explains how to set it up.

- **It fails rather than lose anything.** It compares every row already backed up with the database. If any is missing or different, it changes nothing, and GitHub emails whoever last changed the schedule.
- **Each site has its own folder,** tied to one database, so staging and production can't be mixed.
- **A test fails if a column isn't backed up and restored,** and says what to update. It gets the columns from the database, so new ones are covered. A backup from before a new column would also need changing, or the next one says that every row has changed.
- **It only needs a token that can read D1.** Cloudflare's own export needs one that can write, and blocks the database while it runs.

## When events disappear

| What happened                                           | What we do                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Bookwhen event vanishes over 30 days after it started | It expired. Keep showing it                                                                                                                      |
| A Bookwhen event vanishes because it moved              | See [below](#copied-and-moved-bookwhen-events)                                                                                                   |
| A Bookwhen event vanishes sooner                        | The organiser removed it. Hide it                                                                                                                |
| A Google event vanishes, whatever its age               | The organiser removed it. Hide it. We've seen no age limit on Google's feeds: London's goes back to August 2024, just after the site was created |
| A feed becomes completely empty                         | Probably a problem with the feed. Keep showing its events                                                                                        |

Hidden events stay in the history.

**Why 30 days?** We can only guess why a Bookwhen event vanished. Bookwhen currently drops events after 3 calendar months, but it doesn't document that, and could change it. Organisers rarely delete an event a month after it happened, and showing one by mistake does less harm than losing history. We count from when the event's last date started, because we don't know whether Bookwhen counts from the start or the end **(unverified)**, and some last over two weeks.

The last rule doesn't count events that expired. If every event vanishes but others replace them, we trust the feed. If the feed is still empty after 7 days, hide its events: feeds can be empty for good reason, as London's Moving Stillness feed was in December 2026, and nobody should have to step in when an organiser cancels their only event.

If only some events vanish, we trust the feed, however many it is. If that was a mistake, they reappear once the organiser puts them back.

## Copied and moved Bookwhen events

Organisers often make a new Bookwhen event by copying an old one, or by changing an old one. In the feed, that can look like an event that expired, so without these rules we'd show jams that never happened. The old site did: the Apps Script saved every copy and never removed it, so some Mondays in early 2025 had 13 copies of the same jam. We also mustn't go too far the other way, and lose events that did happen.

The rules are in `src/worker/bookwhen.ts`. They don't apply to Google, which gives events IDs that never change and doesn't drop old ones.

### How Bookwhen behaves

Bookwhen doesn't document any of this. It's what we've observed in its feeds, and in the old site's merged calendar, up to December 2026.

- **An event's ID ends with its start in UK time.** `bwnp-…-ev-sh97-20241109110000` is the event `sh97`, starting at 11:00 on 9 November 2024. So changing the start changes the ID, which looks like one event vanishing and another being added. Changing anything else keeps the ID.
- **Every date in a series shares the middle part,** `sh97` here. Only the start differs.
- **A copy gets a new middle part, and is called "Copy of: …"** until the organiser renames it.
- **A copy starts out with the wrong date.** Some keep the original's, which can be months ago. Others are dated about now: of the 50 "Copy of" events in the merged calendar, 29 were first saved while they were supposedly happening, and the other 21 after they finished. All 29 were exactly an hour long, and started on the hour in which they were added, which looks like Bookwhen's default.
- **Organisers also reuse events.** They copy one that has just happened, then change the original's title and date to make the next one. For example, `sh97` became a different workshop in January 2025, 6 days after it happened. The only thing left on the old date is the "Copy of" event, with exactly the same start. The other example we found was a jam reused after 16 days, which also left a copy.
- **Some events are postponed late.** If a teacher is ill, the organiser might only move the event in Bookwhen after its original date.
- **Events leave the feed about 3 months after they happen.**

### What the words mean

**Late:** the event was added after it started. We only say so if we had already fetched a complete copy of the feed after the start, and the event wasn't in it. Being new to us isn't enough. If the site can't fetch a feed for a week, events that were added and happened that week aren't late when it recovers, because we don't know when they were added. For the same reason, events in the first copy of a feed are never late, and nor are imported ones.

**Moved:** the event vanished, and the same refresh added one with the same middle part but a new start. The new version is only late if it meets the definition above **and** the old version was late. Otherwise, correcting a genuine event's start after it began would make it look like a copy.

### The rules

**1. When an event moves, decide whether the old version happened.**

Hide it if any of these is true:

- **It was late,** so it was probably a copy that now has its real date. _A copy of October's jam is added in December, then moved to January. Nothing should be left in October._
- **It hadn't finished,** so it was rescheduled. _Sunday's class is moved to next month on Saturday, or halfway through._ We go by when we notice the move.
- **The new start is within a day of the old one,** so it was corrected. _At 19:20, a class is changed from 19:00 to 19:15._

Otherwise, keep it if the feed has a copy of it, since organisers copy events that happened before they reuse them. That's another event with exactly the same start, which is either late or called "Copy of". We also have to have seen the old version before it started. A copy that's dated about now can't have been, because it starts before it's created. Without this, several copies made in the same hour would look like copies of each other, and 6 of the 31 dated about now in the merged calendar shared their hour with another. (That's the 29 "Copy of" events, plus 2 that had been renamed.) It counts if it was in the feed just before the move or is there now, in case it changed at the same time. _A workshop on 9 November is changed to a different one in January, 6 days after it happened, and "Copy of: Workshop" is on 9 November. Both workshops are shown, but not the copy._

Otherwise, rule 4 applies:

- **If it started within the last 30 days, hide it,** as it was probably postponed. _A teacher is ill on Friday, and the class is moved to next month on Monday._
- **If it started longer ago, keep it.** It's more likely to be an old date of a series, which expired just as others were added.

**2. Hide a late event while there's an original.** That's an event in the same feed that isn't late, that visitors can see, and that starts within 3 hours of it. It can be a past event that has left the feed. A hidden copy that vanishes was removed, however old it is. _"Silent jam" is added on the date of October's jam, and has already been renamed. Only October's jam is shown._

- **Why 3 hours?** An organiser might adjust a copy's time before its date.
- **If the original is deleted, the copy appears.** It might be a replacement.
- **A late event with no original is shown,** and kept when it leaves the feed. _An organiser adds last week's jam, having forgotten to._

**3. Always hide events called "Copy of" or "Copy 2 of".** They're [unfinished](#regions-feeds-and-filters). They don't count as originals either, or a late event could be hidden with nothing in its place.

**4. Anything else that vanishes** expired if it started over 30 days ago. Otherwise the organiser removed it. See [When events disappear](#when-events-disappear).

We work out what vanished and moved before looking for originals. Otherwise a corrected event could be hidden by its own old version.

| Case                                                                     | Result                                  |
| ------------------------------------------------------------------------ | --------------------------------------- |
| An event leaves the feed after 3 months                                  | Kept                                    |
| An event is deleted within 30 days of starting                           | Hidden                                  |
| An event is rescheduled before it finishes                               | Only the new date is shown              |
| An event's start is corrected, during it or weeks later                  | Only the corrected version is shown     |
| An event is copied, then reused for a new one, days after it happened    | Both are shown                          |
| An event is postponed within 30 days after its date, with no copy        | Only the new date is shown              |
| An event is moved over 30 days after its date, with or without a copy    | Both are shown                          |
| An event's title or description is changed at any time                   | The new version is shown                |
| A copy still has the old date, even if it's been renamed                 | Only the original is shown              |
| That copy is moved to its real date                                      | The original and the new date are shown |
| Nobody ever edits that copy                                              | It's never shown                        |
| The original leaves the feed first                                       | The original is kept, the copy hidden   |
| The original is deleted within 30 days of starting, but the copy stays   | The copy is shown                       |
| A copy is dated about now, renamed, then moved before it "finishes"      | Only the new date is shown in the end   |
| A series' old date expires in the same refresh as new dates are added    | All are kept                            |
| A genuine event is added after it happened, with no other within 3 hours | Kept                                    |
| Events are added and happen while we can't fetch the feed                | Kept                                    |
| A copy of an older event is added while we can't fetch the feed          | Only the original is shown              |

### Restoring

Whether an event was late depends on when we last fetched its feed, which the history doesn't say. So the history records it when the event is added, as `added late` instead of `added`. A restored site then gives the same results as the original.

### How this can go wrong

The text of anything hidden is still in the [history](#history-d1).

- **A genuine late event is hidden** if the same feed has another within 3 hours of it.
- **An event that's removed, then put back after it started, counts as late.** That includes events that a faulty feed left out for a while.
- **An event that's reused within 30 days without being copied is lost,** as it looks postponed.
- **An event that's postponed by copying it is still shown on its old date,** if the organiser moves the copy and leaves the original.
- **A reused event can be lost if we never saw it before it started,** because we couldn't fetch the feed at the time, or it was already in the feed's first copy. The same goes for one whose start was corrected after it began. They're treated as postponed, so they're only lost within 30 days.
- **A copy dated about now is shown on that date** once it's renamed, if nothing else is on, until the organiser moves it.
- **During an outage we can miss a move's timing.** We go by when we notice, so an event that was rescheduled before its date can look as if it was moved afterwards. That only matters if there's also a copy of it, when we show both.
- **An event that's reused after it left the feed** is fine, but one that's deleted and made again from scratch has a new ID, so these rules can't connect them.
- **If Bookwhen changes its IDs,** no event is late or moved, so only rules 3 and 4 apply.

### What we rejected

- **Only using the 3-month limit,** by treating events that vanish at about that age as expired. Bookwhen could change the limit, and organisers copy events of any age, including ones that are about to expire.
- **Expecting the oldest events to leave first,** and treating any others as removed. A copy of the oldest event is just as old as the original.
- **Treating any event that we first saw after it started as a copy.** Correcting an event's start gives it a new ID, so that lost genuine events. So would an outage.
- **Comparing titles or descriptions.** Organisers rename copies before moving them, and different dates of a class have the same title and description.
- **Showing "Copy of" events when nothing else overlaps them.** Of the 29 in the merged calendar that were dated about now, nothing by the same organiser overlapped 28, so we'd have shown unfinished drafts.
- **"Late" meaning added after it finished.** Copies are often dated about now, so 29 of the 50 in the merged calendar wouldn't have counted.

### The importer

`scripts/import-past-events.ts` can't use these rules, because the merged calendar doesn't record when events vanished or moved, or when each feed was fetched. It only has when the Apps Script first saved each event. So it leaves out an event if that was after it started, and another from the same feed within 3 hours of it was saved before it started. That matched 107 events, and all of them looked like copies.

It also removes any of these that it added before it had this rule, but never touches events that came from a feed.

## Alerts

The site emails the maintainers when:

- a feed becomes empty
- 20 or more events vanish from a feed at once, but not all. Smaller numbers are likely to be a teacher editing a term's events
- a feed hasn't refreshed for 24 hours
- changes aren't reaching the history database for an hour
- an event can't be read

It sends one email per problem, not one per attempt. Each says whether it's about the live site or staging. Previews don't send any.

[Cloudflare Email Service](https://developers.cloudflare.com/email-service/) is free for sending to verified addresses. Emails come from `noreply@alerts.cicalendar.uk`. Only that subdomain needs onboarding under Email Sending, because onboarding adds a DMARC record that makes others reject emails that Cloudflare didn't send, and we might want a mailing list on the main domain. Each maintainer has to verify their address. The addresses go in the Worker's `ALERTS_TO` secret, separated by commas. Keep them out of this public repo. Until that's set, alerts wait.

To check that it works, `scripts/send-test-alert.ts` sends a test and reports any problem.

This can't report the site being completely down.

## Website

- **Data:** each region's page loads one JSON list of titles, times, links and feeds, with repeating events already expanded.
  - Descriptions are 75% of the London ICS and the calendar doesn't show them. The server uses them to find each event's link, then leaves them out.
  - Expanding repeats on the server means one implementation, and about 25 KB less JavaScript. The cost is a slightly longer list, and choosing how far ahead to go: 13 months for repeating events, and no limit for others.
  - With all history since May 2024, London is about 220 KB, or 26 KB compressed.
- **FullCalendar** displays our JSON exactly as the old site displays ICS. Comparing every event shown on `/london`, `/southwest` and `/brighton` over 34 months, using the same copies of the real feeds, found one difference: a series that goes further ahead than 13 months.
- **Links** must start with `https:`, so that a feed can't run code on our site. We change `http:` ones to `https:`. They come from the event's URL, location or description.
- **Times:** send UK local times. Today, visitors abroad see repeating events in UK time but most one-off Google events in their own time zone, because Google writes the two differently.
- **Keep the look and behaviour,** especially the responsive mobile layout in `fullcalendar.css`.
- **History:** visitors can page back through everything we have. It loads all at once: for London on a simulated slow phone, events took 1.02 seconds to appear, or 0.88 with only nearby months.

## Subscriptions

**Never drop support for a subscription URL we've shipped.** Calendar apps are subscribed to them.

- **The code holds the only list of them,** in `src/config.ts`. Never remove one. Check with a maintainer before adding one, because we'd have to support it forever.
- **Any other parameters return 404,** so we can add options later without changing what existing URLs mean.
- **`restofuk=multiday` doesn't check length.** Organisers police this themselves, and it has worked: of 13 events, only one arguably didn't belong.
- **They include every event we know of,** with its full description. With all history, London & UK is about 1,460 KB, or 201 KB compressed. On the old site it was 1,752 KB, or 360 KB compressed.
- **Never return a partial calendar as a success.** Apps would treat missing events as deleted. With no stored copy at all, return a 5xx error.
- **Output is stable:** the same events give the same file, so apps can skip downloading it if they support `ETag` **(unverified for Apple)**. Events need a `DTSTAMP`, so use the time the event last changed.
- **Leave out a feed's own time zone definitions,** except for zones other than London, and send a complete one for London.
- **Event IDs will change** for London when we stop using the Apps Script. Subscriptions are read-only copies, so we expect apps to swap the old events for the new **(unverified on iOS)**. The evidence is that Apple's calendar mirrors the feed, so John decided that we don't need to test it first. If it causes duplicates, map the roughly 140 current and future events to their old IDs.
- **Compression** comes from a Cloudflare rule, described in the [README](../README.md#4-compression).

### Single feeds for other websites

The old site had to proxy each feed at `/feeds/<name>.ics` for its own pages, which now use JSON instead. In the meantime, several other websites started scraping them, without asking us. From 23 to 30 December 2026, these included DanceResource (danceresource.org, 652 requests for 8 feeds) and ConsciousDance (barefoot.dance, 35 for 6 feeds).

**For now, we continue serving the 9 that they might be using.** That helps people find events, so we don't want to break those websites. They work like subscriptions: they come from the stored copies, include every event, and return an error rather than an incomplete calendar.

`src/config.ts` lists them separately from the feeds themselves, so that adding a feed doesn't add another address. We might add newer feeds later, once they've settled, and once we've thought about how far it helps to have our events duplicated.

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
- **Major versions of FullCalendar are ignored.** Version 7 replaced the packages that we use, so it would never install, and it would hold up other updates in the same group. Moving to it needs a person. Node's types are also kept to the version of Node that we use.
- **Failed updates email the maintainers, and need dealing with within 90 days.** The workflow, which lists who they are, mentions them in a comment, and tries again every two weeks. It does that if the update can't be installed after three tries, or if the types or tests fail. Anything else is probably temporary, so it tries again the next day. Dependabot [pauses all updates](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-updates-stopped), including security ones, if one of its pull requests stays open that long and no user has acted on any of them. Automatic merges may not count as a user acting.
- **The backup repo checks that the workflow still runs.** GitHub [turns off schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) in public repos after 60 days without activity, so if merging stopped, the workflow could go quiet too. The private repo's weekly [backup](#backup) fails if this hasn't succeeded for 3 days, which sends an email. That also covers the workflow failing before it gets to an update. GitHub only emails whoever last changed its schedule about that, which was Claude.
- **Dependabot's branches don't get previews.** Building one would run new packages with access to Cloudflare and the feeds' addresses, before the 3-day wait. Workers Builds can't exclude branches by name, so staging's preview builds ignore changes to only `package.json` and `package-lock.json`. That's set, but no Dependabot branch has tried it yet **(unverified)**.
- **Only npm packages are covered.** GitHub doesn't let workflows change workflows, so the actions they use need updating by hand.

None of this has run yet **(unverified)**, as GitHub only uses it from `main`. The [launch checklist](#launch-checklist) says what to check.

## Tests

Everything a user does should have an automated test. Tests use saved sample feeds and a fake Google that can return CAPTCHAs, errors and cut-off files. They must never contact the real feeds.

- Viewing each region, on desktop and mobile, and opening an event
- Every subscription and `/feeds` URL, and rejecting unknown ones. Removing one must fail a test
- An organiser adding, editing and deleting events, including one date of a series
- Google blocking one location, then all of them, then recovering
- Bookwhen expiry, deletions, and some or all of a feed's events vanishing
- Each case in [Copied and moved Bookwhen events](#copied-and-moved-bookwhen-events)
- Incremental updates giving the same result as a full rebuild
- Work being interrupted partway and resumed
- History recording every change, including while D1 is down
- Filters, UK clock changes, and all-day and multi-day events

When adding a test for something important, break the code on purpose to check that the test notices.

## Staging and deployment

- **Production** is a Worker called `cicalendaruk-production`, which Workers Builds deploys when `main` is pushed.
- **Staging is a separate Worker,** `cicalendaruk-staging`, with its own Durable Object, D1 database and secrets. Workers Builds deploys the `staging` branch to it. To try some work there, push it to that branch. It's for testing everything together, including timers.
- **Other branches get a [preview](https://developers.cloudflare.com/workers/previews/)** of that Worker, each with its own address and Durable Object. Timers don't run there, so a feed only refreshes when someone opens a page, a subscription or a `/feeds` address. Previews don't keep a history, so they can't mix their changes with staging's. Their secrets are separate from staging's, under the Worker's Previews settings.
- **One site's settings can't be deployed to the other.** `wrangler.jsonc` has staging's settings at the top level, and production's under `env`, so forgetting `--env production` never affects the live site from someone's own computer. In Workers Builds it would, as Cloudflare replaces the name in the settings with that of the Worker it's building. So `scripts/check-deployment.ts` runs first, and stops a deployment if they don't match, or if production is deployed from anywhere but `main`.
- Search engines are asked not to index `workers.dev` addresses.

### Free plan limits

| Resource                | Free limit            | Expected                                 |
| ----------------------- | --------------------- | ---------------------------------------- |
| Worker requests         | 100,000 a day         | under 10,000 a day                       |
| Durable Object requests | 100,000 a day         | a few thousand a day                     |
| Durable Object storage  | 5 GB                  | a few MB                                 |
| Durable Object rows     | 100,000 written a day | under 1,000 on a quiet day (see below)   |
|                         | 5 million read a day  | under 400,000 (see below)                |
| D1 storage              | 500 MB per database   | estimated under 50 MB a year; measure it |
| Bandwidth               | no charge             | was about 1 GB a day before compression  |

**Everything in the Cloudflare account shares these limits,** including staging, previews and production. So a busy day on staging could affect the live site.

**Rows written are the one to watch.** If we exceed that limit, [no Durable Object in the account works](https://developers.cloudflare.com/durable-objects/platform/pricing/) until midnight UTC, so the live site would show no events or subscriptions. On 27 December 2026, many deployments, changes to secrets and an import wrote 67,029 rows, when each deployment wrote about 3,600.

| What happens                                            | Rows           | Depends on                                                         |
| ------------------------------------------------------- | -------------- | ------------------------------------------------------------------ |
| Deployment that doesn't change any results, or a secret | about 5        | Nothing                                                            |
| The same, if it's stopped partway                       | about 100 more | One for every 25 events, and 2–4 for each feed on each page        |
| Deployment that changes every event's result            | about 1,150    | One for each event, and a few for each feed                        |
| Refreshing a feed that hasn't changed                   | 1              | Feeds: 10 are refreshed every 30 minutes, so 480 a day             |
| Someone opening a page                                  | up to 7        | Feeds on the page, if they were last refreshed over 10 seconds ago |
| Editing an event                                        | about 19       | Pages that show the feed                                           |
| Adding an event, in bulk                                | about 4        | Events added, by a first copy, import or restore                   |

These are for 1,100 events, about as many as there were in December 2026. `test/processing.test.ts` checks an upper limit for each. To see the latest figures, run it with `SHOW_ROWS=1`.

Without the [limit on refreshes](#refreshing-feeds), someone who refreshed every page every 10 seconds, all day, would write 86,400 rows. With it, that's about 14,600: up to 1,460 for each of the 10 feeds. Doing the same to staging would bring it to 29,200.

**Rows read have the same effect if we exceed that limit,** so one person mustn't be able to use it up. Refreshing London used to read about 2,000 rows even if nothing had changed, so a script doing that every 10 seconds would have reached the limit in about 7 hours. Now the store saves a hash of each feed, and only reads its events if that's different. The hash can't just be kept in memory, because Cloudflare [can clear that](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) whenever the Durable Object is idle for 10 seconds.

| What happens                              | Rows read   |
| ----------------------------------------- | ----------- |
| Refreshing London, if nothing has changed | about 120   |
| Trying that every 10 seconds, all day     | 0.6 million |

Nothing warns us before we reach a limit.

## Launch checklist

How to move from the old site to this one. Do these in order, and delete this section afterwards.

**Claude** means a Claude session that can change Cloudflare, with John's approval for each change. Anything before step 9 can be undone without visitors noticing. After that, the old site stays ready to go back to for two weeks.

### Prepare

1. **Set up alert emails.** _Done on 28 December 2026._ Claude onboarded `alerts.cicalendar.uk` under Email Sending, John added `ALERTS_TO` to `cicalendaruk-staging`, and a test alert arrived.
   - **Never onboard `cicalendar.uk` itself.** See [Alerts](#alerts).
   - To add a maintainer, they verify their address in Cloudflare, then John adds it to each Worker's `ALERTS_TO`.
   - _Undo:_ remove the subdomain from Email Sending, and delete any DNS records it leaves under `alerts.cicalendar.uk`.
2. **Import past events into staging.** _Done on 28 December 2026._ `scripts/import-past-events.ts` gets them from the merged London calendar, which has the only known copy of nearly 600. It uses the Bookwhen link in each to find the right feed and original ID. It leaves out [unfinished copies](#regions-feeds-and-filters), and other [leftover copies](#copied-and-moved-bookwhen-events), which the Apps Script never removed.
   - Staging now has 592 of them, and London & UK has 938 entries. The first run, on 27 December, included 107 leftover copies and missed 11 events. The second fixed both, and every change reached the history.
   - It needs `ADMIN_TOKEN`, the `ICS_URL_*` values, and to be allowed to reach those sites. `calendar.google.com` was blocked for Claude, so those variables pointed at the live site's `/feeds` addresses instead. `ICS_URL_LONDON` should be `https://cicalendar.uk/subscribe.ics?london=all`.
   - _Undo:_ nothing depends on staging. To start again, delete its Worker and database, and create them again.
3. **Back up the history.** _Done on 27 December 2026._ The private repo's weekly workflow has run successfully. [Its README](../backup-repo/README.md) says how it works. _Undo:_ delete the repo.
4. **Check staging.** _Done on 28 December 2026._
   - Cloudflare had counted no errors for exceeding CPU or memory limits since staging began, over 1,216 Worker and about 3,800 Durable Object requests.
   - All 6 subscriptions and 9 `/feeds` files match the live site, except for leftover copies, stale duplicates and extra history. No upcoming event is missing. Bristol's leaves out two series that have no dates.
   - John reviews any [decisions](decisions.md) marked "not yet reviewed".
   - _Optional:_ someone with an iPhone subscribes to staging. We expect it to work, as the evidence is that Apple's calendar mirrors the feed.

### Create production

5. **Create production in Cloudflare.** _Done on 29 December 2026._ Claude created its database, an empty Worker with its secrets, and its connection to this repo, and stopped staging from building [previews of Dependabot's branches](#dependencies-and-updates). The [README](../README.md#setting-up-from-scratch) has every setting.
   - The empty Worker has no address yet. Pushing to `main` before step 7 would make a build fail, which is harmless.
   - _Undo:_ delete them, and remove staging's excluded paths.
6. **Deploy the old site from its own branch.** _Done on 29 December 2026._ Otherwise the next step would try to replace it. Claude created `old-site` from `main`, made it the production branch of the `cicalendaruk` Pages project, and turned off that project's previews. An urgent fix to cicalendar.uk just needs pushing to `old-site`.
   - _Undo:_ set the production branch back to `main`, and previews to "All".
7. **Merge the rewrite into `main`** through its pull request, once John says so. This deploys the Worker, but only at its `workers.dev` address, which `wrangler.jsonc` turns on. The documents already describe how things are after this.
   - Sim: turn on Dependabot's alerts and security updates, as in [step 10 of the README](../README.md#10-github). This can also be done afterwards.
   - Merge the [pull request](https://github.com/simrun/cicalendaruk/pulls) from the `rewrite` branch, choosing **Create a merge commit**. Don't squash it, as each commit explains one part. A merge commit can still be undone in one go. `main` hasn't changed since the rewrite began, so there's nothing to resolve.
   - Claude: check that the build passed, that the log has no "Missing secret", and that every page, subscription and `/feeds` address matches staging.
   - Claude: Dependabot may open pull requests within minutes. Check that its first branch doesn't get a preview. If it does, close them and turn Dependabot off until that's fixed.
   - _Undo:_ `git revert -m 1` the merge, and push it. That's only needed to stop using `main` for this, as cicalendar.uk doesn't depend on it. The build then fails, and the Worker stays as it was.
8. **Fill in the history.** John adds a new `ADMIN_TOKEN` to `cicalendaruk-production`. Then someone who knows it runs these on its `workers.dev` address. John deletes `ADMIN_TOKEN` afterwards.
   - `scripts/restore-history.ts`, with staging's database. Staging has been archiving since 26 December 2026, so it might have events that have since expired. It also brings what step 2 imported.
   - `scripts/import-past-events.ts`, which should find that nearly everything is already there.
   - `scripts/send-test-alert.ts`. The email should say "[Live site]".
   - Claude: check that London's page goes back to 8 May 2024, and that `/admin/test-alert` returns 404 once the token has gone.
   - _Undo:_ delete the Worker and its database, then start again from step 5. Nothing depends on them yet.

### Switch over

**Always Use HTTPS is on** for `cicalendar.uk`. _Done on 29 December 2026._ The old site redirected `http://` to `https://` by itself, but the Worker doesn't, so calendar apps that use `http://` would have stopped being encrypted. [The README](../README.md#1-domain-and-account) says where the setting is, and how to check it. _Undo:_ turn it off.

9. **Move `www.cicalendar.uk`,** as a rehearsal. It gets fewer requests than `cicalendar.uk`, but still about 700 of 3,400 on 27 December 2026, including bots. So check it straight away.
   - Claude: note both `CNAME` records. Each should be proxied and point to `cicalendaruk.pages.dev`. Leave both domains in the Pages project, so that it's easy to go back.
   - Claude: in `wrangler.jsonc`, add `"routes": [{ "pattern": "www.cicalendar.uk", "custom_domain": true }]` to production's settings, and push that to `main`. In Workers Builds, Wrangler replaces the existing DNS record without asking, so there should be little or no gap **(unverified)**. Don't use the dashboard for this: it needs the `CNAME` to be deleted first, which takes the site down until the custom domain is added.
   - Check that `http://` addresses on `www`, for a page and a subscription, still give a 301 to the same address with `https://`, including anything after the `?`.
   - Check a page and a subscription on `www`, how long it was down for, and that `cicalendar.uk` still has the old site.
   - _If the build fails_ because its token isn't allowed to do this, nothing has moved yet. Give the token permission in Cloudflare, then try again.
   - _Undo:_ see below.
10. **Move `cicalendar.uk`,** once John says so. Claude adds it to `routes` in the same way.
    - Update the addresses in the [README](../README.md#deployment), including step 7 of setting up from scratch.
    - Check every page, both subscribe buttons, all 6 subscriptions, all 9 `/feeds` addresses, that calendars are compressed, and that Google Analytics counts a visit.
    - Check that `http://` still redirects, as in step 9.
    - Look for errors and `exceededCpu` in the logs after an hour, and again after a day.
    - _Undo:_ see below.

**To go back to the old site,** for either domain: in Cloudflare, remove the custom domain from `cicalendaruk-production`, then straight away add its `CNAME` record as it was. Check that the Pages project still lists the domain as active, and add it again if not. Then take it out of `wrangler.jsonc`, or the next deployment moves it again. The site is down between the first two steps.

11. **Move the weekly backup to production.** John changes `SITE` to `production` and `BRANCH` to `main` in the private repo's workflow, runs it, and checks that it adds a `production` folder. From then on, it also checks that dependency updates run, so do step 12 on the same day. _Undo:_ change them back.
12. **Check dependency updates,** which GitHub only starts once they're on `main`.
    - Claude: run the "Merge dependency updates" workflow by hand, and check that it finds nothing to do or merges something suitable. Check that Dependabot opens grouped pull requests within a week, that one merges and deploys by itself, and that a failing one emails the maintainers.
    - _Undo:_ disable the workflow under **Actions**.

### Tidy up

13. **For the first week,** Claude looks for `exceededCpu` and errors in the logs, and compares the number of requests with the [free plan's limits](#free-plan-limits).
14. **After two weeks, retire the old site,** once John says so. From here, going back means setting it up again.
    - Claude: remove both domains from the Pages project. Check that their DNS records still point to the Worker, and that both work. Then delete the Pages project and the `old-site` branch. Keep the Compression Rule.
    - **First, John checks that they have the addresses of the calendars that the site doesn't use yet,** somewhere other than the old site and Claude's environment. There are 7: five called `ICS_URL_NORTHERN_*`, `ICS_URL_SCOTLAND_MANUAL` and `ICS_URL_SOUTHWEST_DEVON_MANUAL`. The old site also has the Apps Script's two merged calendars, `ICS_URL_LONDON` and `ICS_URL_LONDON_UK`. They aren't on either Worker, and Cloudflare won't show them.
    - Claude: delete the KV namespace `cicalendaruk-ICS_CACHE`. Nothing used it on 29 December 2026: neither Worker, nor the Pages project. Check again first.
    - Claude: set `workers_dev` to `false` in production's settings in `wrangler.jsonc`, push it to `main`, and check that the `workers.dev` address stops working. Until now it's been a way to check the Worker if there's a problem with the domain. After that, it would only be a second address for the live site, which someone might subscribe to by mistake. _Undo:_ set it back to `true`.
    - John: turn off the Apps Script. **Never delete its Google calendars,** as people may still subscribe to them. _Undo:_ turn it back on.
    - John: check that you can sign in to Namecheap, where the domain is registered, and that its renewal is paid for.
15. **Remove the code for importing past events,** once production has them, as nothing else can use it: `scripts/import-past-events.ts`, `scripts/plan-import.ts`, their test, `/admin/import` and `/admin/remove-imported`. Keep the `imported` kind of change, since the history uses it.
16. **Tidy the documents,** so there's less to go out of date: delete this section and anything here that the tests already cover, and cut the architecture section of `AGENTS.md` down to what would surprise someone reading the code.

## Open questions

- Which events outside the UK or a feed's region should be shown? This needs discussing with organisers.
- When should rest of UK get its own page?
- How should an event that appears in two feeds be shown? For now it appears twice, and subscriptions contain both copies with the same ID.
