# CICalendar.UK

UK Contact Improvisation Calendar

- [Spec](docs/spec.md): how the site should work, why, and how that differs from today
- [Decision log](docs/decisions.md): what was decided, by whom, and why

## Development

We use VSCode and have relevant settings checked into the repo under `.vscode/`.

1. Install VSCode extensions from `.vscode/extensions.json` using the `Extensions: Show Recommended Extensions` command
1. Add environment variables as `KEY=value` pairs in `.dev.vars` (not `.env.local`, since we are running on Cloudflare)
1. Install nvm
1. Run `nvm install` to install the node version specified in `.nvmrc`
1. Run `npm install` to install dependencies
1. Run `npm run dev` to start the local development server
1. Open `http://localhost:3000` with your browser.

Pages live in `src/app/` (NextJS app router). The development server auto-reloads as you edit.

## Deployment

The app is deployed on Cloudflare Pages. To build and test locally against the Cloudflare Worker runtime:

1. Run `npx @cloudflare/next-on-pages` to build
1. Preview using `npx wrangler pages dev .vercel/output/static`

If environment variables change, update them in [Cloudflare dashboard > Workers & Pages > cicalendaruk > Settings > Environment variables](https://dash.cloudflare.com/?to=/:account/pages/view/cicalendaruk/settings/environment-variables).

### Cloudflare settings

Some configuration lives only in Cloudflare, not in this repo. If you change it there, update this section.

- **Compression of calendar feeds**: the `cicalendar.uk` zone has a [Compression Rule](https://developers.cloudflare.com/rules/compression-rules/), because Cloudflare doesn't compress `text/calendar` by default. It cuts the London subscription from 1.76 MB to about 0.36 MB with gzip, or 0.26 MB with Brotli. You can find it under Rules > Overview for the `cicalendar.uk` domain. To recreate it:

  - **When incoming requests match** (custom filter expression): `http.response.content_type.media_type eq "text/calendar"`
  - **Compression options**: "Enable Brotli and Gzip compression" (`auto` in the API)

  It only applies to `cicalendar.uk`, so feeds on `*.pages.dev` preview URLs are still uncompressed.
