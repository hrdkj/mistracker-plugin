/** In-place editing of entry fields, like a live-preview note editor: each field shows exactly
 * as it does when read, turns into its Markdown source where it is clicked, and renders again
 * when focus leaves it. Edits save on their own, so changing an entry costs no extra step. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { CAUSE_GROUP_HINTS, CAUSE_GROUPS, CAUSES, type Cause, type EntryFields, FIELD_LABELS, FIELD_LIMITS } from "./contract.ts";
import { el } from "./form.ts";
import { errorText } from "./util.ts";

/** Saves one changed field. A thrown error is shown under the field and the edit is kept. */
export type CommitField = <K extends keyof EntryFields>(key: K, value: EntryFields[K]) => Promise<void> | void;

export interface LiveField {
	element: HTMLElement;
	/** Show a value saved elsewhere, unless the learner is typing in this field. */
	set(value: string): void;
	/** Open the source for editing, with the caret at the end. */
	edit(): void;
}

type TextKey = Exclude<keyof EntryFields, "cause">;

export interface LiveTextOptions {
	key: TextKey;
	value: string;
	/** Extra classes for the rendered text, so it keeps the look of where it sits. */
	className?: string;
	/** Plain text instead of Markdown (the subject). */
	plain?: boolean;
	/** Suggestions for a plain field (existing subjects). */
	suggestions?: readonly string[];
	commit: CommitField;
	signal: AbortSignal;
}

let fieldCount = 0;

/** Saves still on their way; Save and Accept wait for them, since clicking a button is also
 * what moves focus out of the field being edited and starts its save. */
const pendingCommits = new Set<Promise<unknown>>();

function track(work: Promise<void> | void): Promise<void> {
	const pending = Promise.resolve(work);
	pendingCommits.add(pending);
	const done = () => pendingCommits.delete(pending);
	pending.then(done, done);
	return pending;
}

export async function saveAfterEdits<T>(work: () => Promise<T>): Promise<T> {
	await Promise.allSettled([...pendingCommits]);
	return work();
}

/** Whether the learner is typing in a field inside `root`; a refresh then waits. */
export function isEditing(root: Element): boolean {
	return !!root.querySelector?.(".mt-live-editing");
}

/** Ctrl+Enter, or Cmd+Enter on a Mac, finishes an edit; Enter alone adds a line in a note. */
export function isFinishKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing">, multiline: boolean): boolean {
	if (event.key !== "Enter" || event.isComposing || event.altKey) return false;
	if (!multiline) return !event.shiftKey;
	return (event.ctrlKey || event.metaKey) && !event.shiftKey;
}

/** Where to put the caret in the source after a click on its rendered text: just after the
 * clicked text, found by the characters before the click (Markdown marks change little else). */
export function sourceOffset(source: string, before: string, after: string): number {
	for (const length of [24, 12, 6, 3]) {
		const tail = before.slice(-length);
		if (tail.length < Math.min(length, before.length) || !tail) continue;
		const at = source.indexOf(tail);
		if (at >= 0 && source.indexOf(tail, at + 1) < 0) return at + tail.length;
	}
	for (const length of [12, 6, 3]) {
		const head = after.slice(0, length);
		if (!head) break;
		const at = source.indexOf(head);
		if (at >= 0 && source.indexOf(head, at + 1) < 0) return at;
	}
	return source.length;
}

function clickedText(doc: Document, event: MouseEvent): { before: string; after: string } | undefined {
	const withPosition = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
	let node: Node | undefined;
	let offset = 0;
	const position = withPosition.caretPositionFromPoint?.(event.clientX, event.clientY);
	if (position) {
		node = position.offsetNode;
		offset = position.offset;
	} else {
		const range = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
		if (range) {
			node = range.startContainer;
			offset = range.startOffset;
		}
	}
	if (node?.nodeType !== 3) return undefined;
	const text = node.textContent ?? "";
	return { before: text.slice(0, offset), after: text.slice(offset) };
}

/** Copy the rendered text's font so the source sits where the text was, without a jump. */
function matchFont(target: HTMLElement, rendered: HTMLElement) {
	const view = rendered.ownerDocument.defaultView;
	const sample = rendered.querySelector<HTMLElement>("p, li") ?? rendered;
	const style = view?.getComputedStyle?.(sample);
	if (!style) return;
	for (const property of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "color"] as const) target.style[property] = style[property];
}

