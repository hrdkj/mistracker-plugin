/** Shared, browser-safe entry shapes and validation for Mistracker. */
import { isRecord } from "./util.ts";

export const TOOL_NAME = "propose_mistake";
export const LIST_TOOL_NAME = "list_mistakes";
export const CHANGED_TOPIC = "changed";
/** Progress of an import or rewrite job; carries no data, re-read with get-job. */
export const JOB_TOPIC = "job";

/** What went wrong, as the learner reads it. The agent picks one; it is the only classification stored. */
export const CAUSES = ["Misconception", "Mix-up", "Never learned", "Forgot", "Didn't apply", "Wrong steps", "Better method"] as const;

export type Cause = (typeof CAUSES)[number];

/** Meaning of each cause, shown to the agent with the conclude miss class it follows from. */
export const CAUSE_MEANINGS: Record<Cause, string> = {
	Misconception: "the idea itself was wrong in their head (conclude: structural)",
	"Mix-up": "a similar but wrong idea won over the right one (conclude: discrimination)",
	"Never learned": "they never learned the fact, formula or method (conclude: cue)",
	Forgot: "they learned it but could not recall it (conclude: cue)",
	"Didn't apply": "they knew it but did not see that this problem needed it (conclude: cue)",
	"Wrong steps": "right idea, carried out wrongly (conclude: execution)",
	"Better method": "they solved it correctly, but with a clearly worse method than the standard one the problem was built around (no miss)",
};

/** Causes that follow from each `conclude` miss class; `careless` and no miss have none. */
export const MISS_CLASS_CAUSES: Record<string, readonly Cause[]> = {
	structural: ["Misconception"],
	discrimination: ["Mix-up"],
	execution: ["Wrong steps"],
	cue: ["Never learned", "Forgot", "Didn't apply"],
};

/** Kind of fix each cause calls for, following the conclude miss classes; colors the cause chip. */
export type CauseGroup = "idea" | "recall" | "steps" | "method";

export const CAUSE_GROUPS: Record<Cause, CauseGroup> = {
	Misconception: "idea",
	"Mix-up": "idea",
	"Never learned": "recall",
	Forgot: "recall",
	"Didn't apply": "recall",
	"Wrong steps": "steps",
	"Better method": "method",
};

/** What each group means, as the learner reads it (the chip's tooltip). */
export const CAUSE_GROUP_HINTS: Record<CauseGroup, string> = {
	idea: "Wrong idea: relearn the concept",
	recall: "Recall or cue: memorize it, or learn when it applies",
	steps: "Execution: practise the procedure",
	method: "Correct, but a better method exists",
};

/** Version of the built-in rules for how an entry is written (instructions.ts WRITING_RULES).
 * Bump it in a release that changes those rules: saved entries written under an older
 * version are then offered a rewrite in the library.
 * 1: up to 0.3.0. 2: 0.4.0, word limits, one idea per sentence, How to avoid as a command,
 * one gap per entry, code templates outside the word limit. */
export const WRITING_FORMAT = 2;

/** Maximum length of the learner's own writing-style instructions. */
export const CUSTOM_STYLE_LIMIT = 2000;

export type EntryStatus = "pending" | "saved" | "dismissed" | "deleted";

/** Unsaved entries (pending, dismissed, deleted) are kept this long after their last change, then pruned at startup. */
export const UNDO_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Fields the agent drafts and the learner may edit. */
export interface EntryFields {
	subject: string;
	concept: string;
	cause: Cause;
	whyHappened: string;
	howToAvoid: string;
}

/** The fields a rewrite may change; subject and cause stay as the learner left them. */
export type RewriteFields = Pick<EntryFields, "concept" | "whyHappened" | "howToAvoid">;

/** A suggested rewrite of a saved entry in the current writing style, awaiting review. */
export interface Rewrite extends RewriteFields {
	style: string;
	createdAt: string;
}

