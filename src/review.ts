/** Library section for entries waiting on the learner: imported drafts (Save, Edit,
 * Dismiss) and suggested rewrites of saved entries (Accept, Edit, Keep current). */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { pickFields, type Entry, type EntryFields, type EntryOperation, type OperationInput } from "./contract.ts";
import { createEntryForm, el, renderFields } from "./form.ts";
import { button, call, childScope, errorText, formatDate, plural, reconcileChildren } from "./ui-common.ts";

export interface ReviewOptions {
	review: Entry[];
	subjects: string[];
	/** Imported drafts dismissed while the library is open; shown with Undo. */
	dismissed: Map<string, Entry>;
	/** The library view's signal; edit dialogs outlive a single render. */
	viewSignal: AbortSignal;
	/** Reload the library after a change. */
	reload: () => void;
	/** Wrap a backend mutation so refresh notifications wait until local undo state updates. */
	runAction?: <T>(work: () => Promise<T>) => Promise<T>;
	/** Whether the section starts expanded. */
	open: boolean;
	/** Called when the learner expands or collapses the section. */
	onToggle: (open: boolean) => void;
}

export interface ReviewSection {
	update(options: ReviewOptions): HTMLElement | undefined;
}

let sectionCount = 0;

const rewriteFields = (entry: Entry): EntryFields => ({
	...pickFields(entry),
	...(entry.rewrite ? { concept: entry.rewrite.concept, whyHappened: entry.rewrite.whyHappened, howToAvoid: entry.rewrite.howToAvoid } : {}),
});

interface RenderedReviewItem {
	entry: Entry;
	dismissed: boolean;
	element: HTMLElement;
	scope: AbortController;
}

