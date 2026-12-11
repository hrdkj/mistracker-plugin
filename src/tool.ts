import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { CAUSES, CAUSE_MEANINGS, FIELD_LIMITS, LIST_TOOL_NAME, TOOL_NAME, validateFields, type Entry } from "./contract.ts";
import { entryMatches, searchTerms } from "./search.ts";
import { latestProblemStatement } from "./session.ts";
import { savedSubjects, styleKey, type Store } from "./store.ts";

export interface ProposalDetails { proposalId: string }

export interface ListMistakesDetails {
	totalSaved: number;
	matched: number;
	returned: number;
	truncated: boolean;
}

export const LIST_DEFAULTS = {
	limit: 8,
	minLimit: 1,
	maxLimit: 15,
	maxChars: 2500,
	subjectChars: 80,
	conceptChars: 120,
	noteChars: 220,
} as const;

/** JSON schema of the entry fields, shared by the tool and the drafting workers. */
export const ENTRY_PARAMETERS = {
	type: "object",
	properties: {
		subject: { type: "string", minLength: 1, maxLength: FIELD_LIMITS.subject, description: "Broad course-level subject, e.g. Statistics, Biology, Machine Learning." },
		concept: { type: "string", minLength: 1, maxLength: FIELD_LIMITS.concept, description: "Short name for the idea the learner got wrong, or for the better method." },
		cause: { type: "string", enum: [...CAUSES], description: `What went wrong: ${CAUSES.map(cause => `"${cause}": ${CAUSE_MEANINGS[cause]}`).join("; ")}.` },
		whyHappened: { type: "string", minLength: 1, maxLength: FIELD_LIMITS.whyHappened, description: "In first person: the exact step I took and the wrong assumption behind it." },
		howToAvoid: { type: "string", minLength: 1, maxLength: FIELD_LIMITS.howToAvoid, description: "The cue in a problem that should trigger the fix, and the action to take." },
	},
	required: ["subject", "concept", "cause", "whyHappened", "howToAvoid"],
	additionalProperties: false,
};

/** JSON schema of the read-only list_mistakes tool parameters. */
export const LIST_PARAMETERS = {
	type: "object",
	properties: {
		subject: { type: "string", maxLength: FIELD_LIMITS.subject, description: "Optional subject filter (case-insensitive substring match)." },
		query: { type: "string", maxLength: 200, description: "Optional keyword filter; every word must match somewhere in the entry's text (subject, concept, whyHappened, howToAvoid, problemStatement or sessionTitle)." },
		limit: { type: "integer", minimum: LIST_DEFAULTS.minLimit, maximum: LIST_DEFAULTS.maxLimit, description: `Maximum entries to return (default ${LIST_DEFAULTS.limit}, range ${LIST_DEFAULTS.minLimit}-${LIST_DEFAULTS.maxLimit}).` },
	},
	additionalProperties: false,
};

function normalizeLimit(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return LIST_DEFAULTS.limit;
	return Math.min(LIST_DEFAULTS.maxLimit, Math.max(LIST_DEFAULTS.minLimit, Math.trunc(value)));
}

function compareNewest(a: Entry, b: Entry): number {
	const aRaw = typeof a.createdAt === "string" ? a.createdAt : "";
	const bRaw = typeof b.createdAt === "string" ? b.createdAt : "";
	const aTime = aRaw ? Date.parse(aRaw) : Number.NaN;
	const bTime = bRaw ? Date.parse(bRaw) : Number.NaN;
	const aValid = !Number.isNaN(aTime);
	const bValid = !Number.isNaN(bTime);
	if (aValid && bValid && aTime !== bTime) return bTime - aTime;
	if (aValid !== bValid) return aValid ? -1 : 1;
	return bRaw.localeCompare(aRaw) || a.id.localeCompare(b.id);
}

function sanitizeField(raw: string, maxChars: number): { text: string; truncated: boolean } {
	const collapsed = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
	if (collapsed.length <= maxChars) return { text: collapsed, truncated: false };
	let cut = collapsed.slice(0, maxChars - 1);
	if (cut.length > 0) {
		const last = cut.charCodeAt(cut.length - 1);
		if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
	}
	return { text: `${cut.trimEnd()}…`, truncated: true };
}

function formatEntry(entry: Entry, index: number): { text: string; truncated: boolean } {
	const subject = sanitizeField(entry.subject, LIST_DEFAULTS.subjectChars);
	const concept = sanitizeField(entry.concept, LIST_DEFAULTS.conceptChars);
	const cause = sanitizeField(entry.cause, 30);
	const why = sanitizeField(entry.whyHappened, LIST_DEFAULTS.noteChars);
	const avoid = sanitizeField(entry.howToAvoid, LIST_DEFAULTS.noteChars);
	const date = typeof entry.createdAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(entry.createdAt) ? entry.createdAt.slice(0, 10) : "";
	const meta = date ? `${cause.text}, ${date}` : cause.text;
	return {
		text: `${index}. [${subject.text}] ${concept.text} (${meta})\n   Why: ${why.text}\n   Avoid: ${avoid.text}`,
		truncated: subject.truncated || concept.truncated || cause.truncated || why.truncated || avoid.truncated,
	};
}