export interface Entry extends EntryFields {
	id: string;
	status: EntryStatus;
	chatId: string;
	sessionTitle: string;
	problemStatement: string;
	/** The propose_mistake call for agent proposals; the conclude call for imported drafts. */
	toolCallId: string;
	createdAt: string;
	updatedAt: string;
	/** "import" for drafts made from past sessions; absent for the practice agent's proposals. */
	origin?: "import";
	/** Writing format and custom style the text was written in (see styleKey); absent means format 1, default style. */
	style?: string;
	rewrite?: Rewrite;
}

/** Plugin settings, edited in Mistracker's settings page and carried by the JSON export. */
export interface Settings {
	/** Model for drafting imports and rewrites; absent uses the host's conversation default. */
	model?: { provider: string; id: string };
	/** The learner's own instructions for how entries are written; empty for the defaults. */
	customStyle: string;
}

/** Validate the learner's writing-style text; returns it trimmed. */
export function validateCustomStyle(value: unknown): string {
	if (typeof value !== "string") throw new Error("Writing style must be text.");
	const style = value.trim();
	if (style.length > CUSTOM_STYLE_LIMIT) throw new Error(`Writing style must be at most ${CUSTOM_STYLE_LIMIT} characters.`);
	return style;
}

/** Validate the learner's choice of drafting model. */
export function validateModel(value: unknown): NonNullable<Settings["model"]> {
	const model = value as { provider?: unknown; id?: unknown } | null | undefined;
	if (!model || typeof model.provider !== "string" || !model.provider || typeof model.id !== "string" || !model.id) throw new Error("Choose a model.");
	return { provider: model.provider, id: model.id };
}

export const FIELD_LIMITS: Record<Exclude<keyof EntryFields, "cause">, number> = {
	subject: 80,
	concept: 200,
	whyHappened: 2000,
	howToAvoid: 2000,
};

/** Each field's name as the learner sees it in the entry form; error messages use these. */
export const FIELD_LABELS: Record<keyof EntryFields, string> = {
	subject: "Subject",
	concept: "Concept",
	cause: "Cause",
	whyHappened: "Why it happened",
	howToAvoid: "How to avoid",
};

const TEXT_FIELDS = Object.keys(FIELD_LIMITS) as (keyof typeof FIELD_LIMITS)[];

/** Validate one field; returns its trimmed value or throws a readable error. */
export function validateField<K extends keyof EntryFields>(key: K, value: unknown): EntryFields[K] {
	const label = FIELD_LABELS[key];
	if (key === "cause") {
		if (!CAUSES.includes(value as Cause)) throw new Error(`${label} must be one of: ${CAUSES.join(", ")}.`);
		return value as EntryFields[K];
	}
	const limit = FIELD_LIMITS[key as keyof typeof FIELD_LIMITS];
	if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
	const text = value.trim();
	if (text.length > limit) throw new Error(`${label} must be at most ${limit} characters.`);
	return text as EntryFields[K];
}

/** Validate a complete set of fields; returns trimmed values or throws a readable error. */
export function validateFields(value: unknown): EntryFields {
	if (!isRecord(value)) throw new Error("Entry fields must be an object.");
	const out: Partial<EntryFields> = {};
	for (const key of TEXT_FIELDS) out[key] = validateField(key, value[key]);
	out.cause = validateField("cause", value.cause);
	return out as EntryFields;
}

/** Validate a subject name on its own (for renaming a whole subject). */
export const validateSubject = (value: unknown): string => validateField("subject", value);

/** Built-in pictures a learner can choose for a subject. Stored by id, so only add to this list;
 * a copy that doesn't know a stored id falls back to guessing from the name. */
export const SUBJECT_ICONS = [
	"atom",
	"flask",
	"dna",
	"microscope",
	"brain",
	"magnet",
	"bolt",
	"wave",
	"leaf",
	"planet",
	"globe",
	"mountain",
	"sigma",
	"pi",
	"function",
	"infinity",
	"triangle",
	"ruler",
	"chart",
	"trend",
	"network",
	"layers",
	"code",
	"terminal",
	"cpu",
	"database",
	"book",
	"languages",
	"speech",
	"pen",
	"landmark",
	"scale",
	"music",
	"palette",
	"users",
	"briefcase",
	"coins",
	"calculator",
	"receipt",
	"building",
	"heart",
	"pill",
	"lightbulb",
	"target",
	"compass",
	"rocket",
	"wrench",
	"trophy",
] as const;
export type SubjectIcon = (typeof SUBJECT_ICONS)[number];

