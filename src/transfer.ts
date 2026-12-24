/** Export the library as Markdown or JSON, and import a JSON export. */
import { problemKey } from "./backfill.ts";
import {
	validateCustomStyle,
	validateFields,
	validateModel,
	validateSubject,
	validateSubjectLook,
	type Entry,
	type EntryFields,
	type ImportedSetting,
	type ImportResult,
	type Rewrite,
	type Settings,
	type SubjectLookRecord,
} from "./contract.ts";
import { checkRewrite } from "./drafting.ts";
import { isExpired, savedEntries, savedSubjects, type ImportRecord, type StoreState } from "./store.ts";
import { asRecord, errorText, isRecord } from "./util.ts";

export const EXPORT_FORMAT = "mistracker-export";
export const EXPORT_VERSION = 1;

export interface JsonExport {
	format: typeof EXPORT_FORMAT;
	version: typeof EXPORT_VERSION;
	exportedAt: string;
	/** Saved entries only: every version saves whatever it finds here without asking. */
	entries: Entry[];
	/* The rest was added after 0.5.0. Older exports lack it, and older versions ignore it. */
	/** Proposals and imported drafts the learner has not saved or dismissed yet. */
	drafts?: Entry[];
	settings?: Settings;
	subjectLooks?: SubjectLookRecord[];
	/** Problems an import already handled, so a restored library doesn't pay to draft them again. */
	imports?: Record<string, ImportRecord>;
}

/** A parsed export, with the parts an older one lacks left empty. */
export type ImportFile = Required<Pick<JsonExport, "entries" | "drafts" | "settings" | "subjectLooks" | "imports">>;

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

/** Everything the store holds except dismissed and deleted entries. */
export function exportJson(state: StoreState, now = new Date()): JsonExport {
	return {
		format: EXPORT_FORMAT,
		version: EXPORT_VERSION,
		exportedAt: now.toISOString(),
		entries: savedEntries(state),
		drafts: Object.values(state.entries).filter(entry => entry.status === "pending"),
		settings: state.settings,
		subjectLooks: state.subjectLooks,
		imports: state.imports,
	};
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

/** A suggested rewrite still waiting for review; absent or unusable without the style it was written in. */
function parseRewrite(value: unknown, stamp: string): Rewrite | undefined {
	const input = asRecord(value);
	if (typeof input.style !== "string" || !input.style) return undefined;
	return { ...checkRewrite(input), style: input.style, createdAt: isoDate(input.createdAt, stamp) };
}

/** Parse and validate an export without changing anything; throws on any invalid entry. */
export function parseJsonExport(raw: string, now = new Date()): ImportFile {
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(INVALID);
	}
	const value = data as Partial<Record<keyof JsonExport, unknown>> | null;
	if (!value || value.format !== EXPORT_FORMAT || !Array.isArray(value.entries)) throw new Error(INVALID);
	if (value.version !== EXPORT_VERSION) throw new Error("This export comes from a newer Mistracker. Update Mistracker, then import it. Nothing was imported.");
	const stamp = now.toISOString();
	const seen = new Set<string>();
	const parseEntry = (item: unknown, name: string, status: "saved" | "pending"): Entry => {
		const input = asRecord(item);
		const id = input.id;
		if (typeof id !== "string" || !id.trim()) throw new Error(`${name} has no id. Nothing was imported.`);
		if (!ENTRY_ID.test(id)) throw new Error(`${name} has an invalid id. Nothing was imported.`);
		if (seen.has(id)) throw new Error(`${name} repeats an id. Nothing was imported.`);
		seen.add(id);
		let fields: EntryFields;
		let rewrite: Rewrite | undefined;
		try {
			fields = validateFields(input);
			if (status === "saved") rewrite = parseRewrite(input.rewrite, stamp);
		} catch (error) {
			throw new Error(`${name}: ${errorText(error)} Nothing was imported.`);
		}
		const createdAt = isoDate(input.createdAt, stamp);
		const updatedAt = isoDate(input.updatedAt, createdAt);
		return {
			...fields,
			id,
			status,
			chatId: text(input.chatId),
			sessionTitle: text(input.sessionTitle),
			problemStatement: text(input.problemStatement),
			toolCallId: text(input.toolCallId),
			createdAt,
			updatedAt,
			...(input.origin === "import" ? { origin: "import" as const } : {}),
			...(typeof input.style === "string" && input.style ? { style: input.style } : {}),
			...(rewrite ? { rewrite } : {}),
		} satisfies Entry;
	};
	return {
		entries: value.entries.map((item, index) => parseEntry(item, `Entry ${index + 1}`, "saved")),
		drafts: (Array.isArray(value.drafts) ? value.drafts : []).map((item, index) => parseEntry(item, `Draft ${index + 1}`, "pending")),
		settings: parseSettings(value.settings),
		subjectLooks: parseLooks(value.subjectLooks),
		imports: parseImports(value.imports, stamp),
	};
}

