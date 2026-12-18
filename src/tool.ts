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
	/** Requested ids that matched no saved entry; only set for an ids lookup. */
	missing?: string[];
}

type ListDetail = "full" | "summary";

function normalizeLimit(value: unknown, detail: ListDetail): number {
	const [fallback, max] = detail === "summary" ? [LIST_DEFAULTS.summaryLimit, LIST_DEFAULTS.summaryMaxLimit] : [LIST_DEFAULTS.limit, LIST_DEFAULTS.maxLimit];
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(LIST_DEFAULTS.minLimit, Math.trunc(value)));
}

/** Requested ids, trimmed, lowercased and deduplicated. */
function normalizeIds(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const ids = value.filter((id): id is string => typeof id === "string").map(id => id.trim().toLowerCase());
	return [...new Set(ids.filter(Boolean))].slice(0, LIST_DEFAULTS.maxIds);
}

/** The id a summary shows: its first characters when no other saved entry starts with them, else the
 * whole id. Ids are UUIDs, but seeded and imported entries can carry any string. */
function shortIds(saved: readonly Entry[]): Map<Entry, string> {
	const prefix = (entry: Entry) => entry.id.slice(0, LIST_DEFAULTS.shortIdChars).toLowerCase();
	const counts = new Map<string, number>();
	for (const entry of saved) counts.set(prefix(entry), (counts.get(prefix(entry)) ?? 0) + 1);
	return new Map(saved.map(entry => [entry, counts.get(prefix(entry)) === 1 ? prefix(entry) : entry.id]));
}

/** Saved subjects with their entry counts, so after a miss the agent can tell the learner what exists without another call. */
function subjectCounts(saved: readonly Entry[]): string {
	const counts = new Map<string, number>();
	for (const entry of saved) counts.set(entry.subject, (counts.get(entry.subject) ?? 0) + 1);
	const list = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	return `Saved subjects: ${list.map(([subject, count]) => `${sanitizeField(subject, LIST_DEFAULTS.subjectChars).text} (${count})`).join(", ")}.`;
}

