import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

const root = path.join(import.meta.dirname, "..");

/**
 * Returns a hash of all the code in the Worker, including packages, so that it
 * can tell when a deployment might change its results. There's no list of files
 * to keep up to date. It ignores comments and spaces.
 */
export async function hashWorker(folder = root): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [path.join(folder, "src/worker/index.ts")],
    absWorkingDir: folder,
    bundle: true,
    minify: true,
    format: "esm",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "./code-hash.js"],
    write: false,
    logLevel: "warning",
  });
  return (
    createHash("sha256")
      .update(outputFiles[0].contents)
      // The compatibility date can change how the same code behaves.
      .update(await readFile(path.join(folder, "wrangler.jsonc")))
      .digest("hex")
      .slice(0, 16)
  );
}

/** Without this file, the Worker can't be built. */
export async function writeCodeHash(): Promise<void> {
  const file = path.join(root, "src/worker/code-hash.js");
  const contents = `export const codeHash = "${await hashWorker()}";\n`;
  // Wrangler watches this folder during development, so don't trigger it again.
  const previous = await readFile(file, "utf8").catch(() => undefined);
  if (contents !== previous) await writeFile(file, contents);
}
