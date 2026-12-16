import { test } from "node:test";
import assert from "node:assert/strict";
import { latestProblemStatement } from "../src/session.ts";

const pose = (id: string, name: string, args: unknown) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const result = (id: string, toolName: string, extra: object = {}) => ({ role: "toolResult", toolCallId: id, toolName, isError: false, content: [], ...extra });

test("a pose without a result is skipped", () => {
	assert.equal(
		latestProblemStatement([pose("a", "problem", { statement: "Answered" }), result("a", "problem"), pose("b", "problem", { statement: "Still running" })]),
		"Answered",
	);
});

test("a result whose tool name differs from the call is skipped", () => {
	assert.equal(
		latestProblemStatement([
			pose("a", "problem", { statement: "Real" }),
			result("a", "problem"),
			pose("b", "problem", { statement: "Spoofed" }),
			result("b", "other"),
		]),
		"Real",
	);
});

test("blank statements are skipped", () => {
	assert.equal(
		latestProblemStatement([
			pose("a", "problem", { statement: "Real" }),
			result("a", "problem"),
			pose("b", "problem", { statement: "   " }),
			result("b", "problem"),
		]),
		"Real",
	);
});

test("the last pose in a message with several calls wins", () => {
	const message = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "a", name: "problem", arguments: { statement: "First" } },
			{ type: "text", text: "and" },
			{ type: "toolCall", id: "b", name: "problem", arguments: { statement: "Second" } },
		],
	};
	assert.equal(latestProblemStatement([message, result("a", "problem"), result("b", "problem")]), "Second");
});

test("non-problem tool calls and malformed messages are ignored", () => {
	assert.equal(
		latestProblemStatement([
			pose("a", "problem", { statement: "Real" }),
			result("a", "problem"),
			pose("c", "conclude", { statement: "Not a problem" }),
			result("c", "conclude"),
			null,
			{ role: "assistant", content: "text" },
			{ role: "user" },
		]),
		"Real",
	);
});

test("a plugin pose without a snapshot is skipped", () => {
	assert.equal(
		latestProblemStatement([
			pose("a", "problem", { statement: "Real" }),
			result("a", "problem"),
			pose("b", "coding_problem", {}),
			result("b", "coding_problem", { details: {} }),
		]),
		"Real",
	);
});
