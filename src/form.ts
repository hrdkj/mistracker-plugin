/** Plain-DOM building blocks for entries: elements and cause chips. */
import { CAUSE_GROUPS, CAUSE_GROUP_HINTS, type Cause } from "./contract.ts";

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
