# Agent guide

See `README.md` for project setup, and `docs/spec.md` for how the site works and why. This file covers what is easy to get wrong.

**This code isn't live yet.** cicalendar.uk still runs the old site, a Next.js app on Cloudflare Pages, from the `old-site` branch. See `AGENTS.md` there before changing it, but it deploys from `old-site` now, not `main`. The [launch checklist](docs/spec.md#launch-checklist) says what's left.

## Rules

- **Pushing to `old-site` deploys to cicalendar.uk,** until the launch. Only push to it when explicitly asked.
- **Ask before changing anything in Cloudflare** (settings, variables, DNS, KV, deployments).
- **Keep `docs/spec.md` true.** When you change how the site works or is meant to work, update it in the same commit. It describes the intended design, so list anything the code does differently under "Current state". If you find a better design, change the spec rather than follow it blindly.
- **If a document and the code disagree about what the site does now, trust the code** and fix the document.
- **Log decisions in `docs/decisions.md`,** including ones you make yourself: what, why, and who, in the format given there.

## Checking a change

```sh
npm run check   # formatting and types
npm test        # everything
```

Add a test for anything that matters, and check that it fails when the code is wrong.
