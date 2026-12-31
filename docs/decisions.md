# Decision log

Why the [spec](spec.md) says what it does, and who decided. This is a record of the whole project, so the first commit of the rewrite already includes decisions that were made later. Add new entries at the end. Don't rewrite old ones: if a decision changes, add a new entry and note on the old one which entry replaced it.

**Who:** use a person's first name. For an agent, give its name, its version if available, and the first name of the person it was working for, such as "Claude, for John". An agent's version may only be in the commit that added the entry. If one proposed something and another agreed, name both. Mark decisions no person has agreed to yet as **not yet reviewed**.

**"The design session"** is another Claude session. It designed the rewrite with John, and reviewed the work of the session that wrote the code, which these entries call "Claude".

```md
## 0. Short title

Date · Who

What was decided, why, and any alternatives that were rejected.
```

## 1. Rewrite the site without Next.js

25 December 2026 · John, with options from Claude

Next.js and its dependencies need frequent security updates, and the Cloudflare adapter we use only supports versions with a known remote code execution bug. The site is a few simple pages and feeds, and its maintainers have little time. Supported ways to run Next.js on Cloudflare exist, but are far from simple.

## 2. Use one Cloudflare Worker and one Durable Object

25 December 2026 · John suggested Durable Objects; Claude, for John, chose a single one to hold all live data

Durable Objects get much more CPU time than Workers on the free plan. Claude first proposed a D1 database for live data, but one Durable Object can store the data, process it and decide who refreshes it.

## 3. Fetch feeds from visitors' locations

25 December 2026 · John

Google blocks some Cloudflare locations and not others. As long as some visitors arrive through an unblocked one, everyone can have fresh events.

## 4. Use Google's ICS feeds, not its Calendar API

25 December 2026 · John

One mechanism for both Google and Bookwhen is simpler. Reconsider if blocks get really bad.

## 5. Keep the mobile layout

25 December 2026 · John

Losing the responsive layout to simplify the code was suggested and rejected.

## 6. Keep every event forever

25 December 2026 · John · changed by entry 46

Subscriptions go back 13 months, and Google and Bookwhen events go back equally far. The website shows everything, since that turned out not to slow it down.

## 7. Refresh on a 30-minute timer, and whenever a page is opened

26 December 2026 · Claude proposed, John agreed

A timer alone would delay organisers' edits, which John wanted to avoid. Refreshing when a page opens keeps them almost immediate, and makes about as many requests to Google as today.

## 8. Let the Durable Object choose who refreshes

26 December 2026 · Claude proposed, John agreed

John suggested giving each location a slightly different delay, so they don't all fetch at once. The Durable Object sees every request anyway, so it can ask one location at a time. That has the same effect with less waiting.

## 9. Only parse events that changed

26 December 2026 · John suggested it, Claude tested it

A typical edit then takes 4–5 ms instead of 60–130 ms, so we don't depend on Durable Objects' extra CPU time.

## 10. Do large jobs in small, saved batches

26 December 2026 · John

Each run continues for up to about 200 ms, saving as it goes. If Cloudflare ever limits Durable Objects to 10 ms, large jobs will take more runs instead of failing.

## 11. Treat disappearing events differently by source

26 December 2026 · Claude proposed, John agreed · partly replaced by entry 23

Bookwhen drops events after about 3 months, but Google doesn't appear to. If many vanish at once, keep them and send an alert. The Apps Script keeps every past event, which is too simple.

## 12. Keep a separate, append-only history

26 December 2026 · John

This site will become the only source for old events, so there should be an unchangeable record that only administrators and their coding agents can read, separate from the data used for serving.

## 13. Store that history in D1

26 December 2026 · Claude proposed, John agreed

It's free, separate from the Durable Object and easy to query, and triggers can block changes. R2 and a private Git repo were considered; see the [spec](spec.md#history-d1).

## 14. Send alerts by email

26 December 2026 · Claude proposed, John agreed

Maintainers don't need to check anything, and Cloudflare sends to verified addresses for free.

## 15. Send the website JSON instead of ICS

26 December 2026 · Claude proposed, John agreed

It's much smaller, and browsers no longer need to parse calendars. FullCalendar shows the same events either way.

## 16. Write filters as typed functions, with none to begin with

26 December 2026 · John asked for flexible filters; Claude proposed the form; John agreed

A function can check anything about an event without inventing a configuration language.

## 17. Keep rest of UK on the London calendar only

26 December 2026 · John

It isn't maintained enough to show on the homepage. Organisers can keep policing which events belong, so there's no need to enforce the "multi-day" rule.

