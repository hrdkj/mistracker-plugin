import { test } from "node:test";
import assert from "node:assert/strict";
import { isFinishKey, isNewlineKey, sourceOffset } from "../src/live-field.ts";

test("a click on rendered text puts the caret after the same text in the source", () => {
	const source = "I picked $(16, 8)$, the shape after `out[:, -1, :]`.";
	// Rendered "the shape after" sits after math, so only the text before the click is used.
	assert.equal(sourceOffset(source, ", the shape", " after"), source.indexOf(", the shape") + ", the shape".length);
	// A click at the start of a code span is found by what follows it.
	assert.equal(sourceOffset(source, "", "out[:, -1, :]"), source.indexOf("out[:, -1, :]"));
	// Text that can't be found puts the caret at the end.
	assert.equal(sourceOffset(source, "nowhere here", "nor here"), source.length);
});

test("text found twice is not trusted; a shorter, unique match is used", () => {
	const source = "Check the shape. Then check the shape again.";
	assert.equal(sourceOffset(source, "Then check the shape", ""), source.indexOf("Then check the shape") + "Then check the shape".length);
});

test("Enter finishes and saves; Ctrl+Enter, Cmd+Enter or Shift+Enter adds a line in a note", () => {
	const key = (overrides: Partial<Parameters<typeof isFinishKey>[0]>) => ({
		key: "Enter",
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		altKey: false,
		isComposing: false,
		...overrides,
	});
	assert.equal(isFinishKey(key({})), true);
	assert.equal(isFinishKey(key({ shiftKey: true })), false);
	assert.equal(isFinishKey(key({ ctrlKey: true })), false);
	assert.equal(isFinishKey(key({ metaKey: true })), false);
	assert.equal(isFinishKey(key({ altKey: true })), false);
	assert.equal(isFinishKey(key({ isComposing: true })), false, "not while an input method composes");

	assert.equal(isNewlineKey(key({ ctrlKey: true }), true), true);
	assert.equal(isNewlineKey(key({ metaKey: true }), true), true);
	assert.equal(isNewlineKey(key({ ctrlKey: true }), false), false, "one-line fields stay single-line");
	assert.equal(isNewlineKey(key({ shiftKey: true }), true), false, "Shift+Enter uses the textarea's own newline");
	assert.equal(isNewlineKey(key({ ctrlKey: true, isComposing: true }), true), false);
});