/** Colours a learner can choose for a subject, by stored id. Only add to this list. */
export const SUBJECT_COLORS = {
	blue: "#60a5fa",
	sky: "#38bdf8",
	teal: "#2dd4bf",
	green: "#4ade80",
	emerald: "#34d399",
	amber: "#fbbf24",
	orange: "#fb923c",
	rose: "#fb7185",
	pink: "#f472b6",
	purple: "#c084fc",
	violet: "#a78bfa",
	slate: "#94a3b8",
} as const;
export type SubjectColor = keyof typeof SUBJECT_COLORS;

/** A learner's own picture and colour for a subject. A part left out is guessed from the name. */
export interface SubjectLook {
	icon?: SubjectIcon;
	/** An emoji or one or two other characters, shown in place of a picture. */
	emoji?: string;
	color?: SubjectColor;
}

export interface SubjectLookRecord extends SubjectLook {
	subject: string;
}

const EMOJI_CODE_UNITS = 16;
const EMOJI_CHARACTERS = 2;

/** Validate a subject's look; returns only the parts that were set. */
export function validateSubjectLook(value: unknown): SubjectLook {
	if (!isRecord(value)) throw new Error("Choose a picture and colour for the subject.");
	for (const key of Object.keys(value)) if (key !== "icon" && key !== "emoji" && key !== "color") throw new Error(`Unknown field: ${key}.`);
	const look: SubjectLook = {};
	if (value.icon !== undefined) {
		if (!(SUBJECT_ICONS as readonly unknown[]).includes(value.icon)) throw new Error("Choose one of the pictures shown.");
		look.icon = value.icon as SubjectIcon;
	}
	if (value.emoji !== undefined) {
		if (typeof value.emoji !== "string") throw new Error("The emoji must be text.");
		const emoji = value.emoji.trim();
		if (emoji) {
			const characters = [...new Intl.Segmenter().segment(emoji)].length;
			if (characters > EMOJI_CHARACTERS || emoji.length > EMOJI_CODE_UNITS || /\s/.test(emoji)) throw new Error("Use one emoji, or one or two characters.");
			look.emoji = emoji;
		}
	}
	if (look.icon && look.emoji) throw new Error("Choose a picture or an emoji, not both.");
	if (value.color !== undefined) {
		if (typeof value.color !== "string" || !Object.hasOwn(SUBJECT_COLORS, value.color)) throw new Error("Choose one of the colours shown.");
		look.color = value.color as SubjectColor;
	}
	return look;
}

/** Validate a partial edit merged onto existing fields. */
export function mergeFields(current: EntryFields, edits: unknown): EntryFields {
	if (edits === undefined) return validateFields(current);
	if (!isRecord(edits)) throw new Error("Edits must be an object.");
	const allowed = new Set<string>([...TEXT_FIELDS, "cause"]);
	for (const key of Object.keys(edits)) if (!allowed.has(key)) throw new Error(`Unknown field: ${key}.`);
	return validateFields({ ...current, ...edits });
}

export function pickFields(entry: EntryFields): EntryFields {
	const { subject, concept, cause, whyHappened, howToAvoid } = entry;
	return { subject, concept, cause, whyHappened, howToAvoid };
}

/** An import or rewrite stops once this many requests in a row got no answer from the model
 * (a wrong key, no credit, no network), since the rest would fail the same way. */
export const STOP_AFTER_FAILURES = 3;

/** Progress of the one import or rewrite job that can run at a time. */
export interface JobStatus {
	kind: "import" | "rewrite";
	/** Display name of the model writing the entries. */
	model: string;
	total: number;
	done: number;
	/** Entries drafted (import) or rewrites suggested (rewrite). */
	written: number;
	/** Import only: problems the drafter judged not worth an entry. */
	empty: number;
	failed: number;
	running: boolean;
	cancelled: boolean;
	/** Ended early by STOP_AFTER_FAILURES, with requests left that were never sent. */
	stopped: boolean;
	/** Message of the latest failure. */
	error?: string;
}