export function createListTool(ctx: PluginBackendContext, store: Store): AgentTool<any> {
	return {
		name: LIST_TOOL_NAME,
		label: "List saved mistakes",
		description: "Read-only lookup of the learner's saved mistake entries, newest first. Use only when the learner asks to review past mistakes or drill weak spots.",
		parameters: LIST_PARAMETERS as never,
		execute: async (_toolCallId, params, signal) => {
			if (signal?.aborted || ctx.signal.aborted) throw new Error("Mistracker tool cancelled");
			const input = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
			const subjectFilter = typeof input.subject === "string" ? input.subject.trim().toLowerCase() : "";
			const terms = typeof input.query === "string" ? searchTerms(input.query) : [];
			const limit = normalizeLimit(input.limit);

			const saved = Object.values(store.get().entries)
				.filter(entry => entry.status === "saved")
				.sort(compareNewest);
			const totalSaved = saved.length;
			if (totalSaved === 0) {
				const details: ListMistakesDetails = { totalSaved: 0, matched: 0, returned: 0, truncated: false };
				return { content: [{ type: "text", text: "No saved mistakes yet." }], details };
			}

			const filtered = saved.filter(entry => {
				if (subjectFilter && !entry.subject.toLowerCase().includes(subjectFilter)) return false;
				return entryMatches(entry, terms);
			});
			const matched = filtered.length;
			if (matched === 0) {
				const details: ListMistakesDetails = { totalSaved, matched: 0, returned: 0, truncated: false };
				return { content: [{ type: "text", text: `No saved mistakes matched the filter (${totalSaved} saved total).` }], details };
			}

			const candidates = filtered.slice(0, limit);
			const header = (returned: number) => matched === totalSaved
				? `Showing ${returned} of ${matched} saved ${matched === 1 ? "mistake" : "mistakes"} (saved learner notes, newest first):`
				: `Showing ${returned} of ${matched} matching saved ${matched === 1 ? "mistake" : "mistakes"} (${totalSaved} saved total, saved learner notes, newest first):`;
			const footer = (omitted: number, budgetCapped: boolean) => omitted > 0
				? `\n\n(${omitted} more matching ${omitted === 1 ? "entry" : "entries"} omitted; narrow with ${budgetCapped ? "subject or query" : "subject, query or limit"}.)`
				: "";

			const blocks: string[] = [];
			let fieldTruncated = false;
			let budgetTruncated = false;
			for (let i = 0; i < candidates.length; i++) {
				const formatted = formatEntry(candidates[i]!, i + 1);
				const nextReturned = blocks.length + 1;
				const candidateText = [header(nextReturned), ...blocks, formatted.text].join("\n\n") + footer(matched - nextReturned, false);
				if (candidateText.length > LIST_DEFAULTS.maxChars) {
					budgetTruncated = true;
					break;
				}
				blocks.push(formatted.text);
				if (formatted.truncated) fieldTruncated = true;
			}

			const returned = blocks.length;
			const text = [header(returned), ...blocks].join("\n\n") + footer(matched - returned, budgetTruncated);
			const details: ListMistakesDetails = {
				totalSaved,
				matched,
				returned,
				truncated: returned < matched || fieldTruncated || budgetTruncated,
			};
			return { content: [{ type: "text", text }], details };
		},
	};
}

export function createProposeTool(ctx: PluginBackendContext, store: Store, context: PluginToolContext, notify: () => void): AgentTool<any> {
	const subjects = savedSubjects(store.get());
	const subjectHint = subjects.length
		? ` Existing subjects (reuse one when it fits): ${subjects.slice(0, 40).map(s => JSON.stringify(s)).join(", ")}.`
		: "";
	return {
		name: TOOL_NAME,
		label: "Propose mistake entry",
		description: "Propose one mistake-tracker entry for a meaningful thinking gap or a clearly worse method, right after concluding a problem. Write every field by the Mistracker writing rules. The learner confirms or dismisses it; nothing is saved without them." + subjectHint,
		parameters: ENTRY_PARAMETERS as never,
		execute: async (toolCallId, params, signal) => {
			if (signal?.aborted || ctx.signal.aborted) throw new Error("Mistracker tool cancelled");
			const fields = validateFields(params);
			const session = ctx.learning.getSession(context.chatId);
			const now = new Date().toISOString();
			const entry: Entry = {
				...fields,
				id: randomUUID(),
				status: "pending",
				chatId: context.chatId,
				sessionTitle: session?.title ?? "",
				problemStatement: session ? latestProblemStatement(session.messages) ?? "" : "",
				toolCallId,
				createdAt: now,
				updatedAt: now,
				style: styleKey(store.get().settings.customStyle),
			};
			store.change(state => { state.entries[entry.id] = entry; });
			notify();
			const details: ProposalDetails = { proposalId: entry.id };
			return {
				content: [{ type: "text", text: "Proposed to the learner for confirmation. Do not mention it unless they ask." }],
				details,
			};
		},
	};
}
