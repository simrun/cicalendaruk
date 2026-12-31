// Emails a test alert from a site to its maintainers, to check that it works.
//
//   node scripts/send-test-alert.ts https://site.example
//
// Needs ADMIN_TOKEN, with the same value as the Worker's ADMIN_TOKEN secret.
// Delete that afterwards.
import { postToAdmin } from "./post-to-admin.ts";

const [site] = process.argv.slice(2);
if (!site) {
  console.error("Usage: send-test-alert.ts <site address>");
  process.exit(1);
}
const { sent, problem } = await postToAdmin<{
  sent: boolean;
  problem: string | null;
}>(site, "/admin/test-alert");
if (!sent) throw new Error(`Couldn't send it: ${problem}`);
console.log("Sent. Check that it arrived, including in spam.");
