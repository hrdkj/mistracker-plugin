/** How a subject is drawn in the library: its first letter on a colour picked from its name,
 * so subject boxes are told apart at a glance and each keeps its colour. */

export interface SubjectLook {
	/** The first letter or digit of the name. */
	monogram: string;
	/** A CSS colour the stylesheet mixes with the theme's own colours. */
	hue: string;
}

const HUES = ["#60a5fa", "#2dd4bf", "#a78bfa", "#f472b6", "#fbbf24", "#4ade80", "#fb923c", "#38bdf8"] as const;

function hash(text: string): number {
	let value = 0;
	for (const char of text) value = (value * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
	return value;
}

export function subjectLook(subject: string): SubjectLook {
	const monogram = (subject.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
	return { monogram, hue: HUES[hash(subject.trim().toLowerCase()) % HUES.length]! };
}
