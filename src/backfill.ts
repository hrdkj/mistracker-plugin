/** Find concluded practice problems in saved sessions that deserve a mistake entry,
 * and render the part of the transcript a drafter needs to write one. */
import { MISS_CLASS_CAUSES, TOOL_NAME, type Cause } from "./contract.ts";
import { NATIVE_PROBLEM_TOOL, findPose, poseStatement, resultsById, type Block, type Message } from "./session.ts";

export const CONCLUDE_TOOL = "conclude";
/** Custom messages that carry the learner's own words. */
const LEARNER_MESSAGES = new Set(["practice-thinking", "plugin-problem-submission"]);
const PIECE_LIMIT = 4000;
const TRANSCRIPT_LIMIT = 24000;

export interface SessionRecord { id: string; title: string; messages: readonly unknown[] }

/** One concluded problem, with what a drafter needs to write its entry. */
export interface ProblemContext {
	chatId: string;
	sessionTitle: string;
	concludeCallId: string;
	problemStatement: string;
	outcome: string;
	missClass: string | null;
	verdict: string;
	/** When the problem was concluded (ISO), when the record says. */
	concludedAt?: string;
	/** The problem, the learner's attempts, the verdict and the tutor's closing words. */
	transcript: string;
}

export interface MissedProblem extends ProblemContext {
	/** Identifies the problem across scans: chat id and conclude call id. */
	key: string;
	missClass: string;
	causes: readonly Cause[];
}

export const problemKey = (chatId: string, concludeCallId: string) => `${chatId}:${concludeCallId}`;

interface Conclusion { index: number; callId: string; args: Record<string, unknown> }

const text = (value: unknown) => (typeof value === "string" ? value : "");

function isoOf(value: unknown): string | undefined {
	if (typeof value !== "number" && typeof value !== "string") return undefined;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function blocksOf(message: Message | undefined): Block[] {
	return message?.role === "assistant" && Array.isArray(message.content) ? (message.content as Block[]) : [];
}

/** Every conclude call with a clean result, in transcript order. */
function conclusions(list: readonly Message[], results: Map<string, Message>): Conclusion[] {
	const found: Conclusion[] = [];
	list.forEach((message, index) => {
		for (const block of blocksOf(message)) {
			if (block?.type !== "toolCall" || block.name !== CONCLUDE_TOOL || typeof block.id !== "string") continue;
			const result = results.get(block.id);
			if (!result || result.isError || result.toolName !== CONCLUDE_TOOL) continue;
			const args = block.arguments && typeof block.arguments === "object" ? (block.arguments as Record<string, unknown>) : {};
			found.push({ index, callId: block.id, args });
		}
	});
	return found;
}

const posesIn = (message: Message | undefined, results: Map<string, Message>) =>
	blocksOf(message).some(block => poseStatement(block, results) !== undefined);

/** Did the practice agent already call propose_mistake for this problem (before the next pose)? */
function agentProposed(list: readonly Message[], from: number, results: Map<string, Message>): boolean {
	for (let index = from; index < list.length; index++) {
		if (index > from && posesIn(list[index], results)) return false;
		for (const block of blocksOf(list[index])) {
			if (block?.type !== "toolCall" || block.name !== TOOL_NAME || typeof block.id !== "string") continue;
			const result = results.get(block.id);
			if (result && !result.isError) return true;
		}
	}
	return false;
}

/** Last message of the tutor's closing words after a conclude: up to the learner's next input
 * or the next problem's pose, whichever comes first. */
function closingEnd(list: readonly Message[], from: number, results: Map<string, Message>): number {
	let end = from;
	while (end + 1 < list.length) {
		const next = list[end + 1];
		if ((next?.role !== "assistant" && next?.role !== "toolResult") || posesIn(next, results)) break;
		end++;
	}
	return end;
}

function clip(value: string, limit = PIECE_LIMIT): string {
	const trimmed = value.trim();
	return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as Block[]).filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n");
}

