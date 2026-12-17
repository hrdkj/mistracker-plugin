import { test } from "node:test";
import assert from "node:assert/strict";
import { subjectLook } from "../src/subject-icons.ts";

test("a subject shows its first letter or digit on a colour that stays the same", () => {
	assert.equal(subjectLook("  zoology? no").monogram, "Z");
	assert.equal(subjectLook("3D graphics").monogram, "3");
	assert.equal(subjectLook("¿?").monogram, "?");
	assert.equal(subjectLook("Physics").hue, subjectLook("physics ").hue);
	assert.match(subjectLook("Physics").hue, /^#[0-9a-f]{6}$/);
});
