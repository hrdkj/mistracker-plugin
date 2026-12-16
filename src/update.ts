/** Check GitHub for a newer Mistracker release and swap it into the installed dist/. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { PluginBackendContext } from "learnharness-plugin-api";
import type { Handlers } from "./contract.ts";
import { errorText } from "./util.ts";

export const RELEASES_API = "https://api.github.com/repos/hrdkj/mistracker-plugin/releases/latest";
const PLUGIN_ID = "mistracker";
const MAX_ZIP_BYTES = 20 * 1024 * 1024;
/** Total budget for unpacked files, so a small zip that inflates enormously can't exhaust memory. */
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
/** The host's own manifest rule: three plain numeric parts. */
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface UpdateInfo {
	current: string;
	latest: string;
	newer: boolean;
	assetUrl: string;
	/** Hex sha256 of the asset, when GitHub reports one (releases from before digests existed have none). */
	sha256?: string;
	/** Byte size of the asset as GitHub lists it. */
	size?: number;
	/** LearnHarness version the release notes ask for, when it is above the floor. */
	requiresAppVersion?: string;
}

export interface UpdateOptions {
	/** The running copy's minAppVersion. The host doesn't tell plugins its version, so this is the
	 * newest LearnHarness requirement known to be met; a release needing more could fail to load
	 * after restart and take the updater with it. */
	floor: string;
	/** The LearnHarness version the learner confirmed they have; a release needing more than
	 * the floor installs only when this equals its minAppVersion. */
	acceptAppVersion?: string;
	signal?: AbortSignal;
}

/** A release needs a newer LearnHarness than the floor, and the learner hasn't confirmed they have it. */
export class HostRequirementError extends Error {
	constructor(
		readonly version: string,
		readonly required: string,
	) {
		super(`Mistracker ${version} needs LearnHarness ${required} or newer. Check which LearnHarness you have and confirm before you install.`);
	}
}

export type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

/** Compare x.y.z versions numerically; returns <0, 0 or >0. */
export function compareVersions(a: string, b: string): number {
	const parse = (v: string) => v.split(".").map(part => Number.parseInt(part, 10) || 0);
	const [x, y] = [parse(a), parse(b)];
	for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
	return 0;
}

export const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION_PATTERN.test(value);

/** Refuse a release whose minAppVersion is above the floor this copy knows the host meets,
 * unless the learner confirmed exactly that requirement. */
export function checkHostRequirement(version: string, required: string, floor: string, accepted?: string): void {
	if (compareVersions(required, floor) <= 0 || accepted === required) return;
	throw new HostRequirementError(version, required);
}

export async function checkForUpdate(current: string, fetcher: Fetch, options: UpdateOptions): Promise<UpdateInfo> {
	const response = await fetcher(RELEASES_API, {
		headers: { Accept: "application/vnd.github+json", "User-Agent": "mistracker-plugin" },
		signal: options.signal,
	});
	if (!response.ok) throw new Error(`Could not check for updates (GitHub answered ${response.status}).`);
	const release = (await response.json()) as {
		tag_name?: unknown;
		body?: unknown;
		assets?: { name?: unknown; browser_download_url?: unknown; digest?: unknown; size?: unknown }[];
	};
	const latest = typeof release.tag_name === "string" ? release.tag_name.replace(/^v/, "") : "";
	if (!VERSION_PATTERN.test(latest)) throw new Error("The latest release has no version number.");
	const asset = (release.assets ?? []).find(a => a.name === `${PLUGIN_ID}-${latest}.zip`);
	const assetUrl = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
	if (!assetUrl.startsWith("https://")) throw new Error(`Release ${latest} has no ${PLUGIN_ID}-${latest}.zip download.`);
	const info: UpdateInfo = { current, latest, newer: compareVersions(latest, current) > 0, assetUrl };
	if (typeof asset?.digest === "string" && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)) info.sha256 = asset.digest.slice(7).toLowerCase();
	if (typeof asset?.size === "number" && Number.isSafeInteger(asset.size) && asset.size >= 0) info.size = asset.size;
	if (!info.newer) return info;
	if (info.size !== undefined && info.size > MAX_ZIP_BYTES) throw new Error("The update download is unexpectedly large.");
	// Release notes open with "Requires LearnHarness X or newer.", so the learner can confirm
	// before anything is downloaded. The manifest inside the zip is still checked before installing.
	const required = typeof release.body === "string" ? /Requires LearnHarness \**v?(\d+\.\d+\.\d+)\** or newer/i.exec(release.body)?.[1] : undefined;
	if (required && compareVersions(required, options.floor) > 0) info.requiresAppVersion = required;
	return info;
}

