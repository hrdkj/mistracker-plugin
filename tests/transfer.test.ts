import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry } from "../src/contract.ts";
import type { StoreState } from "../src/store.ts";
import { addImported, exportJson, exportMarkdown, mergeImport, parseJsonExport } from "../src/transfer.ts";

function entry(id: string, overrides: Partial<Entry> = {}): Entry {
	return {
		id,
		subject: "Statistics",
		concept: `Concept ${id}`,
		cause: "Mix-up",
		whyHappened: "I swapped them.",
		howToAvoid: "Label both first.",
		status: "saved",
		chatId: "chat1",
		sessionTitle: "Session",
		problemStatement: "",
		toolCallId: id,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function state(...entries: Entry[]): StoreState {
	return { version: 2, revision: 0, entries: Object.fromEntries(entries.map(e => [e.id, e])), settings: { customStyle: "" }, imports: {}, subjectLooks: [] };
}

/** A valid entry id, as the plugin makes them. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const roundTrip = (s: StoreState) => parseJsonExport(JSON.stringify(exportJson(s)));

test("import keeps each entry's own updatedAt", () => {
	const [imported] = roundTrip(state(entry(uuid(1), { updatedAt: "2026-03-01T00:00:00.000Z" }))).entries;
	assert.equal(imported!.updatedAt, "2026-03-01T00:00:00.000Z");
});

test("import falls back to createdAt when updatedAt is missing or invalid", () => {
	const raw = { format: "mistracker-export", version: 1, entries: [{ ...entry(uuid(1)), updatedAt: "nope" }] };
	assert.equal(parseJsonExport(JSON.stringify(raw)).entries[0]!.updatedAt, "2026-01-01T00:00:00.000Z");
});

test("import replaces a saved entry only when the imported copy is newer", () => {
	const local = state(
		entry("older-local", { concept: "local", updatedAt: "2026-01-01T00:00:00.000Z" }),
		entry("newer-local", { concept: "local", updatedAt: "2026-05-01T00:00:00.000Z" }),
		entry("same", { concept: "local" }),
		entry("dismissed", { status: "dismissed", concept: "local" }),
	);
	const incoming = [
		entry("older-local", { concept: "imported", updatedAt: "2026-02-01T00:00:00.000Z" }),
		entry("newer-local", { concept: "imported", updatedAt: "2026-02-01T00:00:00.000Z" }),
		entry("same", { concept: "imported" }),
		entry("dismissed", { concept: "imported" }),
		entry("new", { concept: "imported" }),
	];
	assert.deepEqual(addImported(local, incoming), { added: 2, updated: 1, skipped: 2 });
	const concept = (id: string) => local.entries[id]!.concept;
	assert.equal(concept("older-local"), "imported");
	assert.equal(concept("newer-local"), "local");
	assert.equal(concept("same"), "local", "a tie keeps the local copy");
	assert.equal(concept("dismissed"), "imported");
	assert.equal(local.entries.dismissed!.status, "saved");
	assert.equal(concept("new"), "imported");
});

test("JSON export keeps saved entries, newest first, apart from ones still to decide on, and leaves out removed ones", () => {
	const s = state(
		entry("old", { createdAt: "2026-01-01T00:00:00.000Z" }),
		entry("new", { createdAt: "2026-02-01T00:00:00.000Z" }),
		entry("pending", { status: "pending" }),
		entry("deleted", { status: "deleted" }),
	);
	assert.deepEqual(
		exportJson(s).entries.map(e => e.id),
		["new", "old"],
		"older versions save everything in entries, so nothing undecided may be there",
	);
	assert.deepEqual(
		exportJson(s).drafts!.map(e => e.id),
		["pending"],
	);
	assert.doesNotMatch(JSON.stringify(exportJson(s)), /"deleted"/);
});

const NOW = new Date("2026-06-01T00:00:00.000Z");

test("a library comes back whole from its JSON export", () => {
	const source = state(entry(uuid(1)), entry(uuid(2), { status: "pending", origin: "import", toolCallId: "c2" }));
	source.settings = { customStyle: "Write in Spanish.", model: { provider: "acme", id: "strong" } };
	source.subjectLooks = [{ subject: "Statistics", icon: "sigma", color: "rose" }];
	source.imports = { "chat1:c2": { at: "2026-01-01T00:00:00.000Z", entryId: uuid(2) }, "chat1:c3": { at: "2026-01-01T00:00:00.000Z" } };

	const target = state();
	assert.deepEqual(mergeImport(target, roundTrip(source), NOW), {
		added: 1,
		updated: 0,
		skipped: 0,
		drafts: 1,
		looks: 1,
		style: "restored",
		model: "restored",
	});
	assert.deepEqual(target, source);
	assert.deepEqual(mergeImport(target, roundTrip(source), NOW), { added: 0, updated: 0, skipped: 1, drafts: 0, looks: 0 }, "a second import changes nothing");
	assert.deepEqual(target, source);
});

test("import only fills gaps: decisions, looks and settings made here stay", () => {
	const source = state(
		entry(uuid(1), { status: "pending", origin: "import", toolCallId: "c1" }),
		entry(uuid(2), { status: "pending", origin: "import", toolCallId: "c2" }),
		entry(uuid(3), { status: "pending", toolCallId: "old-proposal" }),
	);
	source.settings = { customStyle: "Theirs." };
	source.subjectLooks = [
		{ subject: "Statistics", icon: "sigma" },
		{ subject: "Biology", icon: "dna" },
	];
	source.imports = { "chat1:c2": { at: "2026-01-01T00:00:00.000Z", entryId: uuid(2) } };

	const target = state(entry(uuid(1), { status: "dismissed", toolCallId: "c1" }));
	target.settings = { customStyle: "Mine." };
	target.subjectLooks = [{ subject: "Statistics", color: "sky" }];
	target.imports = { "chat1:c2": { at: "2026-05-01T00:00:00.000Z" } };
	assert.deepEqual(mergeImport(target, roundTrip(source), NOW), { added: 0, updated: 0, skipped: 0, drafts: 0, looks: 1, style: "kept" });
	assert.equal(target.entries[uuid(1)]!.status, "dismissed", "a dismissed draft does not come back");
	assert.equal(target.entries[uuid(2)], undefined, "a problem already handled here is not offered again");
	assert.equal(target.entries[uuid(3)], undefined, "an expired proposal stays gone");
	assert.equal(target.settings.customStyle, "Mine.");
	assert.deepEqual(target.subjectLooks, [
		{ subject: "Statistics", color: "sky" },
		{ subject: "Biology", icon: "dna" },
	]);
	assert.equal(target.imports["chat1:c2"]!.at, "2026-05-01T00:00:00.000Z");
});

test("parse accepts an export from 0.5.0 or older, and skips looks and records it can't use", () => {
	const old = { format: "mistracker-export", version: 1, entries: [{ ...entry(uuid(1)), style: "2:default" }] };
	const { entries, ...rest } = parseJsonExport(JSON.stringify(old));
	assert.deepEqual(entries, [entry(uuid(1))], "the writing style 0.5.0 stamped on entries is not kept");
	assert.deepEqual(rest, { drafts: [], settings: { customStyle: "" }, subjectLooks: [], imports: {} });

	const raw = `{"format":"mistracker-export","version":1,"entries":[],
		"subjectLooks":[{"subject":"A","icon":"from-the-future"},{"subject":"B","icon":"dna"},{"subject":"C","emoji":"🎲"},{"subject":"D","emoji":"🎲","color":"rose"},null],
		"imports":{"__proto__":{"at":"x"},"s:1":{"at":"nope"},"s:2":null}}`;
	const parsed = parseJsonExport(raw, NOW);
	assert.deepEqual(parsed.subjectLooks, [
		{ subject: "B", icon: "dna" },
		{ subject: "D", color: "rose" },
	]);
	assert.deepEqual(parsed.imports, { "s:1": { at: NOW.toISOString() } });

	const wrap = (extra: object) => JSON.stringify({ ...old, ...extra });
	assert.throws(() => parseJsonExport(wrap({ drafts: [entry(uuid(1))] })), { message: "Draft 1 repeats an id. Nothing was imported." });
	assert.throws(() => parseJsonExport(wrap({ settings: { customStyle: "x".repeat(2001) } })), /^Error: Settings: .* Nothing was imported\.$/);
});

test("Markdown export is one file, subjects by entry count, problem only when present", () => {
	const s = state(
		entry("a", { subject: "Biology" }),
		entry("b", { subject: "Statistics", problemStatement: "  Find the mean.  " }),
		entry("c", { subject: "Statistics" }),
	);
	const markdown = exportMarkdown(s, new Date("2026-04-02T10:00:00Z"));
	assert.match(markdown, /^# My mistakes \(Mistracker export, 2026-04-02\)/);
	assert.ok(markdown.indexOf("## Statistics") < markdown.indexOf("## Biology"));
	assert.equal(markdown.match(/\*\*Problem:\*\*/g)?.length, 1);
	assert.match(markdown, /\*\*Problem:\*\*\n\nFind the mean\.\n/);
	assert.ok(markdown.endsWith("\n"));
});

test("parse rejects missing, invalid and repeated ids", () => {
	const wrap = (entries: unknown[]) => JSON.stringify({ format: "mistracker-export", version: 1, entries });
	assert.throws(() => parseJsonExport(wrap([{ ...entry(uuid(1)), id: "" }])), /Entry 1 has no id/);
	assert.throws(() => parseJsonExport(wrap([entry(uuid(1)), entry(uuid(1))])), /Entry 2 repeats an id/);
	for (const id of ["__proto__", "constructor", "hasOwnProperty", "a"]) {
		assert.throws(() => parseJsonExport(wrap([entry(uuid(1)), entry(id)])), { message: "Entry 2 has an invalid id. Nothing was imported." });
	}
	assert.equal(parseJsonExport(wrap([entry(uuid(1).toUpperCase())])).entries.length, 1);
	assert.throws(() => parseJsonExport(wrap([null])), /Entry 1 has no id/);
	assert.throws(() => parseJsonExport("null"), /not a Mistracker JSON export/);
});
