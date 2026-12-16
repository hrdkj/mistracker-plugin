/** Library section for entries waiting on the learner: imported drafts (Save, Edit,
 * Dismiss) and suggested rewrites of saved entries (Accept, Edit, Keep current). */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { pickFields, type Entry, type EntryFields, type EntryOperation, type OperationInput } from "./contract.ts";
import { createEntryForm, el, renderFields } from "./form.ts";
import { button, call, errorText, formatDate, plural } from "./ui-common.ts";

export interface ReviewOptions {
	review: Entry[];
	subjects: string[];
	/** Imported drafts dismissed while the library is open; shown with Undo. */
	dismissed: Map<string, Entry>;
	/** The library view's signal; edit dialogs outlive a single render. */
	viewSignal: AbortSignal;
	/** Reload the library after a change. */
	reload: () => void;
	/** Whether the section starts expanded. */
	open: boolean;
	/** Called when the learner expands or collapses the section. */
	onToggle: (open: boolean) => void;
}

let sectionCount = 0;

const rewriteFields = (entry: Entry): EntryFields => ({
	...pickFields(entry),
	...(entry.rewrite ? { concept: entry.rewrite.concept, whyHappened: entry.rewrite.whyHappened, howToAvoid: entry.rewrite.howToAvoid } : {}),
});

export function renderReview(ctx: PluginFrontendContext, doc: Document, signal: AbortSignal, options: ReviewOptions): HTMLElement | undefined {
	const items = [...options.review, ...[...options.dismissed.values()].filter(entry => !options.review.some(item => item.id === entry.id))].sort((a, b) =>
		b.createdAt.localeCompare(a.createdAt),
	);
	if (!items.length) return undefined;
	const section = el(doc, "section", "mt-review");
	const waiting = options.review.length;
	const bodyId = `mt-review-body-${++sectionCount}`;
	const toggle = el(doc, "button", "mt-review-toggle");
	toggle.type = "button";
	toggle.setAttribute("aria-controls", bodyId);
	toggle.append(
		el(doc, "span", "mt-review-chevron"),
		el(doc, "span", "mt-review-title", waiting ? `To review (${waiting})` : "To review"),
		el(doc, "span", "mt-muted mt-review-hint", "Save, edit or dismiss imported drafts"),
	);
	const body = el(doc, "div", "mt-review-body");
	body.id = bodyId;
	const setOpen = (open: boolean) => {
		toggle.setAttribute("aria-expanded", String(open));
		section.classList.toggle("mt-review-open", open);
		body.hidden = !open;
	};
	setOpen(options.open);
	toggle.addEventListener(
		"click",
		() => {
			const open = body.hidden;
			setOpen(open);
			options.onToggle(open);
		},
		{ signal },
	);
	const heading = el(doc, "h2", "mt-review-heading");
	heading.append(toggle);
	section.append(heading, body);
	const markdown = (container: HTMLElement, text: string) => {
		ctx.ui.mountMarkdown(container, { text }, { signal });
	};

	/** Edit in a dialog, so progress refreshes of the library do not reset what is typed. */
	const openEditor = (entry: Entry, isRewrite: boolean) => {
		const handle = ctx.ui.openDialog(
			{
				title: isRewrite ? "Edit rewrite" : "Edit imported mistake",
				content: (body, dialogSignal) => {
					const box = el(doc, "div", "mt-root mt-dialog");
					box.append(el(doc, "h2", "mt-dialog-title", isRewrite ? "Edit rewrite" : "Edit imported mistake"));
					const form = createEntryForm(doc, isRewrite ? rewriteFields(entry) : pickFields(entry), options.subjects);
					const error = el(doc, "p", "mt-error");
					const actions = el(doc, "div", "mt-actions");
					box.append(form.element, error, actions);
					body.append(box);
					button(ctx, actions, dialogSignal, {
						label: "Save",
						onClick: async () => {
							try {
								await call(ctx, isRewrite ? "accept-rewrite" : "save-proposal", { id: entry.id, edits: form.read() });
								handle.dispose();
								options.reload();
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
			{ signal: options.viewSignal },
		);
	};

	const renderItem = (entry: Entry): HTMLElement => {
		const card = el(doc, "div", "mt-card mt-review-item");
		const error = el(doc, "p", "mt-error");
		const run = async <K extends EntryOperation>(operation: K, input: OperationInput<K>, after?: (entry: Entry) => void) => {
			try {
				const result = await call(ctx, operation, input);
				after?.(result.entry);
				options.reload();
			} catch (failure) {
				error.textContent = errorText(failure);
			}
		};

		if (options.dismissed.has(entry.id) && entry.status === "dismissed") {
			card.classList.add("mt-card-compact");
			const line = el(doc, "div", "mt-status-line");
			const concept = el(doc, "span", "mt-muted mt-inline-md");
			markdown(concept, entry.concept);
			line.append(el(doc, "span", "mt-status", "Dismissed"), el(doc, "span", "mt-muted", " · "), concept);
			button(ctx, line, signal, {
				label: "Undo",
				variant: "link",
				onClick: () => run("restore-entry", { id: entry.id }, () => options.dismissed.delete(entry.id)),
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
		if (entry.chatId) button(ctx, head, signal, { label: "Open session", variant: "link", onClick: () => ctx.app.openSession(entry.chatId) });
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
				const body = el(doc, "div", "mt-problem");
				problem.append(el(doc, "summary", "mt-rules-summary", "Problem"), body);
				markdown(body, entry.problemStatement);
				card.append(problem);
			}
		}
		card.append(error);
		const actions = el(doc, "div", "mt-actions");
		card.append(actions);
		const edit = () => openEditor(entry, isRewrite);
		if (isRewrite) {
			button(ctx, actions, signal, { label: "Accept", onClick: () => run("accept-rewrite", { id: entry.id }) });
			button(ctx, actions, signal, { label: "Edit", variant: "outline", onClick: edit });
			button(ctx, actions, signal, { label: "Keep current", variant: "ghost", onClick: () => run("dismiss-rewrite", { id: entry.id }) });
		} else {
			button(ctx, actions, signal, { label: "Save", onClick: () => run("save-proposal", { id: entry.id }) });
			button(ctx, actions, signal, { label: "Edit", variant: "outline", onClick: edit });
			button(ctx, actions, signal, {
				label: "Dismiss",
				variant: "ghost",
				onClick: () => run("dismiss-proposal", { id: entry.id }, dismissed => options.dismissed.set(dismissed.id, dismissed)),
			});
		}
		return card;
	};

	for (const entry of items) body.append(renderItem(entry));
	return section;
}

export function outdatedText(count: number): string {
	return `${plural(count, "saved entry was", "saved entries were")} written with older writing rules or a different writing style. Mistracker can suggest a rewrite for each, one model request per entry; you review every change before it applies.`;
}