## 18. Deploy dependency updates automatically when tests pass

26 December 2026 · John

Unattended security updates matter more than reviewing each one. This makes the tests the safety net.

## 19. Don't preserve London's event IDs

26 December 2026 · Claude proposed, John agreed

Subscriptions are read-only copies, so apps should replace the old events. If an iPhone test shows otherwise, map the current and future ones.

## 20. Compress calendar feeds using a Cloudflare rule

26 December 2026 · Claude proposed, John agreed

Cloudflare doesn't compress `text/calendar` by default. A rule needs no code, and keeps working after the rewrite.

## 21. Keep a living spec and this log

26 December 2026 · John asked for them; Claude chose the layout

The spec describes the intended design and any differences from the code. The log is one file, not one per decision, because that's easier to read and maintain at this size.

## 22. Trust the code over documents about current behaviour

26 December 2026 · Claude proposed, John agreed

In [one study](https://arxiv.org/abs/2610.30571), coding agents followed an outdated instruction file over the code in 90% of choices, and one sentence giving the code precedence fixed most of that. The spec describes things that aren't built yet, so it carries the same risk. The study put the sentence in the user's own settings; it's untested in a project's `AGENTS.md`.

## 23. Only distrust a feed if all its events vanish

26 December 2026 · John

Replaces the part of entry 11 about many events vanishing. If only some vanish, hide them, since the history makes it possible to restore them. If all vanish, the feed itself may be broken, so keep showing them. Send an alert either way, at least for now.

Claude, for John, added that events are hidden if the feed is still empty after 7 days, because feeds are sometimes meant to be empty. John agreed, and set the alert for partial losses at 20 or more events, so that a teacher editing a term's events doesn't trigger it.

## 24. List subscription URLs only in the code

26 December 2026 · John

The spec had its own list, with a test to check that it matched the code. One list, with comments saying never to remove entries and to check before adding them, is simpler.

## 25. Wait a few days before taking new dependency releases

26 December 2026 · Claude proposed, John agreed · changed by entry 35

Updates deploy without review, and malicious releases are usually caught quickly. Security fixes don't wait.

## 26. Use a separate Worker for staging, not Worker Previews

26 December 2026 · Claude proposed, John agreed · changed by entry 42

Timers don't run in Previews, and refreshing on a timer is a large part of what needs testing. A separate Worker behaves like production.

## 27. Have pages ask for a refresh, and wait for the reply

26 December 2026 · Claude proposed, John agreed

The spec had the first request start a refresh in the background, but then the page couldn't know when to look again, or whether the refresh had failed.

## 28. Store events individually, with ready-made output for each feed

26 December 2026 · Claude proposed, John agreed

Replaces the plan to store each feed's events in one row. Separate rows make it simple to save work in small steps. Joining them in advance keeps requests cheap, and within the free plan's limit on rows read.

## 29. Look up time zones by name

26 December 2026 · Claude proposed, John agreed

Bookwhen's time zone definitions only start from the most recent clock change, so would give the wrong time for older events that we keep. The names it and Google use are standard.

## 30. Only treat a feed as broken if it's empty

26 December 2026 · Claude proposed, John agreed

Entry 23 says to keep showing events if they all vanish. If different events have replaced them, the feed is clearly working, and keeping the old ones would show both.

## 31. Process every event again after each deployment

26 December 2026 · Claude proposed, John agreed

Otherwise someone would have to remember to do it after changing a filter or how events are read. It takes a second or two of CPU time in small steps, and subscriptions don't change unless the result does.

## 32. Only allow web links

26 December 2026 · Claude proposed, John agreed · changed by entry 36

The old site accepted any kind of address, including `javascript:` ones, which would let anyone who can edit a feed run code on our site.

## 33. Use plain CSS

26 December 2026 · Claude proposed, John agreed

Answers one of the spec's open questions. The site needs about 200 lines besides the calendar's, and it looks identical, so Tailwind isn't worth its dependencies.

## 34. Don't let dependencies run scripts when installed

26 December 2026 · John asked for this; Claude chose how

`ignore-scripts=true` in `.npmrc` works with every version of npm, and nothing we use needs a script. If something ever does, newer versions of npm have a list of exceptions instead.

## 35. Delay security fixes for tools as well

26 December 2026 · John suggested it as a possibility; Claude proposed the details · John agreed

A flaw in a development tool can't really make the site vulnerable, but a malicious release of one could. So only security fixes for packages that the site itself uses would skip the 3-day delay.

## 36. Change `http` links to `https`

26 December 2026 · John

Changes entry 32, which allowed both. Of 1,553 real events, 6 had `http` links.

## 37. Keep the `/feeds/*.ics` addresses that other websites import

26 December 2026 · John agreed, with details from Claude · still applies; entry 70 adds to it

DanceResource and ConsciousDance use 9 of them between them, which helps people find events. They're served from stored copies, from an explicit list.

## 38. Name every calendar "CI Calendar …"

26 December 2026 · John · replaced by entry 40

Bristol's was an email address, and Brighton's was "CI Schedule", though its page said "Brighton Contact Improvisation". They're now "CI Calendar Bristol" and "CI Calendar Brighton".

## 39. Treat Bookwhen events as expired after 30 days, not 85

26 December 2026 · Claude proposed, John agreed

85 days relied on Bookwhen's undocumented 3-month limit. If that got shorter, expiring events would have looked as if organisers had removed them, usually too few at once to send an alert.

## 40. Name subscriptions "CI" plus the region

26 December 2026 · John

Replaces entry 38. For example, "CI London" and "CI South West". "Calendar" adds nothing inside a calendar app, long names get cut off, and the pattern works for new regions without abbreviations.

Feeds that other websites import keep "CI Calendar", so it's more obvious where they came from. A feed within a region is written like a breadcrumb, such as "CI Calendar London > Rick Nodine".

## 41. Deploy to staging from a `staging` branch

26 December 2026 · John

Connecting the Worker to whichever branch is being worked on would mean changing Cloudflare's settings each time. It also lets us push work without deploying it.

## 42. Give every branch a preview, as well as staging

26 December 2026 · John

Changes entry 26. Timers don't run in previews, but they're still useful for checking everything else. Staging stays, for testing timers.

Claude, for John, chose to give previews no history database, and to say so in their settings. If staging or production ever lacks a database, that's a mistake, so changes wait and an alert is raised.

## 43. Refresh feeds older than 10 seconds, and check twice if necessary

27 December 2026 · John asked for this; Claude chose how

John edited an event and reloaded, but the feed had been fetched 32 seconds before the edit, so the 1-minute minimum hid it. Reloading once should be enough. A shorter limit alone wouldn't guarantee that, so the page asks again if its copy is from before it asked.

## 44. Hide unfinished copies of Bookwhen events

27 December 2026 · Claude proposed, after John found them

Bookwhen's feeds include duplicated events before the organiser has renamed them. The Apps Script kept 48 of these for ever, so the importer leaves them out too, along with two that had been renamed but not yet moved to the right date.

## 45. Restore by adding events, not replacing them

27 December 2026 · Claude proposed, John agreed

Restoring sends the history of each event to the site, which works out its state. That's safe to run on a site that's already in use, and more than once. It lets production start from staging's history, so that events which expire before the launch aren't lost.

## 46. Give subscriptions every event, not just 13 months

27 December 2026 · Claude proposed, John agreed

Changes entry 6. Even with all history, London's subscription should be smaller than on the old site.

## 47. Back up the history to a private GitHub repo every week

27 December 2026 · Claude proposed, John agreed

The history is the only copy of many events, and D1's free plan only goes back 7 days. Text files with one row per line give small diffs, and don't depend on Cloudflare. The script is in this repo so that it's tested with everything else, but it never writes here, because this repo is public.

## 48. Tell each Worker which site it is

27 December 2026 · Claude proposed, John agreed

A `SITE` setting of `production`, `staging` or `preview` replaces the one that only previews had. Alerts use it, so nobody mistakes a problem on staging for one on the live site.

Maintainers' tools are all under `/admin/`, which doesn't exist unless `ADMIN_TOKEN` is set. It should only be set while someone is using them.

## 49. Test each update against the current `main` before merging it

27 December 2026 · Claude proposed, John agreed

GitHub's own automatic merging relies on checks that might have used an older `main`, and Cloudflare deploys `main` without waiting for tests. So a daily workflow tests the exact result, one update at a time. The part that runs the new packages can't write to the repo.

GitHub could turn that workflow off after 60 quiet days, so the private backup repo's weekly workflow checks on it. The design session suggested this.

## 50. Check the settings before each deployment

27 December 2026 · John asked for this; Claude chose how

Workers Builds replaces the Worker's name in the settings, so a wrong deploy command could give production staging's database. A check that runs with every deployment catches that whichever command is used. Staging's settings are the default, so that leaving out an option isn't dangerous.

## 51. Launch by moving the domain in one step

27 December 2026 · John · changed by entry 61

Claude suggested sending traffic to the Worker using routes first, then moving the domain two weeks later. Moving it straight away is less work, and few people use the site over Christmas. `www.cicalendar.uk` goes first, as a rehearsal.

The rewrite has to be on `main` before launch, because that's what production deploys. So Pages stops building `main` first. We're turning off its deployments rather than changing its production branch, as Cloudflare doesn't document what that does to the site that's already deployed. The old Pages project stays for two weeks, in case we need to go back.

## 52. Refresh when someone comes back to a page

27 December 2026 · John

This includes clicking on its window, not just returning to its tab, because an organiser might have Google Calendar open beside it. Pages that are just left open don't check, so that forgotten tabs don't cause requests.

## 53. Keep full descriptions in subscriptions, whatever the event's age

27 December 2026 · John

We considered replacing the descriptions of events over 13 months old with a link, to save space.

## 54. Load a page's whole history at once

27 December 2026 · John

Loading it month by month would add complexity for little gain. The design session measured London on a simulated slow phone: events took 1.02 seconds to appear with all history, 1.01 without the past events still to be imported, and 0.88 with only nearby months.

## 55. Send alerts from a subdomain

27 December 2026 · John

Emails come from `alerts.cicalendar.uk`, so that the rules for alerts don't cover the main domain. We might use that for a mailing list later.

## 56. Hide copies of old events until organisers move them

28 December 2026 · John and the design session

Bookwhen events can be duplicated long after they happened, and those copies looked like events that had expired. The [spec](spec.md#copied-and-moved-bookwhen-events) has the rules, the reasons for them, and what we rejected.

John asked for outages not to make events late, and for the rules to be documented. John also pointed out that events are sometimes only postponed in Bookwhen after their original date, so a moved event is only kept on its old date if there's a copy there, or it's over 30 days old. The design session then noticed that organisers often make several copies in the same hour, which would look like copies of each other, so we also need to have seen the event before it started.

Claude chose to record `added late` in the history, and to go by when we notice a move if an outage hides when it happened.

## 57. Write fewer rows to the Durable Object

28 December 2026 · John chose how deployments work; the design session found the problem and proposed that; Claude did the rest, and John agreed

Cloudflare's free plan allows 100,000 rows to be written a day, across the whole account. Each deployment to staging wrote about 3,600, so a busy day there could have stopped the live site from showing events.

**Deployments** process every event again, in case the code changed. That was three writes per event: marking it as needing work, saving its result, and unmarking it. We tried two other ways first:

1. Only saving results that were different. An unchanged deployment still wrote about 180 rows, because it saved its position after every 10 events and every output, in case Cloudflare stopped it.
2. Skipping all of that if a hash of the Worker's code was the same. That worked, but it was another build step to get right, and saving less often achieves nearly the same.

John preferred to keep the position in memory, and only save when it starts and finishes. If it's stopped partway, it starts again, and saves its position from then on. That writes about 5 rows, whether or not the code changed. The cost is CPU time for each deployment, including changes to secrets: just under half a second on staging.

**Other changes** also reduce writes:

- **Refreshing an unchanged feed writes 1 row, not 3.** When we last asked for a feed is only kept in memory. Losing it might cause an extra fetch.
- **Adding events writes about 4 rows each, not 10–15.** Events are processed as they're saved, and an import rebuilds outputs once at the end. To [finish if it's stopped](spec.md#if-a-large-change-is-stopped-partway), a large change also keeps the feed's text until it's saved.
- **Editing an event writes about 16, not 60.** Each feed has one number saying which output to build next, instead of a row for each output.

The [spec](spec.md#free-plan-limits) has the current figures.

## 58. Finish a change that was stopped without fetching the feed again

28 December 2026 · John asked for this; the design session proposed how; Claude did the details

We'd already fetched the text, so it shouldn't take another visitor, or up to 50 minutes, to finish saving it. Keeping it takes no extra writes, except one to set the alarm.

John also pointed out that being stopped isn't the location's fault, so it shouldn't be avoided for 15 minutes. Claude chose to pause a feed for that long, everywhere, only after 3 failures in a row without saving anything.

## 59. Keep production's `workers.dev` address until the old site is retired

29 December 2026 · Claude proposed, John agreed

It's the only way to check production before it has the domain, and useful for two weeks afterwards, in case something is wrong with the domain itself. But the subscribe buttons there use the same address, so someone could subscribe to it by mistake, and those subscriptions will stop. Few people should find it, as nothing links to it and search engines are asked not to index it. Turning it off after two weeks keeps that number small.

## 60. Keep instructions for setting up from scratch in the README

29 December 2026 · John

Much of the setup is only in Cloudflare and GitHub, and an agent did most of it through their APIs, so there'd be nothing to follow if it had to be done again. The launch checklist will be deleted after launch, so it can't be the only record. Anyone who changes a setting has to update the README at the same time.

## 61. Deploy the old site from an `old-site` branch

29 December 2026 · John

We'd planned to turn off its deployments when the rewrite reached `main`. This way, an urgent fix before the launch only needs a push.

## 62. Ignore major versions of FullCalendar and Node's types

29 December 2026 · Claude proposed, John agreed

Dependabot would have proposed FullCalendar 7 on the first day. It no longer uses the same packages, so it can't install beside the one that draws our calendars. The update would have failed for ever, held up ical.js in the same group, and reminded John every two weeks. Security updates aren't affected.

Other major versions still merge by themselves if the tests pass, as before.

## 63. Refresh staging's feeds less often than production's

29 December 2026 · John

Once production is running too, organisers' calendars would get twice as many requests. Staging's timer now runs every 30 minutes instead of every 5.

## 64. List who hears about failed updates in the workflow

29 December 2026 · John and the design session

We'd planned to use a setting in GitHub, but only Sim can change those, because the repo belongs to Sim's personal account. John's username was already public.

## 65. Merge the rewrite as a few clean commits, through a pull request

29 December 2026 · John and the design session; Claude did the details

The rewrite took over 60 commits, many of them correcting earlier ones, which would be hard to review and no help to anyone reading the history later. So we wrote it again on a new branch, `rewrite`, as 11 commits that each add one part, with its tests. This log says what we tried first.

The 7 steps that had built up for creating the database became one, as only staging and previews had run them. We checked that both ways give the same tables, and changed staging's record of how many steps it has run from 7 to 1. Production starts with the new one.

## 66. Don't read every event when a feed hasn't changed

29 December 2026 · Suggested by an independent review; Claude did the details, John agreed

Each refresh compared the feed with every event we had, which read about 2,000 rows for London. Someone refreshing it every 10 seconds could have used up the account's daily limit in about 7 hours, and then no events would show until midnight UTC. Now the store compares a hash first. Saving it adds about 3 rows to each edit, and none to a refresh that finds no changes.

Claude first kept the hash in memory, but on staging that never helped: Cloudflare can clear an object's memory after it's been idle for 10 seconds, which is as often as we refresh.

We considered also saving less often when a feed was last checked, as that writes a row each time. It wouldn't be simple: that time decides whether a Bookwhen event was added late, so losing a few minutes of it in a restart could make a copy look like a real event.

## 67. Don't build a tool for hiding or bringing back one event

29 December 2026 · John

Someone might ask us to take down an old event with their name in it, and Bookwhen no longer has it to edit. An independent review suggested a tool for that, but it should be rare, so the spec has instructions for doing it by hand instead. An event that was hidden by mistake reappears when its organiser puts it back. We can add a tool if this comes up often.

## 68. Only report an update if it can't be installed, or fails its tests

29 December 2026 · Suggested by an independent review; the design session and Claude did the details, John agreed

Any failure, such as npm being down for a minute, used to tell the maintainers that the tests had failed, and block that update for two weeks, even a security fix. Now it tries installing three times, and most other failures wait until the next day. We still report an update that can't be installed, because otherwise one that never could be would be tried first every day, and hold up the others.

## 69. Limit how often visits can refresh a feed

29 December 2026 · John suggested a token bucket; the design session chose the numbers; Claude did the details

Someone who kept refreshing could send organisers' calendars a request every 10 seconds, and write 86,400 rows a day, close to the account's limit. Now each feed allows bursts of 20, then one a minute.

The first idea was to only limit feeds that weren't due anyway. That turned out not to need a special case: a feed that hasn't been refreshed for a minute always has a token.

## 70. Don't offer `/feeds/*.ics` addresses for new feeds yet

30 December 2026 · John

Other websites scrape these without asking us. That helps people find events, so we'll carry on serving the 9 that they might be using, to avoid breaking those websites. We don't promise to keep them for ever.

The old site also has one for Gloucestershire, added on 24 December 2026. Cloudflare's analytics show that neither DanceResource nor ConsciousDance has ever asked for it, so we're leaving it out. We might add it and other new feeds later. It's best to wait until they settle, and to think about how far it would help for those to be duplicated too.
