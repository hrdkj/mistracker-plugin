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
	/** Open the source for editing, with the caret at the end or the whole text selected. */
	edit(selectAll?: boolean): void;
}

type TextKey = Exclude<keyof EntryFields, "cause">;

export interface LiveTextOptions {
	key: TextKey;
	value: string;
	/** Extra classes for the rendered text, so it keeps the look of where it sits. */
	className?: string;
	/** Plain text instead of Markdown (the subject). */
	plain?: boolean;
	/** Called when the source closes, with the value now shown and whether Enter finished it. */
	onDone?: (value: string, finished: boolean) => void;
	commit: CommitField;
	signal: AbortSignal;
}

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

type EditKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing">;

/** Enter finishes an edit and saves; Ctrl+Enter, Cmd+Enter or Shift+Enter adds a line in a note. */
export function isFinishKey(event: EditKeyEvent): boolean {
	return event.key === "Enter" && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

/** Ctrl+Enter or Cmd+Enter inserts a line in a note; browsers ignore Ctrl+Enter in a textarea on their own. */
export function isNewlineKey(event: EditKeyEvent, multiline: boolean): boolean {
	return multiline && event.key === "Enter" && !event.isComposing && !event.altKey && (event.ctrlKey || event.metaKey) && !event.shiftKey;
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

	const finish = async (source: HTMLTextAreaElement | HTMLInputElement, keep: boolean, finished = false) => {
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
			options.onDone?.(value, false);
			return;
		}
		value = next;
		show();
		options.onDone?.(value, keep && finished);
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
	let finishing = false;
	signal.addEventListener("abort", () => editScope?.abort(), { once: true });
	const edit = (caret?: number) => {
		if (editing || signal.aborted) return;
		editing = true;
		pressedOutside = false;
		finishing = false;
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
				} else if (isFinishKey(event)) {
					event.preventDefault();
					finishing = true;
					source.blur();
				} else if (isNewlineKey(event, multiline)) {
					event.preventDefault();
					if (!doc.execCommand?.("insertText", false, "\n")) {
						const start = source.selectionStart ?? source.value.length;
						const end = source.selectionEnd ?? source.value.length;
						source.setRangeText("\n", start, end, "end");
						grow();
					}
				} else if (!multiline && event.key === "Enter" && !event.isComposing) {
					event.preventDefault();
				}
			},
			{ signal },
		);
		source.addEventListener("blur", () => void finish(source, true, finishing), { once: true });
		source.focus();
		if (caret === -1) source.select();
		else {
			const at = Math.min(caret ?? source.value.length, source.value.length);
			source.setSelectionRange(at, at);
		}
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
		edit: selectAll => edit(selectAll ? -1 : undefined),
	};
}

/** Whether one of these chips has its menu open. Clicks in the menu land outside the row,
 * so the row pencil must not take them as a click elsewhere. */
let openMenus = 0;
export const isMenuOpen = () => openMenus > 0;

/** The host draws a plugin menu 14rem wide with its right edge under the anchor and doesn't
 * keep it on screen, so a chip near the left edge would push the menu past it. */
const MENU_WIDTH_REM = 14;
const MENU_EDGE_PX = 8;

const CHEVRON =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

/** A chip that opens the app's own menu, so the choices look and scroll like the rest of the app. */
function menuChip(
	ctx: PluginFrontendContext,
	doc: Document,
	options: { className: string; label: string; items: () => { key: string; label: string; onSelect: () => void }[]; signal: AbortSignal },
) {
	const chip = el(doc, "button", `mt-chip mt-menu-chip ${options.className}`);
	chip.type = "button";
	chip.setAttribute("aria-haspopup", "menu");
	const text = el(doc, "span", "mt-menu-chip-text");
	const icon = el(doc, "span", "mt-menu-chip-icon");
	icon.innerHTML = CHEVRON;
	// An invisible point inside the chip that the menu hangs from; it moves right only as far
	// as the menu needs to stay on screen.
	const anchor = el(doc, "span", "mt-menu-anchor");
	anchor.setAttribute("aria-hidden", "true");
	chip.append(text, icon, anchor);
	const placeAnchor = () => {
		const rect = chip.getBoundingClientRect();
		const rem = Number.parseFloat(doc.defaultView?.getComputedStyle(doc.documentElement).fontSize ?? "") || 16;
		const needed = MENU_WIDTH_REM * rem + MENU_EDGE_PX;
		anchor.style.left = `${Math.max(rect.width, needed - rect.left)}px`;
	};
	let open = false;
	/** Whether the menu was open when the chip was pressed. The host closes it on that press,
	 * before the chip's click, which must then not open it again. */
	let pressedOpen = false;
	chip.addEventListener("pointerdown", () => (pressedOpen = open), { signal: options.signal });
	let menu: { dispose(): void } | undefined;
	let scrollWatch: AbortController | undefined;
	const closed = () => {
		scrollWatch?.abort();
		if (!open) return;
		open = false;
		openMenus--;
		chip.setAttribute("aria-expanded", "false");
	};
	chip.addEventListener(
		"click",
		() => {
			const wasOpen = open;
			const closedByPress = pressedOpen && !wasOpen;
			pressedOpen = false;
			if (closedByPress) return;
			if (!wasOpen) {
				placeAnchor();
				open = true;
				openMenus++;
				chip.setAttribute("aria-expanded", "true");
			}
			// Opening again on the same chip closes the menu (and calls onClose).
			menu = ctx.ui.openMenu(
				anchor,
				{
					label: options.label,
					items: options.items().map(item => ({
						...item,
						onSelect: () => {
							closed();
							item.onSelect();
						},
					})),
					onClose: closed,
				},
				{ signal: options.signal },
			);
			if (wasOpen) {
				closed();
				return;
			}
			// The menu stays where it opened; once the page scrolls it would float away from the chip.
			scrollWatch = new AbortController();
			doc.addEventListener(
				"scroll",
				event => {
					if ((event.target as Element | null)?.closest?.("[role='menu']")) return;
					menu?.dispose();
					closed();
				},
				{ capture: true, passive: true, signal: scrollWatch.signal },
			);
		},
		{ signal: options.signal },
	);
	options.signal.addEventListener("abort", closed, { once: true });
	return { chip, text };
}

