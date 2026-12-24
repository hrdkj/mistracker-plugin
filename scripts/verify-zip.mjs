/** Check a packaged release zip the way Mistracker 0.3.0 to 0.5.0 will see it: those copies still
 * update themselves from it, and their reader takes only stored or deflated files and no zip64.
 * It must hold only mistracker/dist/ entries, the source's manifest and every file that names.
 * Usage: node scripts/verify-zip.mjs [release/mistracker-<version>.zip] */
import { isDeepStrictEqual } from "node:util";
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const readJson = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const pkg = readJson("package.json");
const manifest = readJson("manifest.json");
const zipPath = path.resolve(process.argv[2] ?? path.join(root, "release", `mistracker-${pkg.version}.zip`));

/** @returns {never} */
function fail(/** @type {string} */ why) {
	throw new Error(`${zipPath} ${why}.`);
}

/** Every file in the archive by its full path. */
function readZip(/** @type {Buffer} */ zip) {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (end < 0) fail("is not a zip");
	/** @type {Map<string, Buffer>} */
	const files = new Map();
	let offset = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		if (zip.readUInt32LE(offset) !== 0x02014b50) fail("has a broken directory");
		const method = zip.readUInt16LE(offset + 10);
		const crc = zip.readUInt32LE(offset + 16);
		const packedSize = zip.readUInt32LE(offset + 20);
		const size = zip.readUInt32LE(offset + 24);
		const nameEnd = offset + 46 + zip.readUInt16LE(offset + 28);
		const local = zip.readUInt32LE(offset + 42);
		const name = zip.toString("utf8", offset + 46, nameEnd);
		offset = nameEnd + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
		if ([packedSize, size, local].includes(0xffffffff)) fail("uses zip64");
		if (name.includes("\\") || name.split("/").includes("..")) fail(`has the unsafe path ${name}`);
		if (name.endsWith("/")) continue;
		if (method !== 0 && method !== 8) fail(`packs ${name} with method ${method}`);
		const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		const packed = zip.subarray(start, start + packedSize);
		const data = method === 8 ? zlib.inflateRawSync(packed) : packed;
		if (data.length !== size || zlib.crc32(data) !== crc) fail(`has a damaged ${name}`);
		files.set(name, data);
	}
	return files;
}

const prefix = "mistracker/dist/";
const files = readZip(fs.readFileSync(zipPath));
for (const name of files.keys()) {
	if (!name.startsWith(prefix) || name.startsWith(`${prefix}data/`)) fail(`has the unexpected file ${name}`);
}
if (manifest.id !== "mistracker" || manifest.version !== pkg.version) fail("comes from a manifest.json with the wrong id or version");
for (const file of ["manifest.json", manifest.main, manifest.backend, manifest.styles, "LICENSE", "README.md"]) {
	if (!files.has(prefix + file)) fail(`is missing ${prefix}${file}`);
}
if (!isDeepStrictEqual(JSON.parse(String(files.get(`${prefix}manifest.json`))), manifest)) fail("has a different manifest.json than the source");
console.log(`Verified ${zipPath}: ${files.size} files, mistracker ${manifest.version}, needs LearnHarness ${manifest.minAppVersion}.`);
