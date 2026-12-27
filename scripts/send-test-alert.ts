// Emails a test alert from a site to its maintainers, to check that it works.
//
//   node scripts/send-test-alert.ts https://site.example
//
// Needs ADMIN_TOKEN, with the same value as the Worker's ADMIN_TOKEN secret.
// Delete that afterwards.
const [site] = process.argv.slice(2);
if (!site) {
  console.error("Usage: send-test-alert.ts <site address>");
  process.exit(1);
}
const response = await fetch(new URL("/admin/test-alert", site), {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}` },
});
if (!response.ok) {
  throw new Error(
    `Failed with status ${response.status}. A 404 means that the token is wrong, or isn't set in the Worker.`,
  );
}
const { sent, problem } = (await response.json()) as {
  sent: boolean;
  problem: string | null;
};
if (!sent) throw new Error(`Couldn't send it: ${problem}`);
console.log("Sent. Check that it arrived, including in spam.");

export {};
