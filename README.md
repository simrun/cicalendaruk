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
