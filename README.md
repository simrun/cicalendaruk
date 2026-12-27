# CICalendar.UK

UK Contact Improvisation Calendar

- [Spec](docs/spec.md): how the site works, and why
- [Decision log](docs/decisions.md): what was decided, by whom, and why

**This branch is a rewrite that isn't live yet.** The live site is built from `main`.

## Development

You need Node 22.19 or later, which `nvm install` provides. We use VSCode, which will suggest extensions and format files as you save.

1. Run `npm install`
1. For the browser tests, run `npx playwright install chromium`
1. Add calendar addresses as `KEY=value` pairs in `.dev.vars`. Their names are in `src/config.ts`. Keep the values secret, as anyone with one can read the calendar behind it
1. Run `npm run dev`, and open `http://localhost:8787`

Run `npm run check` and `npm test` before pushing.

## Deployment

The site runs on Cloudflare Workers. Pushing to the `staging` branch deploys to a staging copy, `cicalendaruk-staging`. See [AGENTS.md](AGENTS.md#staging). Pushing to `main` will deploy to production, `cicalendaruk-production`, once that's set up by following the [launch checklist](docs/spec.md#launch-checklist).

Most settings are in `wrangler.jsonc`. The rest are described below.

### Cloudflare settings

Some configuration lives only in Cloudflare, not in this repo. If you change it there, update this section.

- **Compression of calendar feeds**: the `cicalendar.uk` zone has a [Compression Rule](https://developers.cloudflare.com/rules/compression-rules/), because Cloudflare doesn't compress `text/calendar` by default. It cuts the London subscription from 1.76 MB to about 0.36 MB with gzip, or 0.26 MB with Brotli. You can find it under Rules > Overview for the `cicalendar.uk` domain. To recreate it:

  - **When incoming requests match** (custom filter expression): `http.response.content_type.media_type eq "text/calendar"`
  - **Compression options**: "Enable Brotli and Gzip compression" (`auto` in the API)

  It only applies to `cicalendar.uk`, so feeds on staging and previews are still uncompressed.

- **Calendar addresses**: these are secrets on each Worker, under Settings > Variables and Secrets. Their names are in `src/config.ts`. Previews have a separate copy, under Previews Base on `cicalendaruk-staging`'s page.

- **Alert recipients**: each Worker's `ALERTS_TO` secret, separated by commas. See [Alerts](docs/spec.md#alerts).

- **Workers Builds**: the `cicalendaruk-staging` Worker is connected to this repo, under Settings > Build:

  - **Production branch**: `staging`
  - **Build command**: `npm run build`
  - **Deploy command**: `npx wrangler deploy`
  - **Preview builds**: on, with the command `npx wrangler preview`. Before launch, exclude `package.json` and `package-lock.json` from their watch paths. See [Dependencies](docs/spec.md#dependencies-and-updates)
  - **Build cache**: off, as installing everything only takes a few seconds

  `cicalendaruk-production` should be the same, except:

  - **Production branch**: `main`
  - **Deploy command**: `npx wrangler deploy --env production`
  - **Preview builds**: off
