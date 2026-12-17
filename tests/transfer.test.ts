import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry } from "../src/contract.ts";
import type { StoreState } from "../src/store.ts";
import { addImported, exportJson, exportMarkdown, parseJsonExport } from "../src/transfer.ts";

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
	const [imported] = roundTrip(state(entry(uuid(1), { updatedAt: "2026-03-01T00:00:00.000Z" })));
	assert.equal(imported!.updatedAt, "2026-03-01T00:00:00.000Z");
});

test("import falls back to createdAt when updatedAt is missing or invalid", () => {
	const raw = { format: "mistracker-export", version: 1, entries: [{ ...entry(uuid(1)), updatedAt: "nope" }] };
	assert.equal(parseJsonExport(JSON.stringify(raw))[0]!.updatedAt, "2026-01-01T00:00:00.000Z");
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

test("JSON export holds only saved entries, newest first", () => {
	const s = state(
		entry("old", { createdAt: "2026-01-01T00:00:00.000Z" }),
		entry("new", { createdAt: "2026-02-01T00:00:00.000Z" }),
		entry("pending", { status: "pending" }),
		entry("deleted", { status: "deleted" }),
	);
	assert.deepEqual(
		exportJson(s).entries.map(e => e.id),
		["new", "old"],
	);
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
	assert.equal(parseJsonExport(wrap([entry(uuid(1).toUpperCase())])).length, 1);
	assert.throws(() => parseJsonExport(wrap([null])), /Entry 1 has no id/);
	assert.throws(() => parseJsonExport("null"), /not a Mistracker JSON export/);
});
