import { test } from "node:test";
import assert from "node:assert/strict";
import { ICONS, defaultColor, subjectLook } from "../src/subject-icons.ts";
import { SUBJECT_COLORS } from "../src/contract.ts";

test("without a choice, a subject shows its first letter on a colour that stays the same", () => {
	const look = subjectLook("  zoology? no");
	assert.deepEqual(look, { icon: undefined, text: "Z", emoji: false, hue: SUBJECT_COLORS[defaultColor("zoology? no")] });
	assert.equal(subjectLook("3D graphics").text, "3");
	assert.equal(subjectLook("¿?").text, "?");
	assert.equal(subjectLook("Physics").hue, subjectLook("physics ").hue);
});

test("the learner's picture, emoji and colour replace the defaults", () => {
	assert.equal(subjectLook("Physics", { icon: "atom" }).icon, ICONS.atom);
	assert.equal(subjectLook("Physics", { color: "rose" }).hue, SUBJECT_COLORS.rose);
	assert.deepEqual(subjectLook("Physics", { emoji: "🧲", color: "sky" }), { icon: undefined, text: "🧲", emoji: true, hue: SUBJECT_COLORS.sky });
});

test("ids saved by a newer version fall back to the defaults", () => {
	const look = subjectLook("Physics", { icon: "unicorn", color: "ultraviolet" } as never);
	assert.equal(look.icon, undefined);
	assert.equal(look.text, "P");
	assert.equal(look.hue, SUBJECT_COLORS[defaultColor("Physics")]);
});