/** Plain-text transcript pieces a drafter can read; hidden thinking and tool acks are left out. */
function renderPieces(messages: readonly Message[], results: Map<string, Message>): string[] {
	const pieces: string[] = [];
	for (const message of messages) {
		if (message?.role === "user") {
			const body = messageText(message.content);
			if (body.trim()) pieces.push(`Learner: ${clip(body)}`);
		} else if (message?.role === "custom" && LEARNER_MESSAGES.has(message.customType ?? "")) {
			const body = messageText(message.content);
			if (body.trim()) pieces.push(`Learner: ${clip(body)}`);
		} else if (message?.role === "assistant") {
			for (const block of blocksOf(message)) {
				if (block?.type === "text" && block.text?.trim()) pieces.push(`Tutor: ${clip(block.text)}`);
				if (block?.type !== "toolCall") continue;
				const args = (block.arguments && typeof block.arguments === "object" ? block.arguments : {}) as Record<string, unknown>;
				const statement = poseStatement(block, results);
				if (statement) {
					const solution = block.name === NATIVE_PROBLEM_TOOL ? text(args.modelSolution) : "";
					pieces.push(`Tutor posed the problem:\n${clip(statement)}${solution.trim() ? `\n\nReference solution (hidden from the learner until the end):\n${clip(solution)}` : ""}`);
				} else if (block.name === CONCLUDE_TOOL) {
					const missClass = typeof args.missClass === "string" ? args.missClass : "none";
					pieces.push(`Tutor concluded the problem (outcome: ${text(args.outcome) || "unknown"}; miss class: ${missClass}). Verdict: ${clip(text(args.verdict))}`);
				}
			}
		}
	}
	return pieces;
}

/** Join pieces within the limit, keeping the problem and the end, where the verdict is. */
export function joinTranscript(pieces: readonly string[], limit = TRANSCRIPT_LIMIT): string {
	const joined = pieces.join("\n\n");
	if (joined.length <= limit || pieces.length < 3) return joined.slice(0, limit);
	const head = pieces[0]!;
	const tail: string[] = [];
	let size = head.length;
	for (let index = pieces.length - 1; index > 0; index--) {
		const piece = pieces[index]!;
		if (size + piece.length + 80 > limit) break;
		tail.unshift(piece);
		size += piece.length + 2;
	}
	const omitted = pieces.length - 1 - tail.length;
	return [head, `[… ${omitted} earlier ${omitted === 1 ? "message" : "messages"} omitted …]`, ...tail].join("\n\n");
}

function contextOf(session: SessionRecord, list: readonly Message[], results: Map<string, Message>, conclusion: Conclusion): ProblemContext | undefined {
	const pose = findPose(list, conclusion.index, results);
	if (!pose) return undefined;
	const end = closingEnd(list, conclusion.index, results);
	return {
		chatId: session.id,
		sessionTitle: session.title,
		concludeCallId: conclusion.callId,
		problemStatement: pose.statement,
		outcome: text(conclusion.args.outcome),
		missClass: typeof conclusion.args.missClass === "string" ? conclusion.args.missClass : null,
		verdict: text(conclusion.args.verdict),
		concludedAt: isoOf(list[conclusion.index]?.timestamp),
		transcript: joinTranscript(renderPieces(list.slice(pose.index, end + 1), results)),
	};
}

/** Concluded problems with a real miss (not careless, not dismissed) that the practice
 * agent did not already propose an entry for. */
export function findMissedProblems(session: SessionRecord): MissedProblem[] {
	const list = session.messages as readonly Message[];
	const results = resultsById(list);
	const found: MissedProblem[] = [];
	for (const conclusion of conclusions(list, results)) {
		if (conclusion.args.outcome === "dismissed") continue;
		const missClass = conclusion.args.missClass;
		const causes = typeof missClass === "string" && Object.hasOwn(MISS_CLASS_CAUSES, missClass) ? MISS_CLASS_CAUSES[missClass] : undefined;
		if (!causes || agentProposed(list, conclusion.index, results)) continue;
		const context = contextOf(session, list, results, conclusion);
		if (context) found.push({ ...context, key: problemKey(session.id, conclusion.callId), missClass: missClass as string, causes });
	}
	return found;
}

/** The problem an entry came from: its toolCallId is a conclude call (imported drafts) or a
 * propose_mistake call (agent proposals), which follows its problem's conclude. */
export function problemForEntry(session: SessionRecord, toolCallId: string): ProblemContext | undefined {
	const list = session.messages as readonly Message[];
	const results = resultsById(list);
	const at = list.findIndex(message => blocksOf(message).some(block => block?.type === "toolCall" && block.id === toolCallId));
	if (at < 0) return undefined;
	const conclusion = conclusions(list, results).filter(item => item.index <= at).at(-1);
	if (!conclusion || (conclusion.callId !== toolCallId && list.slice(conclusion.index + 1, at + 1).some(message => posesIn(message, results)))) return undefined;
	return contextOf(session, list, results, conclusion);
}