/** Read every file in a zip archive (stored or deflated, no zip64), unpacking at most maxBytes in all. */
export function readZip(zip: Buffer, maxBytes = MAX_UNPACKED_BYTES): Map<string, Buffer> {
	const bad = (why: string): never => {
		throw new Error(`The downloaded update is not a valid zip (${why}).`);
	};
	let budget = maxBytes;
	let end = -1;
	for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
		if (zip.readUInt32LE(i) === 0x06054b50) {
			end = i;
			break;
		}
	}
	if (end < 0) bad("no end record");
	const count = zip.readUInt16LE(end + 10);
	let offset = zip.readUInt32LE(end + 16);
	const files = new Map<string, Buffer>();
	for (let n = 0; n < count; n++) {
		if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) bad("broken directory");
		const method = zip.readUInt16LE(offset + 10);
		const crc = zip.readUInt32LE(offset + 16);
		const compressedSize = zip.readUInt32LE(offset + 20);
		const size = zip.readUInt32LE(offset + 24);
		const nameLength = zip.readUInt16LE(offset + 28);
		const extraLength = zip.readUInt16LE(offset + 30);
		const commentLength = zip.readUInt16LE(offset + 32);
		const local = zip.readUInt32LE(offset + 42);
		const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
		offset += 46 + nameLength + extraLength + commentLength;
		if (compressedSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) bad("zip64 is not supported");
		if (name.includes("\\") || name.startsWith("/") || name.split("/").includes("..")) bad(`unsafe path ${name}`);
		if (name.endsWith("/")) continue;
		if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) bad("broken file header");
		const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		const raw = zip.subarray(start, start + compressedSize);
		if (raw.length !== compressedSize) bad("truncated file");
		if (size > budget) bad("too large when unpacked");
		budget -= size;
		const data =
			method === 0 ? Buffer.from(raw) : method === 8 ? (inflate(raw, size) ?? bad(`cannot unpack ${name}`)) : bad(`unsupported compression ${method}`);
		if (data.length !== size) bad(`wrong size for ${name}`);
		if (typeof zlib.crc32 === "function" && zlib.crc32(data) >>> 0 !== crc) bad(`checksum mismatch for ${name}`);
		files.set(name, data);
	}
	return files;
}

/** Inflate a deflated entry, stopping past its declared size (a mismatch is caught by the caller). */
function inflate(raw: Buffer, size: number): Buffer | undefined {
	try {
		return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
	} catch {
		return undefined;
	}
}

/** The release's mistracker/dist/ files, keyed by path inside dist/; checks the manifest.
 * floor and accepted are as in UpdateOptions. */
export function distFromZip(zip: Buffer, expectedVersion: string, floor: string, accepted?: string): Map<string, Buffer> {
	const prefix = `${PLUGIN_ID}/dist/`;
	const dist = new Map<string, Buffer>();
	for (const [name, data] of readZip(zip)) {
		if (!name.startsWith(prefix)) throw new Error(`The update contains an unexpected file: ${name}.`);
		dist.set(name.slice(prefix.length), data);
	}
	const manifestData = dist.get("manifest.json");
	if (!manifestData) throw new Error("The update has no manifest.json.");
	const manifest = JSON.parse(manifestData.toString("utf8")) as Record<string, unknown>;
	if (manifest.id !== PLUGIN_ID) throw new Error("The update is not a Mistracker package.");
	if (manifest.version !== expectedVersion) throw new Error(`The update says it is ${String(manifest.version)}, not ${expectedVersion}.`);
	if (!isVersion(manifest.minAppVersion)) throw new Error("The update doesn't say which LearnHarness it needs.");
	checkHostRequirement(expectedVersion, manifest.minAppVersion, floor, accepted);
	for (const key of ["main", "backend", "styles"]) {
		const file = manifest[key];
		if (typeof file === "string" && !dist.has(file)) throw new Error(`The update is missing ${file}.`);
	}
	if ([...dist.keys()].some(name => name === "data" || name.startsWith("data/"))) throw new Error("The update contains a data folder.");
	return dist;
}