/** Saves a chip's choice; on failure shows why and puts the old choice back. */
async function saveChoice<K extends "cause" | "subject">(
	commit: CommitField,
	key: K,
	value: EntryFields[K],
	error: HTMLElement,
	signal: AbortSignal,
): Promise<boolean> {
	try {
		await track(commit(key, value));
		if (!signal.aborted) error.textContent = "";
		return true;
	} catch (failure) {
		if (!signal.aborted) error.textContent = `Not saved: ${errorText(failure)}`;
		return false;
	}
}

/** The cause as a chip that opens a menu of causes; picking one saves it. */
export function liveCause(ctx: PluginFrontendContext, doc: Document, cause: Cause, commit: CommitField, signal: AbortSignal): HTMLElement {
	const wrap = el(doc, "span", "mt-live-choice mt-live-cause");
	const error = el(doc, "span", "mt-live-error");
	let current = cause;
	const { chip, text } = menuChip(ctx, doc, {
		className: "mt-cause",
		label: "Cause",
		signal,
		items: () =>
			CAUSES.map(option => ({
				key: option,
				label: option === current ? `✓ ${option}` : `\u2003${option}`,
				onSelect: () => void pick(option),
			})),
	});
	const paint = (value: Cause) => {
		text.textContent = value;
		const group = CAUSE_GROUPS[value];
		if (group) chip.dataset.causeGroup = group;
		chip.title = `${group ? `${CAUSE_GROUP_HINTS[group]} ` : ""}Click to change the cause.`;
		chip.setAttribute("aria-label", `Cause: ${value}. Change`);
	};
	const pick = async (next: Cause) => {
		if (next === current) return;
		const before = current;
		current = next;
		paint(next);
		if (await saveChoice(commit, "cause", next, error, signal)) return;
		current = before;
		paint(before);
	};
	paint(cause);
	wrap.append(chip, error);
	return wrap;
}

/** The subject as a chip that opens a menu of your subjects, plus "New subject…" to type one. */
export function liveSubject(
	ctx: PluginFrontendContext,
	doc: Document,
	subject: string,
	subjects: readonly string[],
	commit: CommitField,
	signal: AbortSignal,
	onFinish?: () => void,
): HTMLElement {
	const wrap = el(doc, "span", "mt-live-choice mt-live-subject");
	const error = el(doc, "span", "mt-live-error");
	let current = subject;
	const typed = liveText(ctx, doc, {
		key: "subject",
		value: subject,
		className: "mt-chip",
		plain: true,
		commit: async (key, value) => {
			await commit(key, value);
			current = value as string;
		},
		onDone: (value, finished) => {
			text.textContent = value;
			typed.element.hidden = true;
			chip.hidden = false;
			chip.focus();
			if (finished) onFinish?.();
		},
		signal,
	});
	typed.element.hidden = true;
	const { chip, text } = menuChip(ctx, doc, {
		className: "",
		label: "Subject",
		signal,
		items: () => [
			...[...new Set([current, ...subjects])]
				.sort((a, b) => a.localeCompare(b))
				.map(option => ({ key: `s:${option}`, label: option === current ? `✓ ${option}` : `\u2003${option}`, onSelect: () => void pick(option) })),
			{
				key: "new",
				label: "＋ New subject…",
				onSelect: () => {
					chip.hidden = true;
					typed.element.hidden = false;
					typed.edit(true);
				},
			},
		],
	});
	text.textContent = subject;
	chip.title = "Click to move this mistake to another subject.";
	chip.setAttribute("aria-label", `Subject: ${subject}. Change`);
	const pick = async (next: string) => {
		if (next === current) return;
		const before = current;
		current = next;
		text.textContent = next;
		typed.set(next);
		if (await saveChoice(commit, "subject", next, error, signal)) return;
		current = before;
		text.textContent = before;
		typed.set(before);
	};
	wrap.append(chip, typed.element, error);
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
	const text = (key: Exclude<TextKey, "subject">, className?: string) =>
		liveText(ctx, doc, { key, value: fields[key], className, commit: options.commit, signal: options.signal }).element;
	const meta = el(doc, "div", "mt-meta");
	meta.append(
		liveSubject(ctx, doc, fields.subject, options.subjects, options.commit, options.signal),
		liveCause(ctx, doc, fields.cause, options.commit, options.signal),
	);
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
