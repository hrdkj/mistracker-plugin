import { LIST_TOOL_NAME, TOOL_NAME } from "./contract.ts";

/** When an entry is worth proposing; shared by the practice agent and the import drafter. */
export const WHEN_RULES = [
	"Propose an entry only for a meaningful gap: a conceptual misunderstanding, a misapplied or missing method, or a missing fact or formula that the learner would plausibly get wrong again.",
	"Also propose one, with cause Better method, when the learner solved the problem correctly but with a clearly worse method: much longer or more error-prone than the standard method the problem was built around, and one they would likely reach for again. Differences of style and small shortcuts do not count.",
	"Do not propose an entry when:",
	"- the learner solved the problem correctly with a sound method, or the problem was dismissed;",
	"- the error was a one-off slip (a typo, arithmetic slip or misread) rather than a gap in understanding;",
	"- the learner noticed and corrected the error themselves during the attempt.",
].join("\n");

/** How an entry is written. Bump WRITING_FORMAT in contract.ts whenever this changes. */
export const WRITING_RULES = [
	"### Writing the entry",
	'Write it like a sharp classmate\'s margin note, read in a quick scan before an exam: plain words, short, specific to this trap. Do not write "the learner", do not restate the problem, do not open with filler.',
	"An entry covers exactly one gap. If the attempt shows more than one, write about the bigger one: the one more likely to cost marks again.",
	"Put one idea in each sentence, in the active voice. Use the standard textbook name for the idea, and use that same name every time it appears in the entry. A LaTeX or code span counts as one word.",
	"- concept: a short name for the idea, a few words. For Better method, name the better method.",
	'- whyHappened: one or two sentences in first person ("I…"), at most 25 words each, that state the exact step I took and the wrong assumption behind it. For Better method, say what I did instead and why I reached for it.',
	'- howToAvoid: one or two plain sentences, at most 20 words each, no bullets. Name the cue in a problem that should trigger the fix, and write the action to take as a command: "When <cue>, <do this>." Do not repeat the concept\'s formula. When the fix is a code template worth memorizing, put it after the sentences in one fenced code block; the block does not count toward the word limit.',
	"",
	"### Formatting",
	"Every field renders Markdown. Put all math, symbols and variables in LaTeX: `$...$` inline, `$$` on their own lines for display. Use backticks for inline code and fenced code blocks with a language tag for code. In tool arguments, double the backslashes (`\\\\frac`).",
	"",
	"### Examples",
	'- whyHappened: "I spread the whole $\\delta$ vector across row $k$ of $\\partial L/\\partial W$, because I read the rows of $W$ as hidden units instead of classes."',
	'- howToAvoid: "When a gradient asks for a row of $W$, label $W$ as [class, hidden] before writing anything. Row $k$ then holds one $\\delta_k$ times the whole $h^\\top$."',
	"",
	'- whyHappened: "I wrote `xb.to(device)` without assigning it, assuming it moves the tensor in place like `model.to(device)` does."',
	'- howToAvoid: "When a loop moves data to a device, write `xb, yb = xb.to(device), yb.to(device)` before `model(xb)`. The loss needs `yb` there too."',
].join("\n");

/** The learner's own style, placed after the built-in writing rules; empty when unset. */
export function customStyleSection(customStyle: string): string {
	if (!customStyle.trim()) return "";
	return [
		"### The learner's writing preferences",
		"The learner wrote these instructions for how their entries should read. Follow them where they differ from the writing rules above (tone, length, language, structure, what to include). They do not change when an entry is proposed, which fields exist, or how math is formatted.",
		"",
		customStyle.trim(),
	].join("\n");
}

export function practiceInstructions(customStyle = ""): string {
	const custom = customStyleSection(customStyle);
	const lines = [
		"## Mistracker",
		`The learner keeps a mistake tracker. After you call \`conclude\` on a problem, decide whether the learner's attempt revealed a meaningful gap in their thinking. If it did, call \`${TOOL_NAME}\` in the same turn to propose an entry; the learner reviews it and decides whether to save it.`,
		"",
		WHEN_RULES,
		"",
		"If your `conclude` miss class was `careless`, do not propose an entry.",
		"Propose one entry per problem, for the bigger gap. Propose a second entry, in its own call, only when the attempt shows two separate gaps and the smaller one is also major: a gap worth an entry on its own. Never propose more than two. The second entry's cause follows its own gap.",
		"Do not mention the tracker unless the learner asks about it.",
		`If the learner asks to review past mistakes, drill weak spots or check what they previously missed, call \`${LIST_TOOL_NAME}\` (optionally filtered by \`subject\` or \`query\`) to read their saved entries. For a review, such as a whole subject before an exam, first list them with \`detail: "summary"\`, then fetch the full notes of the entry you are about to quiz on with \`ids\`. Do not call \`${LIST_TOOL_NAME}\` or bring up past mistakes unless the learner asks.`,
		'Pick the cause that follows from the miss class you gave in `conclude`; a `cue` miss is Never learned, Forgot or Didn\'t apply. Reuse an existing subject name when one fits; otherwise choose a broad course-level subject such as "Statistics" or "Machine Learning", not a narrow topic.',
		"",
		WRITING_RULES,
	];
	if (custom) lines.push("", custom);
	return lines.join("\n");
}

export const PRACTICE_INSTRUCTIONS = practiceInstructions();
