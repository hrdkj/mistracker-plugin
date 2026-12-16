import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkForUpdate, compareVersions, distFromZip, installUpdate, readZip, swapDist, type Fetch } from "../src/update.ts";
import { setup } from "./helpers.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mistracker-update-"));
const FLOOR = "0.6.0";
const options = { floor: FLOOR };

/** Build a release-shaped zip (mistracker/dist/...) with the system zip tool. */
function releaseZip(version: string, options: { stored?: boolean; extra?: Record<string, string>; manifest?: object } = {}): Buffer {
	const stage = temp();
	const dist = path.join(stage, "mistracker", "dist");
	fs.mkdirSync(dist, { recursive: true });
	const manifest = options.manifest ?? { id: "mistracker", version, minAppVersion: FLOOR, main: "main.js", backend: "backend.cjs", styles: "styles.css" };
	const files: Record<string, string> = { "manifest.json": JSON.stringify(manifest), "main.js": `// main ${version}\n`.repeat(50), "backend.cjs": `// backend ${version}\n`, "styles.css": "", ...options.extra };
	for (const [name, content] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(stage, name.startsWith("../") ? name.slice(3) : path.join("mistracker/dist", name))), { recursive: true });
		fs.writeFileSync(name.startsWith("../") ? path.join(stage, name.slice(3)) : path.join(dist, name), content);
	}
	const zip = path.join(stage, "out.zip");
	execFileSync("zip", ["-r", "-X", "-q", ...(options.stored ? ["-0"] : []), zip, "."], { cwd: stage });
	return fs.readFileSync(zip);
}

function installed(version = "0.3.0") {
	const plugin = temp();
	const dist = path.join(plugin, "dist");
	fs.mkdirSync(dist);
	fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ id: "mistracker", version }));
	fs.mkdirSync(path.join(plugin, "data"));
	fs.writeFileSync(path.join(plugin, "data", "mistracker.json"), "{\"keep\":true}");
	return { plugin, dist };
}

function fakeFetch(version: string, zip: Buffer, release: { body?: string; digest?: string; size?: number } = {}): Fetch {
	const { body, ...asset } = release;
	return async url => url.includes("api.github.com")
		? new Response(JSON.stringify({ tag_name: `v${version}`, body, assets: [{ name: `mistracker-${version}.zip`, browser_download_url: `https://example.test/mistracker-${version}.zip`, ...asset }] }))
		: new Response(new Uint8Array(zip));
}

const sha256 = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");

test("versions compare numerically", () => {
	assert.ok(compareVersions("0.10.0", "0.9.9") > 0);
	assert.ok(compareVersions("0.3.0", "0.3.1") < 0);
	assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});

test("reads deflated and stored zips", () => {
	for (const stored of [false, true]) {
		const files = readZip(releaseZip("0.4.0", { stored }));
		assert.equal(files.get("mistracker/dist/main.js")?.toString(), "// main 0.4.0\n".repeat(50));
		assert.ok(!files.has("mistracker/dist/"), "directories are skipped");
	}
	assert.throws(() => readZip(Buffer.from("not a zip")), /not a valid zip/);
});

test("rejects packages that are not this release", () => {
	assert.throws(() => distFromZip(releaseZip("0.4.0"), "0.5.0", FLOOR), /says it is 0.4.0, not 0.5.0/);
	assert.throws(() => distFromZip(releaseZip("0.4.0", { manifest: { id: "other", version: "0.4.0" } }), "0.4.0", FLOOR), /not a Mistracker package/);
	assert.throws(() => distFromZip(releaseZip("0.4.0", { extra: { "../stray.txt": "x" } }), "0.4.0", FLOOR), /unexpected file: stray.txt/);
	assert.throws(() => distFromZip(releaseZip("0.4.0", { extra: { "data/mistracker.json": "{}" } }), "0.4.0", FLOOR), /data folder/);
	assert.throws(() => distFromZip(releaseZip("0.4.0", { manifest: { id: "mistracker", version: "0.4.0" } }), "0.4.0", FLOOR), /which LearnHarness it needs/);
});

test("installs a release that needs a newer LearnHarness than this copy's only when confirmed", () => {
	const manifest = (minAppVersion: string) => ({ id: "mistracker", version: "0.4.0", minAppVersion, main: "main.js", backend: "backend.cjs", styles: "styles.css" });
	const needs = releaseZip("0.4.0", { manifest: manifest("9.9.9") });
	assert.throws(() => distFromZip(needs, "0.4.0", FLOOR), /Mistracker 0.4.0 needs LearnHarness 9.9.9 or newer/);
	assert.throws(() => distFromZip(needs, "0.4.0", FLOOR, "9.9.8"), /needs LearnHarness 9.9.9/, "a different confirmed version is refused");
	assert.ok(distFromZip(needs, "0.4.0", FLOOR, "9.9.9").has("main.js"), "the confirmed version installs");
	assert.throws(() => distFromZip(releaseZip("0.4.0", { manifest: manifest("0.10.0") }), "0.4.0", "0.9.0"), /needs LearnHarness 0.10.0/, "parts compare as numbers");
	assert.ok(distFromZip(releaseZip("0.4.0", { manifest: manifest(FLOOR) }), "0.4.0", FLOOR).has("main.js"), "the same requirement installs");
	assert.ok(distFromZip(releaseZip("0.4.0", { manifest: manifest("0.5.9") }), "0.4.0", FLOOR).has("main.js"), "a lower requirement installs");
});

