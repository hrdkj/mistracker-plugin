/** Check a packaged release zip the way installed copies will see it (AGENTS.md rule 5):
 * only mistracker/dist/ entries, a manifest with id mistracker and the package.json version,
 * and every file the manifest names. The checks come from src/update.ts, so run this with tsx.
 * Usage: tsx scripts/verify-zip.mjs [release/mistracker-<version>.zip] */
import { isDeepStrictEqual } from "node:util";
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distFromZip } from "../src/update.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const readJson = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const pkg = readJson("package.json");
const manifest = readJson("manifest.json");
const zipPath = path.resolve(process.argv[2] ?? path.join(root, "release", `mistracker-${pkg.version}.zip`));

// The updater's own checks, with this source's minAppVersion as the floor.
const dist = distFromZip(fs.readFileSync(zipPath), pkg.version, manifest.minAppVersion);
const packaged = JSON.parse(String(dist.get("manifest.json")));
if (!isDeepStrictEqual(packaged, manifest)) throw new Error(`${zipPath} has a different manifest.json than the source.`);
for (const key of ["main", "backend", "styles"]) {
  if (typeof packaged[key] !== "string") throw new Error(`The packaged manifest has no ${key} file.`);
}
for (const file of ["LICENSE", "README.md"]) {
  if (!dist.has(file)) throw new Error(`${zipPath} is missing mistracker/dist/${file}.`);
}
console.log(`Verified ${zipPath}: ${dist.size} files, mistracker ${packaged.version}, needs LearnHarness ${packaged.minAppVersion}.`);
