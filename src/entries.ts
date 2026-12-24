/** Operations on saved entries and proposals: status changes, edits, subjects, export and import. */
import {
	mergeFields,
	pickFields,
	validateSubject,
	validateSubjectLook,
	type Entry,
	type EntryFields,
	type EntryStatus,
	type Handlers,
	type RewriteFields,
} from "./contract.ts";
import { renameSubject, savedSubjects, setSubjectLook, type Store } from "./store.ts";
import { exportJson, exportMarkdown, mergeImport, parseJsonExport } from "./transfer.ts";

const REWRITE_KEYS = ["concept", "whyHappened", "howToAvoid"] as const satisfies readonly (keyof RewriteFields)[];

/** Undo: a dismissed proposal returns to pending, a deleted entry returns to saved. */
const RESTORED: Partial<Record<EntryStatus, EntryStatus>> = { dismissed: "pending", deleted: "saved" };

/** Entry ids come from the browser, so never read an inherited property such as "__proto__". */
function ownEntry(store: Store, id: unknown): Entry | undefined {
	const entries = store.get().entries;
	return typeof id === "string" && Object.hasOwn(entries, id) ? entries[id] : undefined;
}

function entryOf(store: Store, id: unknown, status?: EntryStatus): Entry {
	if (typeof id !== "string") throw new Error("Entry id is required.");
	const entry = ownEntry(store, id);
	if (!entry) throw new Error("That entry no longer exists.");
	if (status && entry.status !== status) throw new Error(`That entry is already ${entry.status}.`);
	return entry;
}

/** `applyStyle` puts a writing style restored by an import into effect. */
export function entryOperations(store: Store, notify: () => void, applyStyle: () => void) {
	const move = (entry: Entry, status: EntryStatus, fields?: EntryFields) => {
		const next = store.change(state => {
			const moved: Entry = { ...state.entries[entry.id]!, ...fields, status, updatedAt: new Date().toISOString() };
			state.entries[entry.id] = moved;
			return moved;
		});
		notify();
		return { entry: next };
	};

	const stamp = () => new Date().toISOString().slice(0, 10);

	return {
		"get-proposal": input => {
			return { entry: ownEntry(store, input.id) ?? null, subjects: savedSubjects(store.get()) };
		},

		"save-proposal": input => {
			const entry = entryOf(store, input.id, "pending");
			return move(entry, "saved", mergeFields(pickFields(entry), input.edits));
		},

		"dismiss-proposal": input => move(entryOf(store, input.id, "pending"), "dismissed"),

		/** Edits a saved entry, or a proposal or imported draft before it is saved, so edits made
		 * in place keep while the learner decides. Changing the text drops a suggested rewrite:
		 * it was written from the old text, and accepting it would replace the learner's edit. */
		"update-entry": input => {
			const entry = entryOf(store, input.id);
			if (entry.status !== "saved" && entry.status !== "pending") throw new Error(`That entry is already ${entry.status}.`);
			const fields = mergeFields(pickFields(entry), input.edits);
			const textChanged = REWRITE_KEYS.some(key => fields[key] !== entry[key]);
			const next = store.change(state => {
				const { rewrite, ...rest } = state.entries[entry.id]!;
				const edited: Entry = { ...rest, ...fields, ...(rewrite && !textChanged ? { rewrite } : {}), updatedAt: new Date().toISOString() };
				state.entries[entry.id] = edited;
				return edited;
			});
			notify();
			return { entry: next };
		},

		"delete-entry": input => move(entryOf(store, input.id, "saved"), "deleted"),

		"restore-entry": input => {
			const entry = entryOf(store, input.id);
			const status = Object.hasOwn(RESTORED, entry.status) ? RESTORED[entry.status] : undefined;
			if (!status) throw new Error(`That entry is ${entry.status} and cannot be restored.`);
			return move(entry, status);
		},

		/** Accept a suggested rewrite, optionally with the learner's own edits. */
		"accept-rewrite": input => {
			const entry = entryOf(store, input.id, "saved");
			const rewrite = entry.rewrite;
			if (!rewrite) throw new Error("That entry has no suggested rewrite.");
			const fields = mergeFields(
				{ ...pickFields(entry), concept: rewrite.concept, whyHappened: rewrite.whyHappened, howToAvoid: rewrite.howToAvoid },
				input.edits,
			);
			const updated = store.change(state => {
				const { rewrite: _done, ...rest } = state.entries[entry.id]!;
				const next: Entry = { ...rest, ...fields, style: rewrite.style, updatedAt: new Date().toISOString() };
				state.entries[entry.id] = next;
				return next;
			});
			notify();
			return { entry: updated };
		},

		/** Keep the entry's text; it then counts as reviewed for the rewrite's style. */
		"dismiss-rewrite": input => {
			const entry = entryOf(store, input.id, "saved");
			const rewrite = entry.rewrite;
			if (!rewrite) throw new Error("That entry has no suggested rewrite.");
			const kept = store.change(state => {
				const { rewrite: _done, ...rest } = state.entries[entry.id]!;
				const next: Entry = { ...rest, style: rewrite.style };
				state.entries[entry.id] = next;
				return next;
			});
			notify();
			return { entry: kept };
		},

		/** Rename a subject on every entry; renaming to an existing subject merges them. */
		"rename-subject": input => {
			if (typeof input.from !== "string" || !input.from) throw new Error("Choose a subject to rename.");
			const from = input.from;
			const to = validateSubject(input.to);
			if (!savedSubjects(store.get()).includes(from)) throw new Error("That subject no longer exists.");
			if (to === from) return { renamed: 0, subject: to };
			const renamed = store.change(state => renameSubject(state, from, to, new Date().toISOString()));
			notify();
			return { renamed, subject: to };
		},

		"set-subject-look": input => {
			if (typeof input.subject !== "string" || !savedSubjects(store.get()).includes(input.subject)) throw new Error("That subject no longer exists.");
			const subject = input.subject;
			const look = validateSubjectLook(input.look);
			store.change(state => setSubjectLook(state, subject, look));
			notify();
			return { look };
		},

		"export-markdown": () => ({ filename: `mistracker-${stamp()}.md`, content: exportMarkdown(store.get()) }),
		"export-json": () => ({ filename: `mistracker-${stamp()}.json`, content: `${JSON.stringify(exportJson(store.get()), null, "\t")}\n` }),

		"import-json": input => {
			if (typeof input.text !== "string") throw new Error("Choose a Mistracker JSON export to import.");
			const file = parseJsonExport(input.text);
			const result = store.change(state => mergeImport(state, file));
			if (result.style === "restored") applyStyle();
			if (result.added || result.updated || result.drafts || result.looks || result.style === "restored") notify();
			return result;
		},
	} satisfies Partial<Handlers>;
}
