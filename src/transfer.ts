/** Export saved entries as Markdown or JSON, and import a JSON export. */
import { problemKey } from "./backfill.ts";
import { validateFields, type Entry, type EntryFields } from "./contract.ts";
import { savedEntries, savedSubjects, type StoreState } from "./store.ts";
import { asRecord, errorText } from "./util.ts";

export const EXPORT_FORMAT = "mistracker-export";
export const EXPORT_VERSION = 1;

export interface JsonExport {
	format: typeof EXPORT_FORMAT;
	version: typeof EXPORT_VERSION;
	exportedAt: string;
	entries: Entry[];
}

const day = (iso: string) => iso.slice(0, 10);

/** Every saved entry grouped by subject (most used subject first, newest entry first). */
export function exportMarkdown(state: StoreState, now = new Date()): string {
	const entries = savedEntries(state);
	const lines = [
		`# My mistakes (Mistracker export, ${day(now.toISOString())})`,
		"",
		"Mistakes I made while practising, saved in Mistracker and grouped by subject. Each entry gives the concept, its cause, the date, the problem, why I made the mistake and how to avoid it.",
	];
	for (const subject of savedSubjects(state)) {
		lines.push("", `## ${subject}`);
		for (const entry of entries.filter(entry => entry.subject === subject)) {
			lines.push("", `### ${entry.concept}`, "", `Cause: ${entry.cause} · ${day(entry.createdAt)}`);
			if (entry.problemStatement.trim()) lines.push("", "**Problem:**", "", entry.problemStatement.trim());
			lines.push("", "**Why:**", "", entry.whyHappened, "", "**How to avoid:**", "", entry.howToAvoid);
		}
	}
	return `${lines.join("\n")}\n`;
}

export function exportJson(state: StoreState, now = new Date()): JsonExport {
	// A suggested rewrite is a pending review in this library, not part of the entry.
	const entries = savedEntries(state).map(({ rewrite: _pending, ...entry }) => entry);
	return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), entries };
}

/** Entry ids are random UUIDs (crypto.randomUUID); anything else, such as "__proto__", is refused. */
const ENTRY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INVALID = "That file is not a Mistracker JSON export. Nothing was imported.";

function text(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function isoDate(value: unknown, fallback: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : fallback;
}

/** Parse and validate an export without changing anything; throws on any invalid entry. */
export function parseJsonExport(raw: string, now = new Date()): Entry[] {
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(INVALID);
	}
	const value = data as Partial<JsonExport> | null;
	if (!value || value.format !== EXPORT_FORMAT || !Array.isArray(value.entries)) throw new Error(INVALID);
	if (value.version !== EXPORT_VERSION) throw new Error("This export comes from a newer Mistracker. Update Mistracker, then import it. Nothing was imported.");
	const stamp = now.toISOString();
	const seen = new Set<string>();
	return value.entries.map((item, index) => {
		const input = asRecord(item);
		const id = input.id;
		if (typeof id !== "string" || !id.trim()) throw new Error(`Entry ${index + 1} has no id. Nothing was imported.`);
		if (!ENTRY_ID.test(id)) throw new Error(`Entry ${index + 1} has an invalid id. Nothing was imported.`);
		if (seen.has(id)) throw new Error(`Entry ${index + 1} repeats an id. Nothing was imported.`);
		seen.add(id);
		let fields: EntryFields;
		try {
			fields = validateFields(input);
		} catch (error) {
			throw new Error(`Entry ${index + 1}: ${errorText(error)} Nothing was imported.`);
		}
		const createdAt = isoDate(input.createdAt, stamp);
		const updatedAt = isoDate(input.updatedAt, createdAt);
		return {
			...fields,
			id,
			status: "saved",
			chatId: text(input.chatId),
			sessionTitle: text(input.sessionTitle),
			problemStatement: text(input.problemStatement),
			toolCallId: text(input.toolCallId),
			createdAt,
			updatedAt,
			...(input.origin === "import" ? { origin: "import" as const } : {}),
			...(typeof input.style === "string" && input.style ? { style: input.style } : {}),
		} satisfies Entry;
	});
}

/** Merge imported entries into the library. A new entry is added; a pending, dismissed or
 * deleted entry with the same id is replaced by the saved import; a saved entry is replaced
 * only when the import was edited more recently. An entry drafted from a past session also
 * marks its problem as handled, so **Find problems** does not draft (and pay for) it again.
 * Returns how many were added, updated and skipped. */
export function addImported(state: StoreState, entries: Entry[], now = new Date()): { added: number; updated: number; skipped: number } {
	let added = 0;
	let updated = 0;
	for (const entry of entries) {
		if (entry.origin === "import" && entry.chatId && entry.toolCallId) {
			const key = problemKey(entry.chatId, entry.toolCallId);
			if (!Object.hasOwn(state.imports, key)) state.imports[key] = { at: now.toISOString(), entryId: entry.id };
		}
		const existing = Object.hasOwn(state.entries, entry.id) ? state.entries[entry.id] : undefined;
		if (existing?.status === "saved") {
			if (!(Date.parse(entry.updatedAt) > Date.parse(existing.updatedAt))) continue;
			updated++;
		} else {
			added++;
		}
		state.entries[entry.id] = entry;
	}
	return { added, updated, skipped: entries.length - added - updated };
}