export function liveText(ctx: PluginFrontendContext, doc: Document, options: LiveTextOptions): LiveField {
	const { key, signal } = options;
	const label = FIELD_LABELS[key];
	const multiline = key === "whyHappened" || key === "howToAvoid";
	let saved = options.value;
	let value = options.value;
	let editing = false;

	const element = el(doc, "div", `mt-live${options.plain ? " mt-live-plain" : ""}`);
	element.dataset.field = key;
	const rendered = el(doc, "div", `mt-live-view ${options.className ?? ""}`.trim());
	rendered.tabIndex = 0;
	rendered.setAttribute("role", "button");
	rendered.setAttribute("aria-label", `Edit ${label.toLowerCase()}`);
	const error = el(doc, "p", "mt-live-error");
	element.append(rendered, error);

	let markdown: { update(props: { text: string }): void } | undefined;
	const show = () => {
		const text = value.trim();
		rendered.classList.toggle("mt-live-empty", !text);
		element.classList.toggle("mt-live-unsaved", value !== saved);
		const shown = text || `Add ${label.toLowerCase()}`;
		if (options.plain || !text) {
			markdown = undefined;
			rendered.replaceChildren();
			rendered.textContent = shown;
			return;
		}
		if (markdown) markdown.update({ text });
		else {
			rendered.replaceChildren();
			markdown = ctx.ui.mountMarkdown(rendered, { text }, { signal });
		}
	};

	const finish = async (source: HTMLTextAreaElement | HTMLInputElement, keep: boolean) => {
		if (!editing) return;
		editing = false;
		const next = keep ? source.value.trim() : saved;
		const sourceHeight = source.getBoundingClientRect?.().height ?? 0;
		editScope?.abort();
		source.remove();
		rendered.hidden = false;
		// A press outside closes the source on pointer down; if the shorter text let the page
		// move up, the press would miss what it was aimed at (Save, say) by its release.
		if (pressedOutside && sourceHeight) {
			rendered.style.minHeight = `${sourceHeight}px`;
			const release = () => setTimeout(() => rendered.style.removeProperty("min-height"), 0);
			doc.addEventListener("pointerup", release, { once: true, signal });
		}
		element.classList.remove("mt-live-editing");
		if (keep && !next) {
			value = saved;
			error.textContent = `${label} can't be empty, so it was left as it was.`;
			show();
			return;
		}
		value = next;
		show();
		if (value === saved) return;
		const attempt = value;
		element.classList.add("mt-live-saving");
		try {
			await track(options.commit(key, attempt));
			if (signal.aborted) return;
			saved = attempt;
			error.textContent = "";
		} catch (failure) {
			if (signal.aborted) return;
			error.textContent = `Not saved: ${errorText(failure)} Click the text to try again.`;
		} finally {
			element.classList.remove("mt-live-saving");
			element.classList.toggle("mt-live-unsaved", value !== saved);
		}
	};

	let editScope: AbortController | undefined;
	let pressedOutside = false;
	signal.addEventListener("abort", () => editScope?.abort(), { once: true });
	const edit = (caret?: number) => {
		if (editing || signal.aborted) return;
		editing = true;
		pressedOutside = false;
		editScope = new AbortController();
		doc.addEventListener(
			"pointerdown",
			event => {
				if (!element.contains(event.target as Node)) pressedOutside = true;
			},
			{ capture: true, signal: editScope.signal },
		);
		error.textContent = "";
		// The concept is one line but may wrap, so it gets a textarea that grows like the notes.
		const area = multiline || key === "concept";
		const source: HTMLTextAreaElement | HTMLInputElement = area ? el(doc, "textarea", "mt-live-source") : el(doc, "input", "mt-live-source");
		source.value = value;
		source.maxLength = FIELD_LIMITS[key];
		source.setAttribute("aria-label", label);
		source.spellcheck = true;
		if (area) (source as HTMLTextAreaElement).rows = 1;
		if (options.suggestions?.length && !area) {
			const list = el(doc, "datalist");
			list.id = `mt-live-list-${++fieldCount}`;
			for (const suggestion of options.suggestions) {
				const option = el(doc, "option");
				option.value = suggestion;
				list.append(option);
			}
			element.append(list);
			source.setAttribute("list", list.id);
			source.addEventListener("blur", () => list.remove(), { once: true });
		}
		matchFont(source, rendered);
		const height = rendered.getBoundingClientRect?.().height ?? 0;
		rendered.hidden = true;
		element.classList.add("mt-live-editing");
		element.insertBefore(source, rendered);
		const grow = () => {
			if (!area) return;
			source.style.height = "auto";
			source.style.height = `${Math.max(source.scrollHeight, Math.round(height))}px`;
		};
		grow();
		source.addEventListener("input", grow, { signal });
		(source as HTMLElement).addEventListener(
			"keydown",
			event => {
				if (event.key === "Escape") {
					// Stop here so the host doesn't also close the view or dialog.
					event.preventDefault();
					event.stopPropagation();
					void finish(source, false);
					quiet = true;
					rendered.focus();
					quiet = false;
				} else if (isFinishKey(event, multiline)) {
					event.preventDefault();
					source.blur();
				}
			},
			{ signal },
		);
		source.addEventListener("blur", () => void finish(source, true), { once: true });
		source.focus();
		const at = Math.min(caret ?? source.value.length, source.value.length);
		source.setSelectionRange(at, at);
	};

	// A pointer press waits for its click, so dragging over the text still selects it.
	let pressed = false;
	/** Set while Escape hands focus back to the text, which must not reopen the source. */
	let quiet = false;
	rendered.addEventListener("pointerdown", () => (pressed = true), { signal });
	rendered.addEventListener("blur", () => (pressed = false), { signal });
	rendered.addEventListener(
		"click",
		event => {
			pressed = false;
			if ((event.target as Element | null)?.closest?.("a")) return;
			const selection = doc.getSelection?.();
			if (selection && !selection.isCollapsed && rendered.contains(selection.anchorNode)) return;
			const clicked = clickedText(doc, event);
			edit(clicked && !options.plain ? sourceOffset(value, clicked.before, clicked.after) : clicked ? clicked.before.length : undefined);
		},
		{ signal },
	);
	rendered.addEventListener(
		"focus",
		() => {
			if (!pressed && !quiet) edit();
		},
		{ signal },
	);
	rendered.addEventListener(
		"keydown",
		event => {
			if (event.key !== "Enter" && event.key !== " ") return;
			event.preventDefault();
			edit();
		},
		{ signal },
	);

	show();
	return {
		element,
		set(next) {
			if (editing || next === saved) return;
			saved = next;
			value = next;
			error.textContent = "";
			show();
		},
		edit: () => edit(),
	};
}

