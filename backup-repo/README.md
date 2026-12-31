# CICalendar.UK history backups

A weekly copy of the permanent record of every event on [cicalendar.uk](https://cicalendar.uk). **Keep this repository private.** It includes events that organisers have removed.

- `staging/` and `production/` are separate histories. Each has a file per month, with one change per line, and a `database.json` saying which database it's from.
- The [Back up](.github/workflows/back-up.yml) workflow runs a script from the [public repository](https://github.com/simrun/cicalendaruk). To run it now, open it under **Actions** and choose **Run workflow**.
- It never removes or changes anything. If the database has lost or changed rows that are already here, it fails.

## Setting it up

1. Create a private repository containing this folder's files, including `.github`.
2. In Cloudflare, create an account API token that only has **D1 > Read**.
3. In the private repository, under **Settings > Secrets and variables > Actions**, add `CLOUDFLARE_API_TOKEN` as a secret and `CLOUDFLARE_ACCOUNT_ID` as a variable.
4. A maintainer edits the `cron` line in `.github/workflows/back-up.yml` **from their own GitHub account**, such as by changing the minute. GitHub emails whoever last changed that line if the workflow fails, so if Claude did, nobody would hear about it.
5. Run the workflow, and check that it succeeds and that `staging/` is there.

Once the site has launched, the workflow also checks that the public repository's dependency updates still work, because GitHub turns off schedules in public repositories that have been quiet for 60 days. If that check fails, the backup itself may still have worked.

If you should be getting those emails but aren't, check your own GitHub settings, under **Notifications > Actions**.

## Restoring

From a copy of the public repository, with this one beside it:

```sh
node scripts/restore-history.ts https://cicalendar.uk ../cicalendaruk-backup/production
```

That only says what it would do. The script explains how to go ahead.

## Erasing personal data

If something has to be erased from the database, erase it here as well, **including from Git's history**. The next backup fails until both match.

1. Change the row in both places, so that its `ics` is `""`.
2. Remove the old version from Git's history, such as with [git filter-repo](https://github.com/newren/git-filter-repo), and force-push.
3. Ask [GitHub Support](https://support.github.com/) to remove any copies it still has.
