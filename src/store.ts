/** Plugin-owned JSON store under ctx.dataDirectory (pattern from Flashcards' store.cjs). */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { UNDO_RETENTION_MS, WRITING_FORMAT, type Cause, type Entry, type Settings, type SubjectLook, type SubjectLookRecord } from "./contract.ts";
import { errorText } from "./util.ts";

/** What an import decided for one concluded problem, so it is not drafted (or paid for) twice. */
export interface ImportRecord {
	at: string;
	/** The drafted entry's id, or absent when the drafter found nothing worth an entry. */
	entryId?: string;
}

export interface StoreState {
	version: 2;
	revision: number;
	entries: Record<string, Entry>;
	/** Added in 0.4.0; filled in on load for older files. */
	settings: Settings;
	/** Problems already handled by an import, keyed by backfill.problemKey. Added in 0.4.0. */
	imports: Record<string, ImportRecord>;
	/** Pictures and colours the learner chose for subjects. A list rather than a map keyed by
	 * subject, since any text (even "__proto__") can be a subject. Added in 0.5.0. */
	subjectLooks: SubjectLookRecord[];
}

export interface Store {
	get(): StoreState;
	change<T>(update: (state: StoreState) => T): T;
}

export const STORE_FILE = "mistracker.json";
/** Copy of the version 1 file, written once before it is migrated. */
export const V1_BACKUP_FILE = "mistracker.v1-backup.json";

const INVALID = "Unsupported or invalid Mistracker data. No data was changed.";

/** Version 1 stored a miss class and a mistake type; version 2 stores one cause. */
const V1_CAUSES: Record<string, Cause> = { structural: "Misconception", discrimination: "Mix-up", execution: "Wrong steps", careless: "Wrong steps" };
const V1_CUE_CAUSES: Record<string, Cause> = { "New info/detail": "Never learned", "Memory/Formula": "Forgot" };

function causeFromV1(entry: { missClass?: unknown; mistakeType?: unknown }): Cause {
	const own = (map: Record<string, Cause>, key: unknown) => (typeof key === "string" && Object.hasOwn(map, key) ? map[key] : undefined);
	if (entry.missClass === "cue") return own(V1_CUE_CAUSES, entry.mistakeType) ?? "Didn't apply";
	const cause = own(V1_CAUSES, entry.missClass);
	if (!cause) throw new Error(INVALID);
	return cause;
}

function isStateShape(state: { revision?: unknown; entries?: unknown } | null): boolean {
	return !!state && Number.isSafeInteger(state.revision) && !!state.entries && typeof state.entries === "object" && !Array.isArray(state.entries);
}

function migrateV1(file: string, v1: { revision: number; entries: Record<string, Record<string, unknown>> }): StoreState {
	const entries: Record<string, Entry> = {};
	for (const [id, { missClass, mistakeType, ...rest }] of Object.entries(v1.entries)) {
		entries[id] = { ...rest, cause: causeFromV1({ missClass, mistakeType }) } as Entry;
	}
	const backup = path.join(path.dirname(file), V1_BACKUP_FILE);
	if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
	const state = { version: 2, revision: v1.revision + 1, entries } as StoreState;
	atomicWrite(file, JSON.stringify(state));
	return state;
}

function atomicWrite(file: string, content: string): void {
	const temporary = `${file}.${randomUUID()}.tmp`;
	let fd: number | undefined;
	try {
		fd = fs.openSync(temporary, "wx", 0o600);
		fs.writeFileSync(fd, content);
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(temporary, file);
	} catch (error) {
		// Clean up as far as possible, but report why the write failed, not why cleanup did.
		try {
			if (fd !== undefined) fs.closeSync(fd);
		} catch {}
		try {
			fs.unlinkSync(temporary);
		} catch {}
		throw error;
	}
}