test("an unpacked size over the budget is refused before inflating", () => {
	const zip = releaseZip("0.4.0", { extra: { "big.txt": "x".repeat(4096) } });
	assert.ok(readZip(zip).has("mistracker/dist/big.txt"));
	assert.throws(() => readZip(zip, 4096), /too large when unpacked/);
});

test("a deflated file that unpacks past its declared size is refused", () => {
	const zip = releaseZip("0.4.0");
	const name = Buffer.from("mistracker/dist/main.js");
	let entry = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
	while (!zip.subarray(entry + 46, entry + 46 + name.length).equals(name)) entry = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), entry + 4);
	assert.equal(zip.readUInt16LE(entry + 10), 8, "main.js is deflated");
	zip.writeUInt32LE(10, entry + 24);
	assert.throws(() => readZip(zip), /cannot unpack mistracker\/dist\/main.js/);
});

test("checks GitHub and installs the new dist, keeping data", async () => {
	const { plugin, dist } = installed();
	const fetcher = fakeFetch("0.4.0", releaseZip("0.4.0"));
	const info = await checkForUpdate("0.3.0", fetcher, options);
	assert.equal(info.latest, "0.4.0");
	assert.equal(info.newer, true);
	assert.equal((await checkForUpdate("0.4.0", fetcher, options)).newer, false);

	await installUpdate(info, dist, fetcher, options);
	assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.4.0");
	assert.equal(fs.readFileSync(path.join(dist, "backend.cjs"), "utf8"), "// backend 0.4.0\n");
	assert.equal(fs.readFileSync(path.join(plugin, "data", "mistracker.json"), "utf8"), "{\"keep\":true}");
	assert.deepEqual(fs.readdirSync(plugin).sort(), ["data", "dist"], "the staging folder is removed");
});

test("the check reports a newer LearnHarness requirement from the release notes before anything is downloaded", async () => {
	const zip = releaseZip("0.4.0");
	const downloads: string[] = [];
	const notes = (body: string): Fetch => async (url, init) => {
		if (!url.includes("api.github.com")) downloads.push(url);
		return fakeFetch("0.4.0", zip, { body })(url, init);
	};
	assert.equal((await checkForUpdate("0.3.0", notes("Requires LearnHarness **9.9.9** or newer.\n\n## What's new"), options)).requiresAppVersion, "9.9.9");
	assert.equal((await checkForUpdate("0.3.0", notes(`Requires LearnHarness ${FLOOR} or newer.`), options)).requiresAppVersion, undefined, "the floor itself needs no confirmation");
	assert.deepEqual(downloads, []);
});

test("installs only a download that matches the release's checksum and size", async () => {
	const zip = releaseZip("0.4.0");
	const good = fakeFetch("0.4.0", zip, { digest: `sha256:${sha256(zip).toUpperCase()}`, size: zip.length });
	const { dist } = installed();
	await installUpdate(await checkForUpdate("0.3.0", good, options), dist, good, options);
	assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.4.0");

	const other = installed();
	const tampered = fakeFetch("0.4.0", zip, { digest: `sha256:${sha256(Buffer.from("something else"))}` });
	await assert.rejects(installUpdate(await checkForUpdate("0.3.0", tampered, options), other.dist, tampered, options), /doesn't match the release's checksum/);
	const short = fakeFetch("0.4.0", zip, { size: zip.length + 1 });
	await assert.rejects(installUpdate(await checkForUpdate("0.3.0", short, options), other.dist, short, options), /incomplete/);
	assert.equal(JSON.parse(fs.readFileSync(path.join(other.dist, "manifest.json"), "utf8")).version, "0.3.0", "nothing was installed");
});

test("refuses an oversized download", async () => {
	const zip = releaseZip("0.4.0");
	const listed = fakeFetch("0.4.0", zip, { size: 21 * 1024 * 1024 });
	await assert.rejects(checkForUpdate("0.3.0", listed, options), /unexpectedly large/);

	const { dist } = installed();
	const info = await checkForUpdate("0.3.0", fakeFetch("0.4.0", zip), options);
	const declared: Fetch = async () => new Response(new Uint8Array(zip), { headers: { "content-length": String(21 * 1024 * 1024) } });
	await assert.rejects(installUpdate(info, dist, declared, options), /unexpectedly large/);
	let pulled = 0;
	const endless: Fetch = async () => new Response(new ReadableStream({
		pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024 * 1024)); },
	}));
	await assert.rejects(installUpdate(info, dist, endless, options), /unexpectedly large/);
	assert.ok(pulled <= 22, "the download stops soon after passing the limit");
	assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.3.0");
});

