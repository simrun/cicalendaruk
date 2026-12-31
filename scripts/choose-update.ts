// Prints which of Dependabot's pull requests to test and merge next, if any, for
// .github/workflows/merge-dependency-updates.yml.
import { chooseUpdate, type Update } from "./dependency-updates.ts";

const { GITHUB_TOKEN, GITHUB_REPOSITORY } = process.env;

async function get<T>(address: string): Promise<T> {
  const response = await fetch(
    `https://api.github.com/repos/${GITHUB_REPOSITORY}/${address}`,
    { headers: { Authorization: `Bearer ${GITHUB_TOKEN}` } },
  );
  if (!response.ok) {
    throw new Error(`GitHub returned status ${response.status} for ${address}`);
  }
  return (await response.json()) as T;
}

interface PullRequest {
  number: number;
  draft: boolean;
  user: { login: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}
interface Commit {
  author: { login: string } | null;
  commit: { committer: { date: string }; verification: { verified: boolean } };
}
interface Status {
  context: string;
  state: string;
  created_at: string;
}

const pulls = await get<PullRequest[]>(
  "pulls?state=open&base=main&per_page=100",
);
const updates: Update[] = [];
for (const { number, draft, user, head } of pulls) {
  if (user.login !== "dependabot[bot]" || draft) continue;
  if (head.repo?.full_name !== GITHUB_REPOSITORY) continue;
  const commits = await get<Commit[]>(`pulls/${number}/commits?per_page=100`);
  const statuses = await get<Status[]>(
    `commits/${head.sha}/statuses?per_page=100`,
  );
  updates.push({
    number,
    branch: head.ref,
    head: head.sha,
    onlyDependabot: commits.every(
      ({ author, commit }) =>
        author?.login === "dependabot[bot]" && commit.verification.verified,
    ),
    committedAt: Math.max(
      ...commits.map(({ commit }) => Date.parse(commit.committer.date)),
    ),
    failedAt: statuses
      .filter(({ context }) => context === "merge-dependency-updates")
      .map(({ created_at }) => Date.parse(created_at))[0],
  });
}

const chosen = chooseUpdate(updates, Date.now());
if (chosen) {
  const { sha } = await get<{ sha: string }>("commits/main");
  console.log(`number=${chosen.number}\nhead=${chosen.head}\nbase=${sha}`);
}