export function openStore(directory: string): Store {
	fs.mkdirSync(directory, { recursive: true });
	const file = path.join(directory, STORE_FILE);
	let state: StoreState;
	try {
		state = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Could not read Mistracker data: ${errorText(error)}`);
		state = { version: 2, revision: 0, entries: {} } as StoreState;
	}
	if (!isStateShape(state)) throw new Error(INVALID);
	if ((state.version as number) === 1) state = migrateV1(file, state as never);
	if (state.version !== 2) throw new Error(INVALID);
	// Fields added in 0.4.0 are optional on disk, so 0.3.0 can still read the file after a downgrade.
	state.settings ??= { customStyle: "" };
	state.settings.customStyle ??= "";
	state.imports ??= {};
	if (!Array.isArray(state.subjectLooks)) state.subjectLooks = [];
	return {
		get: () => state,
		change(update) {
			const next = structuredClone(state);
			const result = update(next);
			next.revision++;
			atomicWrite(file, JSON.stringify(next));
			state = next;
			return result;
		},
	};
}

/** Saved entries, newest first. */
export function savedEntries(state: StoreState): Entry[] {
	return Object.values(state.entries)
		.filter(entry => entry.status === "saved")
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Distinct subject names of saved entries, most used first. */
export function savedSubjects(state: StoreState): string[] {
	const counts = new Map<string, number>();
	for (const entry of Object.values(state.entries)) {
		if (entry.status !== "saved") continue;
		counts.set(entry.subject, (counts.get(entry.subject) ?? 0) + 1);
	}
	return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

/** Subjects to offer a drafter: saved ones (most used first), then those of imported drafts
 * still waiting for review, so one import run stays consistent with itself. */
export function knownSubjects(state: StoreState): string[] {
	const subjects = savedSubjects(state);
	for (const entry of Object.values(state.entries)) {
		if (entry.status === "pending" && entry.origin === "import" && !subjects.includes(entry.subject)) subjects.push(entry.subject);
	}
	return subjects;
}

/** Subjects of the session's entries, saved or waiting for review. */
export function sessionSubjects(state: StoreState, chatId: string): string[] {
	const subjects = new Set<string>();
	for (const entry of Object.values(state.entries)) {
		if (entry.chatId === chatId && (entry.status === "saved" || entry.status === "pending")) subjects.add(entry.subject);
	}
	return [...subjects];
}

/** Move every entry (any status, so Undo stays consistent) from one subject to another.
 * Renaming to an existing subject merges the two. Returns the number of saved entries moved. */
export function renameSubject(state: StoreState, from: string, to: string, now: string): number {
	// The look follows the rename; on a merge, the subject merged into keeps its own.
	const looks = state.subjectLooks;
	const source = looks.findIndex(look => look.subject === from);
	if (source >= 0) {
		if (looks.some(look => look.subject === to)) looks.splice(source, 1);
		else looks[source] = { ...looks[source]!, subject: to };
	}
	let moved = 0;
	for (const entry of Object.values(state.entries)) {
		if (entry.subject !== from) continue;
		entry.subject = to;
		entry.updatedAt = now;
		if (entry.status === "saved") moved++;
	}
	return moved;
}

/** Set or clear (with an empty look) the learner's own look for a subject. */
export function setSubjectLook(state: StoreState, subject: string, look: SubjectLook): void {
	state.subjectLooks = state.subjectLooks.filter(record => record.subject !== subject);
	if (look.icon || look.emoji || look.color) state.subjectLooks.push({ subject, ...look });
}

/** Is this an unsaved entry (pending, dismissed or deleted) last changed more than the
 * retention window ago? Saved entries, and imported drafts still waiting for review, never expire. */
export function isExpired(entry: Entry, now: number): boolean {
	if (entry.status === "saved" || (entry.status === "pending" && entry.origin === "import")) return false;
	const changed = Date.parse(entry.updatedAt);
	return !Number.isNaN(changed) && now - changed > UNDO_RETENTION_MS;
}

/** Remove expired entries. Returns the number removed. */
export function pruneEntries(state: StoreState, now: number): number {
	let removed = 0;
	for (const [id, entry] of Object.entries(state.entries)) {
		if (!isExpired(entry, now)) continue;
		delete state.entries[id];
		removed++;
	}
	return removed;
}

/** Entries without a style were written before 0.4.0: writing format 1, default style. */
export const LEGACY_STYLE = "1:default";

/** Identifies the writing rules an entry was written under: the built-in format version and
 * the learner's custom style. Entries whose style differs from the current one can be rewritten. */
export function styleKey(customStyle: string, format = WRITING_FORMAT): string {
	const custom = customStyle.trim();
	return `${format}:${custom ? createHash("sha256").update(custom).digest("hex").slice(0, 12) : "default"}`;
}

export const entryStyle = (entry: Entry) => entry.style ?? LEGACY_STYLE;

/** Entries waiting for review in the library: imported drafts and suggested rewrites, newest first. */
export function reviewEntries(state: StoreState): Entry[] {
	return Object.values(state.entries)
		.filter(entry => (entry.status === "pending" && entry.origin === "import") || (entry.status === "saved" && entry.rewrite))
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Saved entries written in another style than `style`, with no rewrite already waiting. */
export function outdatedEntries(state: StoreState, style: string): Entry[] {
	return Object.values(state.entries).filter(entry => entry.status === "saved" && !entry.rewrite && entryStyle(entry) !== style);
}
