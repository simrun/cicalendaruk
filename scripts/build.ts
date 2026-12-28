// Builds the static pages into dist/. Wrangler builds the Worker itself, but needs
// a hash of its code.
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

import { buildPages } from "../src/site/pages.ts";
import { writeCodeHash } from "./hash-worker.ts";

await writeCodeHash();

const root = path.join(import.meta.dirname, "..");
const dist = path.join(root, "dist");
const site = (file: string) => path.join(root, "src/site", file);

await rm(dist, { recursive: true, force: true });
await cp(path.join(root, "public"), dist, { recursive: true });

const { metafile } = await build({
  entryPoints: ["styles.css", "region.ts", "subscribe.ts", "analytics.ts"].map(
    site,
  ),
  outdir: path.join(dist, "assets"),
  // Their names change with their contents, so browsers can keep them forever.
  entryNames: "[name]-[hash]",
  bundle: true,
  minify: true,
  format: "esm",
  target: ["es2022", "safari15.4"],
  metafile: true,
  logLevel: "warning",
});

function outputOf(source: string): string {
  for (const [file, { entryPoint }] of Object.entries(metafile.outputs)) {
    if (entryPoint && path.resolve(entryPoint) === site(source)) {
      return "/" + path.relative(dist, path.resolve(file));
    }
  }
  throw new Error(`Didn't build ${source}`);
}

const pages = buildPages({
  css: outputOf("styles.css"),
  regionJs: outputOf("region.ts"),
  subscribeJs: outputOf("subscribe.ts"),
  analyticsJs: outputOf("analytics.ts"),
});
for (const [name, html] of Object.entries(pages)) {
  const file = path.join(dist, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
}