export interface ExportFile {
	filename: string;
	content: string;
}

/** What an import did with a setting the file carries: filled it in, or kept the different one already here. */
export type ImportedSetting = "restored" | "kept";

export interface ImportResult {
	added: number;
	updated: number;
	skipped: number;
	/** Entries still waiting for the learner to save or dismiss them. */
	drafts: number;
	/** Subjects whose picture or colour was filled in. */
	looks: number;
	/** Absent when the file has none, or the same one. */
	style?: ImportedSetting;
	model?: ImportedSetting;
}

/** A model the backend can use, or why it can't use one. */
export interface ModelChoice {
	model: string | null;
	modelError?: string;
}

type NoInput = Record<string, never>;
type EntryResult = { entry: Entry };
type JobResult = { job: JobStatus | null };

/** Every backend operation: what the frontend sends and what it gets back. The backend
 * still validates each input, since it arrives from the browser. */
export interface Operations {
	"get-proposal": { input: { id: string }; output: { entry: Entry | null; subjects: string[] } };
	"save-proposal": { input: { id: string; edits?: Partial<EntryFields> }; output: EntryResult };
	"dismiss-proposal": { input: { id: string }; output: EntryResult };
	"restore-entry": { input: { id: string }; output: EntryResult };
	"list-entries": {
		input: NoInput;
		output: { entries: Entry[]; subjects: string[]; looks: SubjectLookRecord[]; review: Entry[]; outdated: number; job: JobStatus | null };
	};
	"update-entry": { input: { id: string; edits: Partial<EntryFields> }; output: EntryResult };
	"delete-entry": { input: { id: string }; output: EntryResult };
	"rename-subject": { input: { from: string; to: string }; output: { renamed: number; subject: string } };
	/** An empty look returns the subject to the picture and colour guessed from its name. */
	"set-subject-look": { input: { subject: string; look: SubjectLook }; output: { look: SubjectLook } };
	"export-markdown": { input: NoInput; output: ExportFile };
	"export-json": { input: NoInput; output: ExportFile };
	"import-json": { input: { text: string }; output: ImportResult };
	"get-settings": { input: NoInput; output: ModelChoice & { settings: Settings; defaultRules: string } };
	"save-settings": { input: { customStyle?: string; model?: Settings["model"] | null }; output: { settings: Settings; outdated: number } };
	"scan-sessions": { input: NoInput; output: ModelChoice & { sessions: number; busy: number; problems: number } };
	"start-import": { input: NoInput; output: { job: JobStatus } };
	"start-rewrite": { input: NoInput; output: { job: JobStatus } };
	"get-job": { input: NoInput; output: JobResult };
	"cancel-job": { input: NoInput; output: JobResult };
	"accept-rewrite": { input: { id: string; edits?: Partial<EntryFields> }; output: EntryResult };
	"dismiss-rewrite": { input: { id: string }; output: EntryResult };
	/** `installed` once this run installed an update; otherwise `latest` and `newer`, plus
	 * `requiresAppVersion` when the update needs a newer LearnHarness than this copy does. */
	"check-update": { input: NoInput; output: { current: string; latest?: string; newer?: boolean; requiresAppVersion?: string; installed?: string } };
	/** `acceptAppVersion` confirms the learner has that LearnHarness. Without the confirmation an
	 * update that needs it installs nothing and returns `requiresAppVersion` instead. */
	"install-update": { input: { acceptAppVersion?: string }; output: { installed: string } | { requiresAppVersion: string } };
}

export type OperationName = keyof Operations;
export type OperationInput<K extends OperationName> = Operations[K]["input"];
export type OperationOutput<K extends OperationName> = Operations[K]["output"];
/** One backend handler per operation. Input is untyped because it arrives from the browser. */
export type Handlers = { [K in OperationName]: (input: Record<string, unknown>) => OperationOutput<K> | Promise<OperationOutput<K>> };
/** Operations that change one entry and return it. */
export type EntryOperation = { [K in OperationName]: OperationOutput<K> extends EntryResult ? K : never }[OperationName];
