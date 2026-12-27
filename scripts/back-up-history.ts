// Backs up a site's history database into a folder of text files, adding any
// new rows. Each site has its own folder, named after it.
//
//   node scripts/back-up-history.ts <folder>/staging
//   node scripts/back-up-history.ts <folder>/production
//
// Needs CLOUDFLARE_ACCOUNT_ID, and a CLOUDFLARE_API_TOKEN that can read D1. See
// backup-repo/README.md, which explains how this runs every week.
import { backUp } from "./back-up.ts";

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error("Usage: back-up-history.ts <folder>/<staging|production>");
  process.exit(1);
}
const { added, total } = await backUp(folder);
console.log(`Added ${added} changes. The backup now has ${total}.`);