/** Replace distDirectory with the given files; the old dist/ is restored if anything fails. */
export function swapDist(distDirectory: string, files: Map<string, Buffer>): void {
	if (path.basename(distDirectory) !== "dist") throw new Error("Mistracker can update itself only when installed as a community plugin.");
	const plugin = path.dirname(distDirectory);
	const stage = fs.mkdtempSync(path.join(plugin, ".update-"));
	const next = path.join(stage, "next");
	const previous = path.join(stage, "previous");
	let movedOld = false;
	let installed = false;
	let keepStage = false;
	try {
		for (const [name, data] of files) {
			const output = path.join(next, name);
			fs.mkdirSync(path.dirname(output), { recursive: true });
			fs.writeFileSync(output, data);
		}
		fs.renameSync(distDirectory, previous);
		movedOld = true;
		fs.renameSync(next, distDirectory);
		installed = true;
	} catch (error) {
		if (movedOld && !installed) {
			try {
				fs.renameSync(previous, distDirectory);
			} catch (rollbackError) {
				keepStage = true;
				throw new Error(`Update failed and the old version could not be put back. It is kept at ${previous}: ${errorText(rollbackError)}`, { cause: error });
			}
		}
		throw error;
	} finally {
		if (!keepStage) fs.rmSync(stage, { recursive: true, force: true });
	}
}

/** Read a response body, giving up as soon as it passes maxBytes. */
async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
	const tooLarge = () => new Error("The update download is unexpectedly large.");
	const declared = Number(response.headers.get("content-length") ?? Number.NaN);
	if (declared > maxBytes) {
		await response.body?.cancel();
		throw tooLarge();
	}
	if (!response.body) return Buffer.alloc(0);
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			throw tooLarge();
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks, total);
}

/** Download the release zip for info.latest and install it over distDirectory. */
export async function installUpdate(info: UpdateInfo, distDirectory: string, fetcher: Fetch, options: UpdateOptions): Promise<void> {
	const { signal } = options;
	const response = await fetcher(info.assetUrl, { headers: { "User-Agent": "mistracker-plugin" }, signal });
	if (!response.ok) throw new Error(`Could not download the update (GitHub answered ${response.status}).`);
	const zip = await readCapped(response, MAX_ZIP_BYTES);
	signal?.throwIfAborted();
	if (info.size !== undefined && zip.length !== info.size) throw new Error("The update download is incomplete. Try again.");
	if (info.sha256 && crypto.createHash("sha256").update(zip).digest("hex") !== info.sha256)
		throw new Error("The downloaded update doesn't match the release's checksum, so it was not installed.");
	swapDist(distDirectory, distFromZip(zip, info.latest, options.floor, options.acceptAppVersion));
}

export function updateOperations(ctx: Pick<PluginBackendContext, "manifest" | "directory" | "signal">) {
	/** Version installed by this activation's updater; the running code stays old until restart. */
	let installedVersion: string | undefined;
	let checked: UpdateInfo | undefined;
	let installing = false;
	return {
		"check-update": async () => {
			const current = ctx.manifest.version;
			if (installedVersion) return { current, installed: installedVersion };
			checked = undefined;
			checked = await checkForUpdate(current, fetch, { floor: ctx.manifest.minAppVersion, signal: ctx.signal });
			const { latest, newer, requiresAppVersion } = checked;
			return newer && requiresAppVersion ? { current, latest, newer, requiresAppVersion } : { current, latest, newer };
		},
		"install-update": async input => {
			if (installedVersion) return { installed: installedVersion };
			const accepted = input.acceptAppVersion;
			if (accepted !== undefined && !isVersion(accepted)) throw new Error("The confirmed LearnHarness version is not a version number.");
			if (!checked?.newer) throw new Error("Check for updates first.");
			if (installing) throw new Error("An update is already being installed.");
			const target = checked;
			// The release notes already asked for confirmation, so don't download without it.
			if (target.requiresAppVersion && accepted !== target.requiresAppVersion) return { requiresAppVersion: target.requiresAppVersion };
			installing = true;
			try {
				await installUpdate(target, ctx.directory, fetch, { floor: ctx.manifest.minAppVersion, acceptAppVersion: accepted, signal: ctx.signal });
			} catch (error) {
				// The zip can ask for more than its notes said; ask again for what it really needs.
				if (!(error instanceof HostRequirementError)) throw error;
				target.requiresAppVersion = error.required;
				return { requiresAppVersion: error.required };
			} finally {
				installing = false;
			}
			installedVersion = target.latest;
			return { installed: installedVersion };
		},
	} satisfies Partial<Handlers>;
}
