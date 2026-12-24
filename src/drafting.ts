/** The background model task that drafts an entry from a past practice problem. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import { validateFields, type Cause, type EntryFields } from "./contract.ts";
import type { ProblemContext } from "./backfill.ts";
import { WHEN_RULES, WRITING_RULES, customStyleSection } from "./instructions.ts";
import { DRAFT_RESULT_SCHEMA } from "./schema.ts";

type WorkerDefinition = Parameters<PluginBackendContext["workers"]["register"]>[0];

export const DRAFT_WORKER = "draft-entry-v1";

/** Accepted, immutable task input; validateResult reads it back. */
export interface DraftInput {
	key: string;
	causes: Cause[];
}

export interface DraftResult {
	entry: EntryFields | null;
}

const SUBMIT = "Finish by calling submit_result; plain final text is not a result. If the result is rejected, correct it and submit again.";

export const DRAFT_INSTRUCTIONS = [
	"You write entries for Mistracker, a learner's mistake tracker. You get one practice problem the learner already finished: the problem, their attempts, the tutor's verdict and the tutor's closing words. Write the one entry the tutor would have proposed when it concluded the problem, or submit `{\"entry\": null}` when the attempt does not show a meaningful gap.",
	"",
	"## When to write an entry",
	WHEN_RULES,
	"",
	"Use only what the transcript shows; never invent a step the learner did not take. Pick the cause from the allowed causes given with the problem.",
	"",
	'Subject: the broad course the problem belongs to, such as "Statistics", "Linear Algebra" or "Machine Learning", not a narrow topic. Reuse an existing subject name only when the problem belongs to that course; a neighbouring course that merely uses the idea does not count, so start a new subject instead. Problems from one session usually share a subject: prefer the subjects already used for that session.',
	"",
	WRITING_RULES,
	"",
	`${SUBMIT} Submit \`{"entry": {"subject", "concept", "cause", "whyHappened", "howToAvoid"}}\` or \`{"entry": null}\`.`,
].join("\n");

/** Check a draft result; throws feedback the model can act on. Returns trimmed fields or null. */
export function checkDraft(result: unknown, input: DraftInput): EntryFields | null {
	const entry = (result as { entry?: unknown } | null)?.entry;
	if (entry === null) return null;
	const fields = validateFields(entry);
	if (!input.causes.includes(fields.cause)) {
		throw new Error(
			`Cause must be ${input.causes.length > 1 ? "one of " : ""}${input.causes.map(cause => `"${cause}"`).join(", ")} for this problem's miss class.`,
		);
	}
	return fields;
}

export const draftWorker: WorkerDefinition = {
	id: DRAFT_WORKER,
	instructions: DRAFT_INSTRUCTIONS,
	resultSchema: DRAFT_RESULT_SCHEMA,
	validateResult: (result, context) => {
		checkDraft(result, context.input as DraftInput);
	},
};

const quoted = (values: readonly string[]) => values.map(value => JSON.stringify(value)).join(", ");

/** `sessionSubjects` are the subjects of other entries from the same session. */
export function draftPrompt(
	problem: ProblemContext & { causes: readonly Cause[] },
	subjects: readonly string[],
	sessionSubjects: readonly string[],
	customStyle: string,
): string {
	const parts = [
		`## Problem from the session "${problem.sessionTitle || "Untitled"}"`,
		`Outcome: ${problem.outcome || "unknown"}. Miss class given by the tutor: ${problem.missClass ?? "none"}.`,
		`Allowed causes: ${quoted(problem.causes)}.`,
		subjects.length
			? `Existing subjects (reuse one only if this problem belongs to that course): ${quoted(subjects.slice(0, 40))}.`
			: "There are no subjects yet.",
	];
	if (sessionSubjects.length) parts.push(`Subjects already used for this session: ${quoted(sessionSubjects)}.`);
	parts.push("", "## Transcript", problem.transcript);
	const style = customStyleSection(customStyle);
	if (style) parts.push("", style);
	return parts.join("\n");
}