test("a failed swap leaves the old dist in place", () => {
	const { plugin, dist } = installed();
	const files = new Map([["manifest.json", Buffer.from("{}")], ["sub", Buffer.from("file")], ["sub/x.js", Buffer.from("conflict")]]);
	assert.throws(() => swapDist(dist, files));
	assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.3.0");
	assert.deepEqual(fs.readdirSync(plugin).sort(), ["data", "dist"]);
});

test("refuses to update a plugin that is not installed in a dist folder", () => {
	assert.throws(() => swapDist(path.join(temp(), "mistracker"), new Map()), /community plugin/);
});

test("reports a release without the zip asset", async () => {
	const fetcher: Fetch = async () => new Response(JSON.stringify({ tag_name: "v0.4.0", assets: [] }));
	await assert.rejects(checkForUpdate("0.3.0", fetcher, options), /has no mistracker-0.4.0.zip/);
});

test("the settings page checks for an update, installs it once and then asks for a restart", async () => {
	const { plugin, dist } = installed();
	fs.rmSync(path.join(plugin, "data", "mistracker.json"));
	const { call } = setup(path.join(plugin, "data"), { sessions: [] });
	const original = globalThis.fetch;
	globalThis.fetch = fakeFetch("0.4.0", releaseZip("0.4.0")) as typeof fetch;
	try {
		await assert.rejects(async () => call("install-update"), /Check for updates first/);
		assert.deepEqual(await call("check-update"), { current: "0.3.0", latest: "0.4.0", newer: true });
		assert.deepEqual(await call("install-update"), { installed: "0.4.0" });
		assert.equal(JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version, "0.4.0");
		assert.deepEqual(await call("check-update"), { current: "0.3.0", installed: "0.4.0" }, "no second check until restart");
		assert.deepEqual(await call("install-update"), { installed: "0.4.0" });
	} finally {
		globalThis.fetch = original;
	}
});

/** A plugin installed at 0.3.0 whose settings page talks to a fake GitHub. */
function updatingPlugin() {
	const { plugin, dist } = installed();
	fs.rmSync(path.join(plugin, "data", "mistracker.json"));
	const { call } = setup(path.join(plugin, "data"), { sessions: [] });
	const version = () => JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8")).version;
	return { call, version };
}

const needing = (minAppVersion: string) => releaseZip("0.4.0", { manifest: { id: "mistracker", version: "0.4.0", minAppVersion, main: "main.js", backend: "backend.cjs", styles: "styles.css" } });

async function withFetch(fetcher: Fetch, run: () => Promise<void>): Promise<void> {
	const original = globalThis.fetch;
	globalThis.fetch = fetcher as typeof fetch;
	try { await run(); } finally { globalThis.fetch = original; }
}

test("the settings page installs an update that needs a newer LearnHarness only after you confirm it", async () => {
	const { call, version } = updatingPlugin();
	const downloads: string[] = [];
	const github = fakeFetch("0.4.0", needing("9.9.9"), { body: "Requires LearnHarness 9.9.9 or newer." });
	await withFetch(async (url, init) => {
		if (!url.includes("api.github.com")) downloads.push(url);
		return github(url, init);
	}, async () => {
		assert.deepEqual(await call("check-update"), { current: "0.3.0", latest: "0.4.0", newer: true, requiresAppVersion: "9.9.9" });
		assert.deepEqual(await call("install-update"), { requiresAppVersion: "9.9.9" }, "refused without confirmation");
		assert.deepEqual(await call("install-update", { acceptAppVersion: "9.9.8" }), { requiresAppVersion: "9.9.9" }, "refused for another version");
		assert.deepEqual(downloads, [], "nothing is downloaded before you confirm");
		await assert.rejects(async () => call("install-update", { acceptAppVersion: 9 }), /not a version number/);
		await assert.rejects(async () => call("install-update", { acceptAppVersion: "9.9" }), /not a version number/);
		assert.equal(version(), "0.3.0");
		assert.deepEqual(await call("install-update", { acceptAppVersion: "9.9.9" }), { installed: "0.4.0" });
		assert.equal(version(), "0.4.0");
	});
});

test("the settings page checks the zip's own requirement against what you confirmed", async () => {
	const { call, version } = updatingPlugin();
	await withFetch(fakeFetch("0.4.0", needing("9.9.9")), async () => {
		assert.deepEqual(await call("check-update"), { current: "0.3.0", latest: "0.4.0", newer: true }, "notes without the line can't warn early");
		assert.deepEqual(await call("install-update"), { requiresAppVersion: "9.9.9" });
		assert.equal(version(), "0.3.0");
		assert.deepEqual(await call("install-update", { acceptAppVersion: "9.9.9" }), { installed: "0.4.0" });
	});

	const other = updatingPlugin();
	await withFetch(fakeFetch("0.4.0", needing("9.9.9"), { body: "Requires LearnHarness 9.9.8 or newer." }), async () => {
		assert.equal((await other.call("check-update")).requiresAppVersion, "9.9.8");
		assert.deepEqual(await other.call("install-update", { acceptAppVersion: "9.9.8" }), { requiresAppVersion: "9.9.9" }, "the zip asks for more than you confirmed");
		assert.equal(other.version(), "0.3.0");
	});
});
