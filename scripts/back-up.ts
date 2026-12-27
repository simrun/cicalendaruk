import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { HistoryRow } from "../src/worker/history.ts";
import {
  findDatabase,
  readBackup,
  readDatabase,
  type Database,
} from "./history-source.ts";

const DATABASES: Record<string, string> = {
  staging: "cicalendaruk-history-staging",
  production: "cicalendaruk-history-production",
};

/**
 * Adds new rows to a backup. Throws, without changing the backup, if the
 * database has lost or changed anything that's already in it.
 */
export async function backUp(
  folder: string,
): Promise<{ added: number; total: number }> {
  // Choosing the database by the folder's name stops sites from being mixed.
  const site = path.basename(path.resolve(folder));
  if (!Object.hasOwn(DATABASES, site)) {
    throw new Error(`The folder must be called staging or production`);
  }
  const database = await findDatabase(DATABASES[site]);

  await mkdir(folder, { recursive: true });
  const saved = await readBackup(folder);
  const source = await readSource(folder);
  if (source ? source.uuid !== database.uuid : saved.length > 0) {
    throw new Error(
      `This backup is of a different database, ${source?.uuid}. If the site has a new one, start a new backup in an empty folder and keep the old one.`,
    );
  }

  const rows = await readDatabase(database.uuid);
  if (!rows.length) throw new Error("The history is empty");
  const current = new Map(rows.map((row) => [row.id, format(row)]));
  const lost = saved.filter((row) => !current.has(row.id)).length;
  const changed = saved.filter(
    (row) => current.has(row.id) && current.get(row.id) !== format(row),
  ).length;
  if (lost || changed) {
    throw new Error(
      `The history has lost ${lost} rows and changed ${changed} since the last backup. That should be impossible, unless somebody erased personal data. The backup hasn't been changed.`,
    );
  }

  // Everything is fine, so start writing.
  if (!source) {
    await writeFile(
      sourceFile(folder),
      JSON.stringify({ uuid: database.uuid, name: database.name }, null, 2) +
        "\n",
    );
  }
  const known = new Set(saved.map((row) => row.id));
  const added = rows.filter((row) => !known.has(row.id));
  const months = Map.groupBy(added, (row) => row.at.slice(0, 7));
  for (const [month, monthRows] of months) {
    const lines = monthRows.map((row) => format(row) + "\n").join("");
    await appendFile(path.join(folder, `${month}.jsonl`), lines);
  }
  return { added: added.length, total: rows.length };
}

/** Always in the same order, so that rows can be compared. */
function format({ id, at, feed, uid, change, ics }: HistoryRow): string {
  return JSON.stringify({ id, at, feed, uid, change, ics });
}

function sourceFile(folder: string): string {
  return path.join(folder, "database.json");
}

async function readSource(folder: string): Promise<Database | undefined> {
  try {
    return JSON.parse(await readFile(sourceFile(folder), "utf8")) as Database;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