/** An exact id always matches; a prefix only when it is long enough, so a stray "a" can't match half the store. */
function idMatches(entry: Entry, id: string): boolean {
	const own = entry.id.toLowerCase();
	return own === id || (id.length >= LIST_DEFAULTS.shortIdChars && own.startsWith(id));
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

function entryDate(entry: Entry): string {
	return typeof entry.createdAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(entry.createdAt) ? entry.createdAt.slice(0, 10) : "";
}

function formatEntry(entry: Entry, index: number, noteChars: number = LIST_DEFAULTS.noteChars): { text: string; truncated: boolean } {
	const subject = sanitizeField(entry.subject, LIST_DEFAULTS.subjectChars);
	const concept = sanitizeField(entry.concept, LIST_DEFAULTS.conceptChars);
	const why = sanitizeField(entry.whyHappened, noteChars);
	const avoid = sanitizeField(entry.howToAvoid, noteChars);
	const date = entryDate(entry);
	const meta = date ? `${entry.cause}, ${date}` : entry.cause;
	return {
		text: `${index}. [${subject.text}] ${concept.text} (${meta})\n   Why: ${why.text}\n   Avoid: ${avoid.text}`,
		truncated: subject.truncated || concept.truncated || why.truncated || avoid.truncated,
	};
}

function formatSummary(entry: Entry, index: number, id: string): { text: string; truncated: boolean } {
	const subject = sanitizeField(entry.subject, LIST_DEFAULTS.subjectChars);
	const concept = sanitizeField(entry.concept, LIST_DEFAULTS.conceptChars);
	const date = entryDate(entry);
	const meta = date ? `${entry.cause}, ${date}` : entry.cause;
	return { text: `${index}. [${subject.text}] ${concept.text} (${meta}) id:${id}`, truncated: subject.truncated || concept.truncated };
}

/** Full notes for the entries the agent is about to quiz on, in the order it asked for them. */
function lookupIds(saved: Entry[], ids: string[], totalSaved: number) {
	const found: Entry[] = [];
	const missing: string[] = [];
	for (const id of ids) {
		const exact = saved.find(entry => entry.id.toLowerCase() === id);
		const matches = exact ? [exact] : saved.filter(entry => idMatches(entry, id));
		for (const entry of matches.filter(entry => found.includes(entry))) matches.splice(matches.indexOf(entry), 1);
		if (matches.length) found.push(...matches);
		else missing.push(id);
	}
	const blocks: string[] = [];
	let truncated = false;
	const missingLine = missing.length ? `\n\nNot found (deleted, dismissed or never saved): ${missing.join(", ")}.` : "";
	for (const entry of found) {
		const formatted = formatEntry(entry, blocks.length + 1, LIST_DEFAULTS.idsNoteChars);
		const candidate = [`Showing ${blocks.length + 1} requested saved mistakes:`, ...blocks, formatted.text].join("\n\n") + missingLine;
		if (candidate.length > LIST_DEFAULTS.idsMaxChars) {
			truncated = true;
			break;
		}
		blocks.push(formatted.text);
		if (formatted.truncated) truncated = true;
	}
	const returned = blocks.length;
	const header = returned
		? `Showing ${returned} requested saved ${returned === 1 ? "mistake" : "mistakes"}:`
		: "None of the requested ids match a saved mistake.";
	const omitted = found.length - returned;
	const more = omitted > 0 ? `\n\n(${omitted} more requested ${omitted === 1 ? "entry" : "entries"} did not fit; ask for fewer ids at once.)` : "";
	const details: ListMistakesDetails = {
		totalSaved,
		matched: found.length,
		returned,
		truncated: truncated || omitted > 0,
		offset: 0,
		nextOffset: null,
		missing,
	};
	return { content: [{ type: "text" as const, text: [header, ...blocks].join("\n\n") + more + missingLine }], details };
}

/** Read-only: the agent sees saved entries only when the learner asks, and nothing here writes to the store. */
export function createListTool(ctx: PluginBackendContext, store: Store): AgentTool<typeof LIST_PARAMETERS, ListMistakesDetails> {
	return {
		name: LIST_TOOL_NAME,
		label: "List saved mistakes",
		description:
			'Read-only lookup of the learner\'s saved mistake entries, newest first. Use only when the learner asks to review past mistakes or drill weak spots. For a review, list with detail "summary" first, then fetch the full notes of the entry you are about to quiz on with ids. Results come in pages: to go on, call again with the offset the previous result gives.',
		parameters: LIST_PARAMETERS,
		execute: async (_toolCallId, params, signal) => {
			if (signal?.aborted || ctx.signal.aborted) throw new Error("Mistracker tool cancelled");
			const input = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
			const subjectFilter = typeof input.subject === "string" ? input.subject.trim().toLowerCase() : "";
			const terms = typeof input.query === "string" ? searchTerms(input.query) : [];
			const detail: ListDetail = input.detail === "summary" ? "summary" : "full";
			const ids = normalizeIds(input.ids);
			const limit = normalizeLimit(input.limit, detail);
			const offset = normalizeOffset(input.offset);

			const saved = Object.values(store.get().entries)
				.filter(entry => entry.status === "saved")
				.sort(compareNewest);
			const totalSaved = saved.length;
			if (totalSaved === 0) {
				const details: ListMistakesDetails = { totalSaved: 0, matched: 0, returned: 0, truncated: false, offset, nextOffset: null };
				return { content: [{ type: "text", text: "No saved mistakes yet." }], details };
			}
			if (ids.length) return lookupIds(saved, ids, totalSaved);

			const filtered = saved.filter(entry => {
				if (subjectFilter && !entry.subject.toLowerCase().includes(subjectFilter)) return false;
				return entryMatches(entry, terms);
			});
			const matched = filtered.length;
			if (matched === 0) {
				const details: ListMistakesDetails = { totalSaved, matched: 0, returned: 0, truncated: false, offset, nextOffset: null };
				return { content: [{ type: "text", text: `No saved mistakes matched the filter (${totalSaved} saved total). ${subjectCounts(saved)}` }], details };
			}

			if (offset >= matched) {
				const details: ListMistakesDetails = { totalSaved, matched, returned: 0, truncated: false, offset, nextOffset: null };
				const text = `No more saved mistakes: offset ${offset} is past the last of ${matched} ${matched === 1 ? "match" : "matches"}.`;
				return { content: [{ type: "text", text }], details };
			}

			const candidates = filtered.slice(offset, offset + limit);
			const noun = matched === 1 ? "mistake" : "mistakes";
			const shape = detail === "summary" ? "one line each" : "saved learner notes";
			const header = (returned: number) => {
				const range = returned === 1 ? `entry ${offset + 1}` : `entries ${offset + 1}-${offset + returned}`;
				return matched === totalSaved
					? `Showing ${range} of ${matched} saved ${noun} (${shape}, newest first):`
					: `Showing ${range} of ${matched} matching saved ${noun} (${totalSaved} saved total, ${shape}, newest first):`;
			};
			const idHint = detail === "summary" ? "\n\n(Fetch an entry's full notes with ids before you quiz on it.)" : "";
			const footer = (returned: number) => {
				const remaining = matched - offset - returned;
				if (remaining <= 0) return idHint;
				return `\n\n(${remaining} more matching ${remaining === 1 ? "entry" : "entries"}. Call again with offset ${offset + returned} for the next ones, or narrow with subject or query.)${idHint}`;
			};
			const handles = detail === "summary" ? shortIds(saved) : undefined;
			const format = (entry: Entry, index: number) => (handles ? formatSummary(entry, index, handles.get(entry) ?? entry.id) : formatEntry(entry, index));
			const page = (returned: number, blocks: string[]) => `${header(returned)}\n\n${blocks.join(separator)}${footer(returned)}`;
			const separator = detail === "summary" ? "\n" : "\n\n";
			const maxChars = detail === "summary" ? LIST_DEFAULTS.summaryMaxChars : LIST_DEFAULTS.maxChars;

			const blocks: string[] = [];
			let fieldTruncated = false;
			for (let i = 0; i < candidates.length; i++) {
				const formatted = format(candidates[i]!, offset + i + 1);
				const nextReturned = blocks.length + 1;
				const candidateText = page(nextReturned, [...blocks, formatted.text]);
				if (candidateText.length > maxChars) break;
				blocks.push(formatted.text);
				if (formatted.truncated) fieldTruncated = true;
			}

			const returned = blocks.length;
			const text = page(returned, blocks);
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
