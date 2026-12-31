const DAY = 24 * 60 * 60 * 1000;

/** One of Dependabot's pull requests. */
export interface Update {
  number: number;
  branch: string;
  head: string;
  /** False if a person has changed it, so should merge it themselves. */
  onlyDependabot: boolean;
  /** When its newest commit was made. */
  committedAt: number;
  /** When this commit last failed its tests. */
  failedAt?: number;
}

/**
 * Chooses which update to test and merge next. Only one at a time, as they
 * usually conflict, and then Dependabot has to redo the others.
 */
export function chooseUpdate(
  updates: Update[],
  now: number,
): Update | undefined {
  return updates
    .filter((update) => {
      if (!update.onlyDependabot) return false;
      // Remind people occasionally, instead of every day.
      if (update.failedAt && now - update.failedAt < 14 * DAY) return false;
      // Malicious releases are usually caught within days. The commit's age
      // covers every package that it changes, including indirect ones.
      return isUrgent(update) || now - update.committedAt >= 3 * DAY;
    })
    .sort(
      (a, b) =>
        Number(isUrgent(b)) - Number(isUrgent(a)) ||
        a.committedAt - b.committedAt,
    )[0];
}

/** A security fix for a package that the site uses, not just a tool. */
function isUrgent({ branch }: Update): boolean {
  // Dependabot names branches after groups in dependabot.yml.
  return /^dependabot\/npm_and_yarn\/site-security-/.test(branch);
}