function parseSettings(value: unknown): Settings {
	const input = asRecord(value);
	try {
		return { customStyle: validateCustomStyle(input.customStyle ?? ""), ...(input.model ? { model: validateModel(input.model) } : {}) };
	} catch (error) {
		throw new Error(`Settings: ${errorText(error)} Nothing was imported.`);
	}
}

/** A look this copy can't show, such as a picture added in a newer version, is left out: the
 * subject then keeps its default look, which is no reason to refuse the entries. */
function parseLooks(value: unknown): SubjectLookRecord[] {
	const looks = new Map<string, SubjectLookRecord>();
	for (const item of Array.isArray(value) ? value : []) {
		const { subject: name, ...look } = asRecord(item);
		try {
			const subject = validateSubject(name);
			looks.set(subject, { subject, ...validateSubjectLook(look) });
		} catch {}
	}
	return [...looks.values()];
}

/** Keys are backfill.problemKey values, which always hold a colon; anything else, such as
 * "__proto__", is left out. */
function parseImports(value: unknown, stamp: string): Record<string, ImportRecord> {
	const imports: Record<string, ImportRecord> = {};
	for (const [key, item] of Object.entries(asRecord(value))) {
		if (!key.includes(":") || !isRecord(item)) continue;
		imports[key] = { at: isoDate(item.at, stamp), ...(typeof item.entryId === "string" ? { entryId: item.entryId } : {}) };
	}
	return imports;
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

/** What to do with a setting from the file: only one the learner hasn't set here is filled in. */
function importedSetting(own: unknown, incoming: unknown): ImportedSetting | undefined {
	if (!incoming || JSON.stringify(own) === JSON.stringify(incoming)) return undefined;
	return own ? "kept" : "restored";
}

/** Merge a whole export into the library. Apart from newer edits to saved entries, it only adds
 * what is missing: a draft whose problem this library already handled, and a look or setting the
 * learner already chose here, stay as they are. */
export function mergeImport(state: StoreState, file: ImportFile, now = new Date()): ImportResult {
	const result: ImportResult = { ...addImported(state, file.entries, now), drafts: 0, looks: 0 };

	const handled = new Set([...Object.keys(state.imports), ...Object.values(state.entries).map(entry => problemKey(entry.chatId, entry.toolCallId))]);
	for (const draft of file.drafts) {
		if (Object.hasOwn(state.entries, draft.id) || handled.has(problemKey(draft.chatId, draft.toolCallId)) || isExpired(draft, now.getTime())) continue;
		state.entries[draft.id] = draft;
		result.drafts++;
	}
	// After the drafts, whose own records would otherwise count their problems as handled.
	for (const [key, record] of Object.entries(file.imports)) if (!Object.hasOwn(state.imports, key)) state.imports[key] = record;

	const styled = new Set(state.subjectLooks.map(look => look.subject));
	const looks = file.subjectLooks.filter(look => !styled.has(look.subject));
	state.subjectLooks.push(...looks);
	result.looks = looks.length;

	const { customStyle, model } = file.settings;
	const styleOutcome = importedSetting(state.settings.customStyle, customStyle);
	if (styleOutcome) result.style = styleOutcome;
	if (styleOutcome === "restored") state.settings.customStyle = customStyle;
	const modelOutcome = importedSetting(state.settings.model, model);
	if (modelOutcome) result.model = modelOutcome;
	if (modelOutcome === "restored") state.settings.model = model;
	return result;
}
