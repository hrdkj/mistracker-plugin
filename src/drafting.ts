/** Background model tasks that write entries: drafting one from a past practice problem,
 * and rewriting a saved one in the current writing style. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { validateField, validateFields, type Cause, type Entry, type EntryFields, type RewriteFields } from "./contract.ts";
import type { ProblemContext } from "./backfill.ts";
import { WHEN_RULES, WRITING_RULES, customStyleSection } from "./instructions.ts";
import { ENTRY_PARAMETERS } from "./tool.ts";

type WorkerDefinition = Parameters<PluginBackendContext["workers"]["register"]>[0];

export const DRAFT_WORKER = "draft-entry-v1";
export const REWRITE_WORKER = "rewrite-entry-v1";

/** Accepted, immutable task input; validateResult reads it back. */
export interface DraftInput { key: string; causes: Cause[] }
export interface RewriteInput { entryId: string }

export interface DraftResult { entry: EntryFields | null }

const SUBMIT = "Finish by calling submit_result; plain final text is not a result. If the result is rejected, correct it and submit again.";

export const DRAFT_INSTRUCTIONS = [
	"You write entries for Mistracker, a learner's mistake tracker. You get one practice problem the learner already finished: the problem, their attempts, the tutor's verdict and the tutor's closing words. Write the one entry the tutor would have proposed when it concluded the problem, or submit `{\"entry\": null}` when the attempt does not show a meaningful gap.",
	"",
	"## When to write an entry",
	WHEN_RULES,
	"",
	"Use only what the transcript shows; never invent a step the learner did not take. Pick the cause from the allowed causes given with the problem.",
	"",
	"Subject: the broad course the problem belongs to, such as \"Statistics\", \"Linear Algebra\" or \"Machine Learning\", not a narrow topic. Reuse an existing subject name only when the problem belongs to that course; a neighbouring course that merely uses the idea does not count, so start a new subject instead. Problems from one session usually share a subject: prefer the subjects already used for that session.",
	"",
	WRITING_RULES,
	"",
	`${SUBMIT} Submit \`{"entry": {"subject", "concept", "cause", "whyHappened", "howToAvoid"}}\` or \`{"entry": null}\`.`,
].join("\n");

export const REWRITE_INSTRUCTIONS = [
	"You rewrite entries in Mistracker, a learner's mistake tracker, so they follow the writing rules below and the learner's writing preferences, when given. Keep the meaning: the same idea, the same mistake, the same fix. Use the transcript, when given, to get the facts right, and add nothing it does not support. If the entry already follows the rules, return it with only the changes the rules need.",
	"",
	WRITING_RULES,
	"",
	`${SUBMIT} Submit \`{"concept", "whyHappened", "howToAvoid"}\`.`,
].join("\n");

const fieldSchema = ENTRY_PARAMETERS.properties;

export const DRAFT_RESULT_SCHEMA = {
	type: "object",
	properties: { entry: { anyOf: [ENTRY_PARAMETERS, { type: "null" }] } },
	required: ["entry"],
	additionalProperties: false,
};

export const REWRITE_RESULT_SCHEMA = {
	type: "object",
	properties: { concept: fieldSchema.concept, whyHappened: fieldSchema.whyHappened, howToAvoid: fieldSchema.howToAvoid },
	required: ["concept", "whyHappened", "howToAvoid"],
	additionalProperties: false,
};

/** Check a draft result; throws feedback the model can act on. Returns trimmed fields or null. */
export function checkDraft(result: unknown, input: DraftInput): EntryFields | null {
	const entry = (result as { entry?: unknown } | null)?.entry;
	if (entry === null) return null;
	const fields = validateFields(entry);
	if (!input.causes.includes(fields.cause)) {
		throw new Error(`Cause must be ${input.causes.length > 1 ? "one of " : ""}${input.causes.map(cause => `"${cause}"`).join(", ")} for this problem's miss class.`);
	}
	return fields;
}

/** Check a rewrite result; throws feedback the model can act on. Returns trimmed fields. */
export function checkRewrite(result: unknown): RewriteFields {
	const input = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
	return {
		concept: validateField("concept", input.concept),
		whyHappened: validateField("whyHappened", input.whyHappened),
		howToAvoid: validateField("howToAvoid", input.howToAvoid),
	};
}

export const draftWorker: WorkerDefinition = {
	id: DRAFT_WORKER,
	instructions: DRAFT_INSTRUCTIONS,
	resultSchema: DRAFT_RESULT_SCHEMA as never,
	validateResult: (result, context) => { checkDraft(result, context.input as DraftInput); },
};

export const rewriteWorker: WorkerDefinition = {
	id: REWRITE_WORKER,
	instructions: REWRITE_INSTRUCTIONS,
	resultSchema: REWRITE_RESULT_SCHEMA as never,
	validateResult: result => { checkRewrite(result); },
};

const quoted = (values: readonly string[]) => values.map(value => JSON.stringify(value)).join(", ");

function withStyle(parts: string[], customStyle: string): string {
	const style = customStyleSection(customStyle);
	if (style) parts.push("", style);
	return parts.join("\n");
}

/** `sessionSubjects` are the subjects of other entries from the same session. */
export function draftPrompt(problem: ProblemContext & { causes: readonly Cause[] }, subjects: readonly string[], sessionSubjects: readonly string[], customStyle: string): string {
	const parts = [
		`## Problem from the session "${problem.sessionTitle || "Untitled"}"`,
		`Outcome: ${problem.outcome || "unknown"}. Miss class given by the tutor: ${problem.missClass ?? "none"}.`,
		`Allowed causes: ${quoted(problem.causes)}.`,
		subjects.length ? `Existing subjects (reuse one only if this problem belongs to that course): ${quoted(subjects.slice(0, 40))}.` : "There are no subjects yet.",
	];
	if (sessionSubjects.length) parts.push(`Subjects already used for this session: ${quoted(sessionSubjects)}.`);
	parts.push(
		"",
		"## Transcript",
		problem.transcript,
	);
	return withStyle(parts, customStyle);
}

export function rewritePrompt(entry: Entry, problem: ProblemContext | undefined, customStyle: string): string {
	const parts = [
		"## Entry to rewrite",
		`Subject: ${entry.subject}`,
		`Cause: ${entry.cause}`,
		`Concept: ${entry.concept}`,
		`Why it happened: ${entry.whyHappened}`,
		`How to avoid: ${entry.howToAvoid}`,
	];
	if (problem) parts.push("", "## Transcript of the problem", problem.transcript);
	else if (entry.problemStatement.trim()) parts.push("", "## Problem", entry.problemStatement.trim());
	return withStyle(parts, customStyle);
}
