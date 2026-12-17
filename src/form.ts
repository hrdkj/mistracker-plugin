/** Plain-DOM building blocks for entries: elements, cause chips and read-only fields. */
import { CAUSE_GROUPS, CAUSE_GROUP_HINTS, type Cause, type EntryFields } from "./contract.ts";

export function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

/** A cause chip, colored by the kind of fix it calls for. */
export function causeChip(doc: Document, cause: Cause, className = ""): HTMLSpanElement {
	const chip = el(doc, "span", `mt-chip mt-cause ${className}`.trim(), cause);
	const group = CAUSE_GROUPS[cause];
	if (group) {
		chip.dataset.causeGroup = group;
		chip.title = CAUSE_GROUP_HINTS[group];
	}
	return chip;
}

/** Mounts Markdown text into a container (host renderer); falls back to plain text. */
export type TextMount = (container: HTMLElement, text: string) => void;

/** Read-only presentation of entry fields. */
export function renderFields(doc: Document, fields: EntryFields, mountText?: TextMount): HTMLElement {
	const box = el(doc, "div", "mt-fields");
	const meta = el(doc, "div", "mt-meta");
	meta.append(el(doc, "span", "mt-chip", fields.subject), causeChip(doc, fields.cause));
	const concept = el(doc, "div", "mt-concept mt-text");
	if (mountText) mountText(concept, fields.concept);
	else concept.textContent = fields.concept;
	box.append(concept, meta);
	for (const [label, text] of [
		["Why it happened", fields.whyHappened],
		["How to avoid", fields.howToAvoid],
	] as const) {
		const section = el(doc, "div", "mt-section");
		const body = el(doc, "div", "mt-text");
		if (mountText) mountText(body, text);
		else body.textContent = text;
		section.append(el(doc, "div", "mt-field-label", label), body);
		box.append(section);
	}
	return box;
}
