/** JSON schemas the model fills in: the propose_mistake tool's parameters and the drafting
 * workers' results. Each is a plain JSON schema, which is what the host checks and sends to
 * the model, typed with TypeBox's types so the tool's params are typed too. */
import type { TArray, TInteger, TNull, TObject, TOptional, TProperties, TSchema, TString, TUnion, TUnsafe } from "typebox";
import { CAUSE_MEANINGS, CAUSES, type Cause, FIELD_LIMITS } from "./contract.ts";

/* Builders shaped like TypeBox's. TypeBox's own would bundle about 18 KB of runtime into
 * backend.cjs just to add a non-enumerable "~kind" brand that nothing here reads, so these
 * return the plain JSON and claim the TypeBox type in this one place. */
const typed = <T extends TSchema>(schema: object): T => schema as T;
const text = (maxLength: number, description: string) => typed<TString>({ type: "string", minLength: 1, maxLength, description });
const oneOf = <V extends string>(values: readonly V[], description: string) => typed<TUnsafe<V>>({ type: "string", enum: [...values], description });
const object = <P extends TProperties>(properties: P) =>
	typed<TObject<P>>({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const orNull = <T extends TSchema>(schema: T) => typed<TUnion<[T, TNull]>>({ anyOf: [schema, { type: "null" }] });

const concept = text(FIELD_LIMITS.concept, "Short name for the idea the learner got wrong, or for the better method.");
const whyHappened = text(FIELD_LIMITS.whyHappened, "In first person: the exact step I took and the wrong assumption behind it.");
const howToAvoid = text(FIELD_LIMITS.howToAvoid, "The cue in a problem that should trigger the fix, and the action to take.");

/** The entry fields, shared by the tool and the drafting workers. */
export const ENTRY_PARAMETERS = object({
	subject: text(FIELD_LIMITS.subject, "Broad course-level subject, e.g. Statistics, Biology, Machine Learning."),
	concept,
	cause: oneOf<Cause>(CAUSES, `What went wrong: ${CAUSES.map(cause => `"${cause}": ${CAUSE_MEANINGS[cause]}`).join("; ")}.`),
	whyHappened,
	howToAvoid,
});

export const DRAFT_RESULT_SCHEMA = object({ entry: orNull(ENTRY_PARAMETERS) });

export const REWRITE_RESULT_SCHEMA = object({ concept, whyHappened, howToAvoid });

/** Bounds of the read-only list_mistakes tool, so one call stays small in the agent's context. Full
 * pages carry trimmed notes; summary pages carry one line per entry so a whole subject fits in one call;
 * an ids lookup carries the notes of the few entries the agent is about to quiz on, nearly uncut. */
export const LIST_DEFAULTS = {
	limit: 8,
	minLimit: 1,
	maxLimit: 15,
	maxChars: 2500,
	summaryLimit: 40,
	summaryMaxLimit: 60,
	summaryMaxChars: 6000,
	maxIds: 5,
	idsMaxChars: 6000,
	idsNoteChars: 1000,
	/** Short ids show this many leading characters of the entry id, and lookups accept a prefix this long. */
	shortIdChars: 8,
	queryChars: 200,
	subjectChars: 80,
	conceptChars: 120,
	noteChars: 220,
} as const;

/** The list_mistakes tool's parameters; every one is optional. */
export const LIST_PARAMETERS = typed<
	TObject<{
		subject: TOptional<TString>;
		query: TOptional<TString>;
		detail: TOptional<TUnsafe<"full" | "summary">>;
		ids: TOptional<TArray<TString>>;
		limit: TOptional<TInteger>;
		offset: TOptional<TInteger>;
	}>
>({
	type: "object",
	properties: {
		subject: { type: "string", maxLength: FIELD_LIMITS.subject, description: "Optional subject filter (case-insensitive substring match)." },
		query: {
			type: "string",
			maxLength: LIST_DEFAULTS.queryChars,
			description:
				"Optional keyword filter; every word must match somewhere in the entry's text (subject, concept, cause, whyHappened, howToAvoid, problemStatement or sessionTitle).",
		},
		detail: {
			type: "string",
			enum: ["full", "summary"],
			description:
				'"summary" lists one line per entry (concept, cause, date and id) so a whole subject fits in one call; "full" (default) adds the learner\'s notes on why it happened and how to avoid it.',
		},
		ids: {
			type: "array",
			items: { type: "string", minLength: LIST_DEFAULTS.shortIdChars, maxLength: 36 },
			maxItems: LIST_DEFAULTS.maxIds,
			description: `Fetch these entries with their full notes, by the id a summary shows (up to ${LIST_DEFAULTS.maxIds}). When given, subject, query, limit and offset are ignored.`,
		},
		limit: {
			type: "integer",
			minimum: LIST_DEFAULTS.minLimit,
			maximum: LIST_DEFAULTS.summaryMaxLimit,
			description: `Maximum entries to return: default ${LIST_DEFAULTS.limit} and at most ${LIST_DEFAULTS.maxLimit} in full detail, default ${LIST_DEFAULTS.summaryLimit} and at most ${LIST_DEFAULTS.summaryMaxLimit} in summary.`,
		},
		offset: {
			type: "integer",
			minimum: 0,
			description: "Number of matching entries to skip, for the next page (default 0). Use the offset the previous result gives.",
		},
	},
	additionalProperties: false,
});
