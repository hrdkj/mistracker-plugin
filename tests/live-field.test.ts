import { test } from "node:test";
import assert from "node:assert/strict";
import { isFinishKey, sourceOffset } from "../src/live-field.ts";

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

test("Enter finishes a one-line field; a note needs Ctrl or Cmd", () => {
	const key = (overrides: Partial<Parameters<typeof isFinishKey>[0]>) => ({
		key: "Enter",
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		altKey: false,
		isComposing: false,
		...overrides,
	});
	assert.equal(isFinishKey(key({}), false), true);
	assert.equal(isFinishKey(key({ shiftKey: true }), false), false);
	assert.equal(isFinishKey(key({}), true), false, "Enter adds a line in a note");
	assert.equal(isFinishKey(key({ ctrlKey: true }), true), true);
	assert.equal(isFinishKey(key({ metaKey: true }), true), true);
	assert.equal(isFinishKey(key({ ctrlKey: true, isComposing: true }), true), false, "not while an input method composes");
});