export function createReviewSection(ctx: PluginFrontendContext, doc: Document, signal: AbortSignal, initial: ReviewOptions): ReviewSection {
	let currentOptions = initial;
	let currentItems: Entry[] = [];
	let open = initial.open;
	let bodyScope: AbortController | undefined;
	const renderedItems = new Map<string, RenderedReviewItem>();

	const section = el(doc, "section", "mt-review");
	const bodyId = `mt-review-body-${++sectionCount}`;
	const toggle = el(doc, "button", "mt-review-toggle");
	toggle.type = "button";
	toggle.setAttribute("aria-controls", bodyId);
	const title = el(doc, "span", "mt-review-title");
	toggle.append(el(doc, "span", "mt-review-chevron"), title, el(doc, "span", "mt-muted mt-review-hint", "Save, edit or dismiss imported drafts"));
	const body = el(doc, "div", "mt-review-body");
	body.id = bodyId;
	const heading = el(doc, "h2", "mt-review-heading");
	heading.append(toggle);
	section.append(heading, body);

	const clearBody = () => {
		if (!bodyScope && !renderedItems.size && !body.childNodes.length) return;
		bodyScope?.abort();
		bodyScope = undefined;
		renderedItems.clear();
		body.replaceChildren();
	};
	signal.addEventListener("abort", clearBody, { once: true });

	const isDismissed = (entry: Entry) => currentOptions.dismissed.has(entry.id) && entry.status === "dismissed";
	const runMutation = <T>(work: () => Promise<T>) => (currentOptions.runAction ? currentOptions.runAction(work) : work());

	/** Edit in a dialog, so progress refreshes of the library do not reset what is typed. */
	const openEditor = (entry: Entry, isRewrite: boolean) => {
		const handle = ctx.ui.openDialog(
			{
				title: isRewrite ? "Edit rewrite" : "Edit imported mistake",
				content: (dialogBody, dialogSignal) => {
					const box = el(doc, "div", "mt-root mt-dialog");
					box.append(el(doc, "h2", "mt-dialog-title", isRewrite ? "Edit rewrite" : "Edit imported mistake"));
					const form = createEntryForm(doc, isRewrite ? rewriteFields(entry) : pickFields(entry), currentOptions.subjects);
					const error = el(doc, "p", "mt-error");
					const actions = el(doc, "div", "mt-actions");
					box.append(form.element, error, actions);
					dialogBody.append(box);
					button(ctx, actions, dialogSignal, {
						label: "Save",
						onClick: async () => {
							try {
								await runMutation(async () => {
									await call(ctx, isRewrite ? "accept-rewrite" : "save-proposal", { id: entry.id, edits: form.read() });
									handle.dispose();
									currentOptions.reload();
								});
							} catch (failure) {
								error.textContent = errorText(failure);
							}
						},
					});
					button(ctx, actions, dialogSignal, { label: "Cancel", variant: "ghost", onClick: () => handle.dispose() });
					form.focus();
					return () => box.remove();
				},
			},
			{ signal: currentOptions.viewSignal },
		);
	};

	const renderItem = (getEntry: () => Entry, itemSignal: AbortSignal): HTMLElement => {
		const entry = getEntry();
		const markdown = (container: HTMLElement, text: string) => {
			ctx.ui.mountMarkdown(container, { text }, { signal: itemSignal });
		};
		const card = el(doc, "div", "mt-card mt-review-item");
		const error = el(doc, "p", "mt-error");
		const run = async <K extends EntryOperation>(operation: K, input: OperationInput<K>, after?: (entry: Entry) => void) => {
			error.textContent = "";
			try {
				await runMutation(async () => {
					const result = await call(ctx, operation, input);
					after?.(result.entry);
					currentOptions.reload();
				});
			} catch (failure) {
				error.textContent = errorText(failure);
			}
		};

		if (isDismissed(entry)) {
			card.classList.add("mt-card-compact");
			const line = el(doc, "div", "mt-status-line");
			const concept = el(doc, "span", "mt-muted mt-inline-md");
			markdown(concept, entry.concept);
			line.append(el(doc, "span", "mt-status", "Dismissed"), el(doc, "span", "mt-muted", " · "), concept);
			button(ctx, line, itemSignal, {
				label: "Undo",
				variant: "link",
				onClick: () => run("restore-entry", { id: getEntry().id }, () => currentOptions.dismissed.delete(getEntry().id)),
			});
			card.append(line, error);
			return card;
		}

		const isRewrite = entry.status === "saved" && !!entry.rewrite;
		const head = el(doc, "div", "mt-review-head");
		const source = entry.sessionTitle ? ` from “${entry.sessionTitle}”` : "";
		head.append(el(doc, "span", "mt-card-title", isRewrite ? "Suggested rewrite" : `Imported${source}`));
		const date = formatDate(entry.createdAt);
		if (date && !isRewrite) head.append(el(doc, "span", "mt-muted", date));
		if (entry.chatId) button(ctx, head, itemSignal, { label: "Open session", variant: "link", onClick: () => ctx.app.openSession(getEntry().chatId) });
		card.append(head);

		if (isRewrite) {
			const compare = el(doc, "div", "mt-compare");
			for (const [label, fields] of [
				["Current", pickFields(entry)],
				["Suggested", rewriteFields(entry)],
			] as const) {
				const column = el(doc, "div", "mt-compare-column");
				column.append(el(doc, "div", "mt-field-label", label), renderFields(doc, fields, markdown));
				compare.append(column);
			}
			card.append(compare);
		} else {
			card.append(renderFields(doc, entry, markdown));
			if (entry.problemStatement.trim()) {
				const problem = el(doc, "details", "mt-review-problem");
				const problemBody = el(doc, "div", "mt-problem");
				problem.append(el(doc, "summary", "mt-rules-summary", "Problem"), problemBody);
				markdown(problemBody, entry.problemStatement);
				card.append(problem);
			}
		}
		card.append(error);
		const actions = el(doc, "div", "mt-actions");
		card.append(actions);
		const edit = () => openEditor(getEntry(), isRewrite);
		if (isRewrite) {
			button(ctx, actions, itemSignal, { label: "Accept", onClick: () => run("accept-rewrite", { id: getEntry().id }) });
			button(ctx, actions, itemSignal, { label: "Edit", variant: "outline", onClick: edit });
			button(ctx, actions, itemSignal, { label: "Keep current", variant: "ghost", onClick: () => run("dismiss-rewrite", { id: getEntry().id }) });
		} else {
			button(ctx, actions, itemSignal, { label: "Save", onClick: () => run("save-proposal", { id: getEntry().id }) });
			button(ctx, actions, itemSignal, { label: "Edit", variant: "outline", onClick: edit });
			button(ctx, actions, itemSignal, {
				label: "Dismiss",
				variant: "ghost",
				onClick: () => run("dismiss-proposal", { id: getEntry().id }, dismissed => currentOptions.dismissed.set(dismissed.id, dismissed)),
			});
		}
		return card;
	};

	const syncBody = () => {
		if (!open) {
			clearBody();
			return;
		}
		if (!bodyScope) bodyScope = childScope(signal);
		const usedIds = new Set<string>();
		const desired: HTMLElement[] = [];
		for (const entry of currentItems) {
			usedIds.add(entry.id);
			const dismissed = isDismissed(entry);
			const existing = renderedItems.get(entry.id);
			if (
				existing &&
				existing.dismissed === dismissed &&
				existing.entry.updatedAt === entry.updatedAt &&
				existing.entry.status === entry.status &&
				existing.entry.rewrite?.createdAt === entry.rewrite?.createdAt
			) {
				existing.entry = entry;
				desired.push(existing.element);
				continue;
			}
			if (existing) {
				existing.scope.abort();
				existing.element.remove();
			}
			const itemScope = childScope(bodyScope.signal);
			const item: RenderedReviewItem = { entry, dismissed, scope: itemScope, element: null! };
			item.element = renderItem(() => item.entry, itemScope.signal);
			renderedItems.set(entry.id, item);
			desired.push(item.element);
		}
		for (const [id, item] of renderedItems) {
			if (usedIds.has(id)) continue;
			item.scope.abort();
			item.element.remove();
			renderedItems.delete(id);
		}
		reconcileChildren(body, desired);
	};

	const setOpen = (nextOpen: boolean) => {
		open = nextOpen;
		toggle.setAttribute("aria-expanded", String(open));
		section.classList.toggle("mt-review-open", open);
		body.hidden = !open;
		// Render review items only while expanded so folded drafts stay inert until opened.
		syncBody();
	};

	toggle.addEventListener(
		"click",
		() => {
			setOpen(!open);
			currentOptions.onToggle(open);
		},
		{ signal },
	);

	return {
		update(nextOptions: ReviewOptions): HTMLElement | undefined {
			currentOptions = nextOptions;
			currentItems = [
				...nextOptions.review,
				...[...nextOptions.dismissed.values()].filter(entry => !nextOptions.review.some(item => item.id === entry.id)),
			].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			if (!currentItems.length) {
				clearBody();
				return undefined;
			}
			const waiting = nextOptions.review.length;
			title.textContent = waiting ? `To review (${waiting})` : "To review";
			setOpen(nextOptions.open);
			return section;
		},
	};
}

export function renderReview(ctx: PluginFrontendContext, doc: Document, signal: AbortSignal, options: ReviewOptions): HTMLElement | undefined {
	return createReviewSection(ctx, doc, signal, options).update(options);
}

export function outdatedText(count: number): string {
	return `${plural(count, "saved entry was", "saved entries were")} written with older writing rules or a different writing style. Mistracker can suggest a rewrite for each, one model request per entry; you review every change before it applies.`;
}
