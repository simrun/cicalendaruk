# CICalendar.UK

UK Contact Improvisation Calendar

- [Spec](docs/spec.md): how the site works, and why
- [Decision log](docs/decisions.md): what was decided, by whom, and why

**This code isn't live yet.** [cicalendar.uk](https://cicalendar.uk) still runs the old site, from the `old-site` branch. This replaces it at the end of the [launch checklist](docs/spec.md#launch-checklist).

## Development

You need Node 22.19 or later, which `nvm install` provides. We use VSCode, which will suggest extensions and format files as you save.

1. Run `npm install`
1. For the browser tests, run `npx playwright install chromium`
1. Add calendar addresses as `KEY=value` pairs in `.dev.vars`. Their names are in `src/config.ts`. Keep the values secret, as anyone with one can read the calendar behind it
1. Run `npm run dev`, and open `http://localhost:8787`

Run `npm run check` and `npm test` before pushing.

## Deployment

The site runs on Cloudflare Workers, as two separate copies. Until the launch, the old site is also still running, on Cloudflare Pages. Pushing to a branch deploys it:

| Branch     | What it deploys                            | Address                                                                                                                  |
| ---------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `staging`  | The Worker `cicalendaruk-staging`          | [cicalendaruk-staging.ci-calendar-uk-b2f.workers.dev](https://cicalendaruk-staging.ci-calendar-uk-b2f.workers.dev)       |
| `main`     | The Worker `cicalendaruk-production`       | [cicalendaruk-production.ci-calendar-uk-b2f.workers.dev](https://cicalendaruk-production.ci-calendar-uk-b2f.workers.dev) |
| `old-site` | The old site: Pages project `cicalendaruk` | [cicalendar.uk](https://cicalendar.uk), until the launch                                                                 |

**To fix something:**

- **On cicalendar.uk, before the launch:** push to `old-site`. It's a separate app, with its own `README.md` and `AGENTS.md`. Those still say that it deploys from `main`, which is no longer true.
- **On the new site:** push to `staging`, check it there, then push to `main`.

[AGENTS.md](AGENTS.md#staging) explains how to use staging and previews. Most settings are in `wrangler.jsonc`, and the rest are below.

## Setting up from scratch

This section lists everything outside this repo that the site needs, in the order to create it. Use it to look up a setting, or to rebuild the site if an account or database is lost. **If you change anything in Cloudflare or GitHub's settings, update this at the same time.**

You need to be an administrator of the Cloudflare account, the GitHub repo and the private backup repo. The free plans are enough. Run the commands in a copy of this repo, after following [Development](#development) and signing in with `npx wrangler login`. Check that `npx wrangler whoami` shows the right account.

Follow every step for **staging** first, then for **production**, where a step has both. Anything marked **(unverified)** comes from Cloudflare's documents or Wrangler's help, but we did it through Cloudflare's API, so haven't tried it this way. The commands for checking have been tried, except where they need the finished site.

### 1. Domain and account

In the dashboard, the account needs:

- **The domain** `cicalendar.uk`, added with **Domains > Onboard a domain**, with its nameservers changed at the registrar to the ones that Cloudflare gives. It's ready when its status is **Active**.
- **Always Use HTTPS** turned on for `cicalendar.uk`, under **SSL/TLS > Edge Certificates**. Calendar apps often turn a `webcal://` address into `http://`, and the Worker answers that without redirecting. Cloudflare's redirects don't count towards the Worker's daily limit.
- **A workers.dev subdomain,** shown on the **Workers & Pages** page. Ours is `ci-calendar-uk-b2f`. A new account would have a different one. In this repo, only the table above mentions it, but maintainers' bookmarks will too.

The registrar was Namecheap when the domain was added to Cloudflare. John/Sim can sign in there to renew it.

**To check** Always Use HTTPS, once the domain works, each of these should print `301` and the same address with `https://`:

```sh
for path in bristol 'subscribe.ics?bristol=all'; do
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "http://cicalendar.uk/$path"
done
```

### 2. Databases

These hold the permanent [history](docs/spec.md#history-d1) of every event. `weur` means Western Europe. **(unverified)**

```sh
npx wrangler d1 create cicalendaruk-history-staging --location weur
npx wrangler d1 create cicalendaruk-history-production --location weur
```

Each prints a `database_id`. Put them in `wrangler.jsonc`: staging's near the top, and production's under `env`. Don't create any tables, as the site does that.

**To check:** `npx wrangler d1 list` shows both, with the same IDs.

### 3. Secrets, which also create the Workers

There are 11 on each Worker:

- **The 10 `ICS_URL_*` values** are the addresses of the calendars. `src/config.ts` lists their names, and whether each is from Google or Bookwhen. **Keep them secret,** as anyone with one can read the calendar behind it. If they're lost:
  - **Google:** someone who manages the calendar can find it in Google Calendar, under that calendar's settings, in **Integrate calendar**. It ends in `.ics`.
  - **Bookwhen:** ask the organiser for their calendar feed's address.
- **`ALERTS_TO`** is who gets [alerts](docs/spec.md#alerts), separated by commas. Each address has to be verified in step 5.

Put them all in a file called `.env.secrets`, which Git ignores, as `NAME='value'` lines. Then run these. The first two ask whether to create the Worker, so say yes. The last two give previews their own copy, without `ALERTS_TO`, because previews don't send any. **(unverified)**

```sh
npx wrangler secret bulk .env.secrets
npx wrangler secret bulk .env.secrets --env production
grep '^ICS_URL_' .env.secrets > .env.previews
npx wrangler preview base-config secret bulk .env.previews
```

Then delete both files. To change one later, use the dashboard: open the Worker, then **Settings > Variables and Secrets**. For previews, choose **Previews Base** there.

**To check:** these list names, but never values.

```sh
npx wrangler secret list
npx wrangler secret list --env production
npx wrangler preview base-config secret list
```

### 4. Compression

Cloudflare doesn't compress calendars by default. A rule makes the largest subscription about a seventh of the size. In the dashboard, open `cicalendar.uk`, then **Rules > Overview > Create rule > Compression Rule**:

- **When incoming requests match** (custom filter expression): `http.response.content_type.media_type eq "text/calendar"`
- **Compression options:** "Enable Brotli and Gzip compression", which is `auto` in the API

It only applies to `cicalendar.uk`, so calendars on staging aren't compressed.

**To check,** once the domain works, this should print `content-encoding: br`:

```sh
curl -s -o /dev/null -D - -H 'Accept-Encoding: br' 'https://cicalendar.uk/subscribe.ics?bristol=all' | grep -i content-encoding
```

### 5. Email

This lets the site send alerts. In the dashboard:

1. Go to **Compute > Email Service > Email Sending**, choose **Onboard Domain**, and enter `alerts.cicalendar.uk`. **Never onboard `cicalendar.uk` itself.** The [spec](docs/spec.md#alerts) explains why.
2. Go to **Compute > Email Service > Email Routing > Destination Addresses**, and add each person in `ALERTS_TO`. Each has to click the link that they're sent.

**To check:** under **DNS > Records**, there are MX and TXT records on `cf-bounce.alerts`, and TXT records on `cf-bounce._domainkey.alerts` and `_dmarc.alerts`. There are no new ones on `cicalendar.uk` itself. Step 8 sends a test.

### 6. Deployment from GitHub

Connect each Worker to this repo, so that pushing deploys it. In the dashboard, open the Worker, then **Settings > Builds > Connect**, and choose GitHub. The first time, GitHub asks to install Cloudflare's app, which needs access to this repo.

| Setting           | `cicalendaruk-staging`                      | `cicalendaruk-production`              |
| ----------------- | ------------------------------------------- | -------------------------------------- |
| Branch            | `staging`                                   | `main`                                 |
| Build command     | `npm run build`                             | `npm run build`                        |
| Deploy command    | `npx wrangler deploy`                       | `npx wrangler deploy --env production` |
| Preview builds    | On, with the command `npx wrangler preview` | Off                                    |
| Build watch paths | Everything, except as below for previews    | Everything                             |
| Build cache       | Off                                         | Off                                    |
| API token         | Choose **Create new token**                 | The same one as staging                |

- **If the deploy commands are swapped,** a check stops the deployment. See [Staging and deployment](docs/spec.md#staging-and-deployment).
- **The API token belongs to whoever creates it,** not to the account. If they leave, create another and choose it for both Workers.
- **Staging's previews must ignore `package.json` and `package-lock.json`,** so that [Dependabot's branches don't get previews](docs/spec.md#dependencies-and-updates). We set this with the API, because it has to be for previews only. Cloudflare's [guide to that API](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/) explains how to get the token and the Worker's tag:

  ```sh
  curl -X PATCH "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/builds/workers/$WORKER_TAG" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"previews_base_config": {"path_excludes": ["package.json", "package-lock.json"]}}'
  ```

Connecting doesn't deploy anything, so push a commit to each branch. If there's nothing to push, make an empty one on another branch with `git commit --allow-empty`, then push that. The first deployment creates the Durable Object, which stores current events, and its tables.

**To check:** GitHub shows a tick beside the commit for "Workers Builds". Then on the Worker's workers.dev address, open a page, `/events/bristol.json?refresh=` and `/subscribe.ics?bristol=all`. If events are missing, the Worker's **Observability** tab says which secret is.

### 7. The live site's address

Production needs `cicalendar.uk` and `www.cicalendar.uk` as custom domains. Until the launch, they still belong to the old site, and moving them is part of the [launch checklist](docs/spec.md#launch-checklist).

On a new account, add both to `routes` under `env.production` in `wrangler.jsonc`, and push that to `main`. Cloudflare then creates the DNS records and certificates. **(unverified)**

```jsonc
"routes": [
  { "pattern": "cicalendar.uk", "custom_domain": true },
  { "pattern": "www.cicalendar.uk", "custom_domain": true },
],
```

**To check:** both addresses show the site, and the Worker's **Settings > Domains & Routes** lists them.

Google Analytics only counts visits to these addresses. Its ID is in `src/site/analytics.ts`, and someone needs access to that property in Google Analytics to see the figures.

### 8. Past events

**Do this even if the site looks fine.** The feeds only have recent events, as Bookwhen drops them after about 3 months. Everything older is only in the history and its backup.

You need a copy of the private backup repo beside this one, or the ID of a history database that still exists. If you use a database, also set `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` that can read D1.

1. Make a password with `openssl rand -hex 32`, and run `export ADMIN_TOKEN=` followed by it.
2. Give it to the Worker, by pasting it when this asks. For staging, leave out `--env production`:

   ```sh
   npx wrangler secret put ADMIN_TOKEN --env production
   ```

3. See what would be restored, then do it. Use the site's own address, and `staging` or `production` to match. If production doesn't have its domain yet, use its workers.dev address:

   ```sh
   node scripts/restore-history.ts https://cicalendar.uk ../cicalendaruk-backup/production
   node scripts/restore-history.ts https://cicalendar.uk ../cicalendaruk-backup/production --restore
   ```

4. Send a test alert, and check that it arrives:

   ```sh
   node scripts/send-test-alert.ts https://cicalendar.uk
   ```

5. **Delete the password,** as anyone with it can change events:

   ```sh
   npx wrangler secret delete ADMIN_TOKEN --env production
   ```

**To check:** London's page goes back to May 2024, and running the test alert script again fails after about 30 seconds, saying that the site doesn't accept `ADMIN_TOKEN`. It's safe to restore more than once.

### 9. Backups

A private repo, `cicalendaruk-backup`, copies the history every week. It needs an API token as a secret, and the account's ID as a variable. [Its instructions](backup-repo/README.md#setting-it-up) say how to set it up, and this repo has a copy of its files.

If you created a new database in step 2, the next backup fails, because the folder belongs to the old one. Rename the old folder, such as to `production-until-2027`, and run the workflow again. **Keep the old folder** until you've checked that the new one has everything.

### 10. GitHub

In this repo's **Settings**, which only its owner can change, because it belongs to a personal account. That's Sim's, `simrun`:

- **Actions > General:** Actions have to be allowed. The workflows ask for the permissions that they need, so the default can be read-only.
- **Advanced Security:** turn on **Dependabot alerts** and **Dependabot security updates**. Ordinary updates only need `.github/dependabot.yml`.
- **Branches and Rules:** there are none. If you protect `main`, let GitHub Actions merge without a review, or [dependency updates](docs/spec.md#dependencies-and-updates) will stop.

GitHub only runs the update workflow from the default branch, which has to be `main`.

**When the maintainers change,** update `MAINTAINERS` near the top of `.github/workflows/merge-dependency-updates.yml`. That's who hears about failed updates.

**To check:** under **Actions**, run "Merge dependency updates". It should succeed, even if there's nothing to merge.

As of 29 December 2026, `main` has no protection or rules. We haven't been able to check the other settings, and are waiting for Dependabot's to be turned on. **(unverified)**
