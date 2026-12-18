import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { LIST_TOOL_NAME, TOOL_NAME, validateFields, type Entry } from "./contract.ts";
import { ENTRY_PARAMETERS, LIST_DEFAULTS, LIST_PARAMETERS } from "./schema.ts";
import { entryMatches, searchTerms } from "./search.ts";
import { latestProblemStatement } from "./session.ts";
import { savedSubjects, styleKey, type Store } from "./store.ts";

export interface ProposalDetails {
	proposalId: string;
}

export interface ListMistakesDetails {
	totalSaved: number;
	matched: number;
	returned: number;
	truncated: boolean;
	/** Position of the first returned entry among the matches. */
	offset: number;
	/** The offset that continues after this page, or null when nothing is left. */
	nextOffset: number | null;
}

function normalizeLimit(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return LIST_DEFAULTS.limit;
	return Math.min(LIST_DEFAULTS.maxLimit, Math.max(LIST_DEFAULTS.minLimit, Math.trunc(value)));
}

function normalizeOffset(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.max(0, Math.trunc(value));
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
	const collapsed = raw
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
		.replace(/[\u0000-\u001f\u007f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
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
	const why = sanitizeField(entry.whyHappened, LIST_DEFAULTS.noteChars);
	const avoid = sanitizeField(entry.howToAvoid, LIST_DEFAULTS.noteChars);
	const date = typeof entry.createdAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(entry.createdAt) ? entry.createdAt.slice(0, 10) : "";
	const meta = date ? `${entry.cause}, ${date}` : entry.cause;
	return {
		text: `${index}. [${subject.text}] ${concept.text} (${meta})\n   Why: ${why.text}\n   Avoid: ${avoid.text}`,
		truncated: subject.truncated || concept.truncated || why.truncated || avoid.truncated,
	};
}

/** Read-only: the agent sees saved entries only when the learner asks, and nothing here writes to the store. */
export function createListTool(ctx: PluginBackendContext, store: Store): AgentTool<typeof LIST_PARAMETERS, ListMistakesDetails> {
	return {
		name: LIST_TOOL_NAME,
		label: "List saved mistakes",
		description:
			"Read-only lookup of the learner's saved mistake entries, newest first. Use only when the learner asks to review past mistakes or drill weak spots. Results come in pages: to go on, call again with the offset the previous result gives.",
		parameters: LIST_PARAMETERS,
		execute: async (_toolCallId, params, signal) => {
			if (signal?.aborted || ctx.signal.aborted) throw new Error("Mistracker tool cancelled");
			const input = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
			const subjectFilter = typeof input.subject === "string" ? input.subject.trim().toLowerCase() : "";
			const terms = typeof input.query === "string" ? searchTerms(input.query) : [];
			const limit = normalizeLimit(input.limit);
			const offset = normalizeOffset(input.offset);

			const saved = Object.values(store.get().entries)
				.filter(entry => entry.status === "saved")
				.sort(compareNewest);
			const totalSaved = saved.length;
			if (totalSaved === 0) {
				const details: ListMistakesDetails = { totalSaved: 0, matched: 0, returned: 0, truncated: false, offset, nextOffset: null };
				return { content: [{ type: "text", text: "No saved mistakes yet." }], details };
			}

			const filtered = saved.filter(entry => {
				if (subjectFilter && !entry.subject.toLowerCase().includes(subjectFilter)) return false;
				return entryMatches(entry, terms);
			});
			const matched = filtered.length;
			if (matched === 0) {
				const details: ListMistakesDetails = { totalSaved, matched: 0, returned: 0, truncated: false, offset, nextOffset: null };
				return { content: [{ type: "text", text: `No saved mistakes matched the filter (${totalSaved} saved total).` }], details };
			}

			if (offset >= matched) {
				const details: ListMistakesDetails = { totalSaved, matched, returned: 0, truncated: false, offset, nextOffset: null };
				const text = `No more saved mistakes: offset ${offset} is past the last of ${matched} ${matched === 1 ? "match" : "matches"}.`;
				return { content: [{ type: "text", text }], details };
			}

			const candidates = filtered.slice(offset, offset + limit);
			const noun = matched === 1 ? "mistake" : "mistakes";
			const header = (returned: number) => {
				const range = returned === 1 ? `entry ${offset + 1}` : `entries ${offset + 1}-${offset + returned}`;
				return matched === totalSaved
					? `Showing ${range} of ${matched} saved ${noun} (saved learner notes, newest first):`
					: `Showing ${range} of ${matched} matching saved ${noun} (${totalSaved} saved total, saved learner notes, newest first):`;
			};
			const footer = (returned: number) => {
				const remaining = matched - offset - returned;
				if (remaining <= 0) return "";
				return `\n\n(${remaining} more matching ${remaining === 1 ? "entry" : "entries"}. Call again with offset ${offset + returned} for the next ones, or narrow with subject or query.)`;
			};

			const blocks: string[] = [];
			let fieldTruncated = false;
			for (let i = 0; i < candidates.length; i++) {
				const formatted = formatEntry(candidates[i]!, offset + i + 1);
				const nextReturned = blocks.length + 1;
				const candidateText = [header(nextReturned), ...blocks, formatted.text].join("\n\n") + footer(nextReturned);
				if (candidateText.length > LIST_DEFAULTS.maxChars) break;
				blocks.push(formatted.text);
				if (formatted.truncated) fieldTruncated = true;
			}

			const returned = blocks.length;
			const text = [header(returned), ...blocks].join("\n\n") + footer(returned);
			const end = offset + returned;
			const details: ListMistakesDetails = {
				totalSaved,
				matched,
				returned,
				truncated: end < matched || fieldTruncated,
				offset,
				nextOffset: end < matched ? end : null,
			};
			return { content: [{ type: "text", text }], details };
		},
	};
}

export function createProposeTool(
	ctx: PluginBackendContext,
	store: Store,
	context: PluginToolContext,
	notify: () => void,
): AgentTool<typeof ENTRY_PARAMETERS, ProposalDetails> {
	const subjects = savedSubjects(store.get());
	const subjectHint = subjects.length
		? ` Existing subjects (reuse one when it fits): ${subjects
				.slice(0, 40)
				.map(s => JSON.stringify(s))
				.join(", ")}.`
		: "";
	return {
		name: TOOL_NAME,
		label: "Propose mistake entry",
		description:
			"Propose one mistake-tracker entry for a meaningful thinking gap or a clearly worse method, right after concluding a problem. Write every field by the Mistracker writing rules. The learner confirms or dismisses it; nothing is saved without them." +
			subjectHint,
		parameters: ENTRY_PARAMETERS,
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
				problemStatement: session ? (latestProblemStatement(session.messages) ?? "") : "",
				toolCallId,
				createdAt: now,
				updatedAt: now,
				style: styleKey(store.get().settings.customStyle),
			};
			store.change(state => {
				state.entries[entry.id] = entry;
			});
			notify();
			const details: ProposalDetails = { proposalId: entry.id };
			return {
				content: [{ type: "text", text: "Proposed to the learner for confirmation. Do not mention it unless they ask." }],
				details,
			};
		},
	};
}
