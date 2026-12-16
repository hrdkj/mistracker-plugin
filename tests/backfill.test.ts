import { test } from "node:test";
import assert from "node:assert/strict";
import { findMissedProblems, joinTranscript, problemForEntry } from "../src/backfill.ts";
import { practiceInstructions, PRACTICE_INSTRUCTIONS } from "../src/instructions.ts";

test("long transcripts keep the problem and the end, where the verdict is", () => {
	const pieces = [
		"Tutor posed the problem:\nP",
		...Array.from({ length: 50 }, (_, i) => `Learner: attempt ${i} ${"x".repeat(100)}`),
		"Tutor concluded the problem. Verdict: V",
	];
	const text = joinTranscript(pieces, 1200);
	assert.ok(text.length <= 1200);
	assert.match(text, /^Tutor posed the problem:\nP\n\n\[… \d+ earlier messages omitted …\]/);
	assert.match(text, /Verdict: V$/);
	assert.equal(joinTranscript(["a", "b"]), "a\n\nb");
});

test("plugin problem poses and submissions are read like native ones", () => {
	const session = {
		id: "s",
		title: "Code",
		messages: [
			{ role: "assistant", content: [{ type: "toolCall", id: "k1", name: "coding_problem", arguments: {} }] },
			{
				role: "toolResult",
				toolCallId: "k1",
				toolName: "coding_problem",
				isError: false,
				details: { pluginProblem: { input: { statement: "Reverse a list." } } },
			},
			{ role: "custom", customType: "plugin-problem-submission", content: "return l.sort()" },
			{ role: "custom", customType: "practice-next", content: "[NEXT PROBLEM]" },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "movedOn", missClass: "execution", verdict: "Sorted instead of reversed." } },
				],
			},
			{ role: "toolResult", toolCallId: "c1", toolName: "conclude", isError: false },
		],
	};
	const [problem] = findMissedProblems(session);
	assert.equal(problem!.problemStatement, "Reverse a list.");
	assert.deepEqual(problem!.causes, ["Wrong steps"]);
	assert.match(problem!.transcript, /Tutor posed the problem:\nReverse a list\.\n\nLearner: return l\.sort\(\)\n\nTutor concluded/);
	assert.doesNotMatch(problem!.transcript, /NEXT PROBLEM/);
	assert.equal(problemForEntry(session, "c1")!.concludeCallId, "c1");
	assert.equal(problemForEntry(session, "unknown"), undefined);
});

test("an errored conclude does not count", () => {
	const session = {
		id: "s",
		title: "",
		messages: [
			{ role: "assistant", content: [{ type: "toolCall", id: "p", name: "problem", arguments: { statement: "S" } }] },
			{ role: "toolResult", toolCallId: "p", toolName: "problem", isError: false },
			{ role: "assistant", content: [{ type: "toolCall", id: "c", name: "conclude", arguments: { outcome: "movedOn", missClass: "structural" } }] },
			{ role: "toolResult", toolCallId: "c", toolName: "conclude", isError: true },
		],
	};
	assert.deepEqual(findMissedProblems(session), []);
});

test("practice instructions add the learner's style only when there is one", () => {
	assert.equal(practiceInstructions(""), PRACTICE_INSTRUCTIONS);
	assert.equal(practiceInstructions("   "), PRACTICE_INSTRUCTIONS);
	assert.ok(practiceInstructions("Use Hindi.").startsWith(`${PRACTICE_INSTRUCTIONS}\n\n### The learner's writing preferences`));
});

test("a miss class that names an inherited property is not a miss", () => {
	const messages = ["constructor", "toString", "__proto__"].flatMap((missClass, index) => [
		{ role: "assistant", content: [{ type: "toolCall", id: `p${index}`, name: "problem", arguments: { statement: `P${index}` } }] },
		{ role: "toolResult", toolCallId: `p${index}`, toolName: "problem", isError: false },
		{ role: "assistant", content: [{ type: "toolCall", id: `c${index}`, name: "conclude", arguments: { outcome: "movedOn", missClass, verdict: "V" } }] },
		{ role: "toolResult", toolCallId: `c${index}`, toolName: "conclude", isError: false },
	]);
	assert.deepEqual(findMissedProblems({ id: "s", title: "T", messages }), []);
});
