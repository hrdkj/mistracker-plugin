/** Read practice problems from a saved session record.
 * Re-implements the host's pose scan (native `problem` calls and plugin problem
 * poses, counted only through clean results) using public record shapes. */
import { asRecord } from "./util.ts";

export interface Block {
	type?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
	text?: string;
}
export interface Message {
	role?: string;
	content?: unknown;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	details?: unknown;
	customType?: string;
	timestamp?: unknown;
}

export const NATIVE_PROBLEM_TOOL = "problem";

function statementOf(value: unknown): string | undefined {
	const statement = asRecord(value).statement;
	return typeof statement === "string" && statement.trim() ? statement : undefined;
}

/** The content blocks of an assistant message; none for any other message. */
export function blocksOf(message: Message | undefined): Block[] {
	return message?.role === "assistant" && Array.isArray(message.content) ? (message.content as Block[]) : [];
}

/** Tool results by call id. */
export function resultsById(messages: readonly Message[]): Map<string, Message> {
	const results = new Map<string, Message>();
	for (const message of messages) {
		if (message?.role === "toolResult" && typeof message.toolCallId === "string") results.set(message.toolCallId, message);
	}
	return results;
}

export interface Pose {
	/** Index of the assistant message holding the pose call. */
	index: number;
	callId: string;
	statement: string;
}

/** The statement of a pose call with a clean result, or undefined when it is not one. */
export function poseStatement(block: Block, results: Map<string, Message>): string | undefined {
	if (block?.type !== "toolCall" || typeof block.id !== "string") return undefined;
	const result = results.get(block.id);
	if (!result || result.isError || result.toolName !== block.name) return undefined;
	if (block.name === NATIVE_PROBLEM_TOOL) return statementOf(block.arguments);
	const snapshot = (result.details as { pluginProblem?: { input?: unknown } } | undefined)?.pluginProblem;
	return statementOf(snapshot?.input);
}

/** The latest posed problem at or before message `end`. */
export function findPose(messages: readonly unknown[], end = messages.length - 1, results = resultsById(messages as readonly Message[])): Pose | undefined {
	const list = messages as readonly Message[];
	for (let mi = Math.min(end, list.length - 1); mi >= 0; mi--) {
		const blocks = blocksOf(list[mi]);
		for (let bi = blocks.length - 1; bi >= 0; bi--) {
			const statement = poseStatement(blocks[bi]!, results);
			if (statement) return { index: mi, callId: blocks[bi]!.id!, statement };
		}
	}
	return undefined;
}

export function latestProblemStatement(messages: readonly unknown[]): string | undefined {
	return findPose(messages)?.statement;
}