/** The cause as a chip that is also a menu: picking another cause saves it. */
export function liveCause(doc: Document, cause: Cause, commit: CommitField, signal: AbortSignal): HTMLElement {
	const wrap = el(doc, "span", "mt-live-cause");
	const select = el(doc, "select", "mt-chip mt-cause mt-cause-select");
	select.setAttribute("aria-label", "Cause");
	for (const option of CAUSES) {
		const item = el(doc, "option", undefined, option);
		item.value = option;
		select.append(item);
	}
	let saved = cause;
	const paint = (value: Cause) => {
		select.value = value;
		const group = CAUSE_GROUPS[value];
		if (group) {
			select.dataset.causeGroup = group;
			select.title = `${CAUSE_GROUP_HINTS[group]} Pick another cause to change it.`;
		}
	};
	paint(cause);
	const error = el(doc, "span", "mt-live-error");
	select.addEventListener(
		"change",
		async () => {
			const next = select.value as Cause;
			paint(next);
			try {
				await track(commit("cause", next));
				if (signal.aborted) return;
				saved = next;
				error.textContent = "";
			} catch (failure) {
				if (signal.aborted) return;
				paint(saved);
				error.textContent = `Not saved: ${errorText(failure)}`;
			}
		},
		{ signal },
	);
	const chip = el(doc, "span", "mt-cause-wrap");
	chip.append(select);
	wrap.append(chip, error);
	return wrap;
}

/** Editable entry fields for a card: concept, subject and cause chips, then the two notes. */
export function liveFields(
	ctx: PluginFrontendContext,
	doc: Document,
	fields: EntryFields,
	options: { subjects: readonly string[]; commit: CommitField; signal: AbortSignal },
): HTMLElement {
	const box = el(doc, "div", "mt-fields mt-fields-live");
	const text = (key: TextKey, className?: string) =>
		liveText(ctx, doc, {
			key,
			value: fields[key],
			className,
			commit: options.commit,
			signal: options.signal,
			...(key === "subject" ? { plain: true, suggestions: options.subjects } : {}),
		}).element;
	const meta = el(doc, "div", "mt-meta");
	meta.append(text("subject", "mt-chip"), liveCause(doc, fields.cause, options.commit, options.signal));
	box.append(text("concept", "mt-concept mt-text"), meta);
	for (const [key, name] of [
		["whyHappened", "why"],
		["howToAvoid", "avoid"],
	] as const) {
		const section = el(doc, "div", `mt-section mt-section-${name}`);
		section.append(el(doc, "div", "mt-field-label", FIELD_LABELS[key]), text(key, "mt-text"));
		box.append(section);
	}
	return box;
}
