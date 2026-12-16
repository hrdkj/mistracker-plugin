/** Library view: saved entries grouped by subject, with in-place Undo for deletions. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { FIELD_LIMITS, pickFields, type Entry, type OperationOutput } from "./contract.ts";
import { causeChip, createEntryForm, el } from "./form.ts";
import { mountJobLine } from "./job-line.ts";
import { hasNewReviewItems, readReviewOpen, writeReviewOpen } from "./review-fold.ts";
import { outdatedText, renderReview } from "./review.ts";
import { entryMatches, searchTerms } from "./search.ts";
import { button, call, childScope, errorText, plural, subscribeRefresh } from "./ui-common.ts";

const svg = (paths: string) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON_OPEN = svg('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');
const ICON_EDIT = svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>');
const ICON_DELETE = svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>');

/** Matches the max-height of `.mt-clamp.mt-clamped` in styles.css (about 6 lines). */
const PROBLEM_CLAMP_PX = 150;

type LibraryData = OperationOutput<"list-entries">;

/** What render() put on screen, so the search filter can show and hide it without re-rendering. */
interface RenderedLibrary {
	groups: { subject: string; element: HTMLDetailsElement; count: HTMLElement; rows: { entry: Entry; element: HTMLTableRowElement }[] }[];
	noMatch: HTMLElement;
}

export function mountLibrary(ctx: PluginFrontendContext, container: HTMLElement, viewSignal: AbortSignal): () => void {
	const doc = container.ownerDocument;
	const root = el(doc, "div", "mt-root mt-library");
	const heading = el(doc, "div", "mt-library-header");
	const count = el(doc, "span", "mt-muted");
	const search = el(doc, "input", "mt-input mt-search");
	search.type = "search";
	search.placeholder = "Search mistakes";
	search.setAttribute("aria-label", "Search mistakes");
	heading.append(el(doc, "h1", "mt-library-title", "Mistakes"), count, search);
	const jobArea = el(doc, "div", "mt-job-area");
	const reviewArea = el(doc, "div");
	const content = el(doc, "div");
	root.append(heading, jobArea, reviewArea, content);
	container.append(root);
	/** Imported drafts dismissed while this view is open, shown with Undo. */
	const dismissedDrafts = new Map<string, Entry>();
	let jobRunning = false;
	const storage = (() => {
		try {
			return doc.defaultView?.localStorage;
		} catch {
			return undefined;
		}
	})();
	let reviewOpen = readReviewOpen(storage);
	/** Review item ids when an import or rewrite job started; new drafts after it open the section. */
	let reviewBeforeJob: Set<string> | undefined;
	/** The job ended; the next load is the last one that may auto-open for it. */
	let jobEnded = false;
	const jobLine = mountJobLine(ctx, jobArea, viewSignal, {
		kinds: ["import", "rewrite"],
		showLast: false,
		onJob: job => {
			const running = !!job?.running;
			if (running === jobRunning) return;
			jobRunning = running;
			if (running) reviewBeforeJob = new Set(data?.review.map(entry => entry.id) ?? []);
			else if (reviewBeforeJob) jobEnded = true;
			render();
		},
	});
	const closedSubjects = new Set<string>();
	let rendered: RenderedLibrary | undefined;
	let data: LibraryData | undefined;
	let message = "";
	/** Error from the last delete or undo; kept across the reload that follows it. */
	let actionError = "";
	let scope = childScope(viewSignal);

	const openEditor = (entry: Entry) => {
		const handle = ctx.ui.openDialog(
			{
				title: `Edit ${entry.concept}`,
				content: (body, signal) => {
					const box = el(doc, "div", "mt-root mt-dialog");
					box.append(el(doc, "h2", "mt-dialog-title", "Edit mistake"));
					const form = createEntryForm(doc, pickFields(entry), data?.subjects ?? []);
					const error = el(doc, "p", "mt-error");
					const actions = el(doc, "div", "mt-actions");
					box.append(form.element, error, actions);
					body.append(box);
					button(ctx, actions, signal, {
						label: "Save",
						onClick: async () => {
							try {
								await call(ctx, "update-entry", { id: entry.id, edits: form.read() });
								handle.dispose();
								void load();
							} catch (failure) {
								error.textContent = errorText(failure);
							}
						},
					});
					button(ctx, actions, signal, { label: "Cancel", variant: "ghost", onClick: () => handle.dispose() });
					form.focus();
					return () => box.remove();
				},
			},
			{ signal: viewSignal },
		);
	};

	/** Rename a subject; typing an existing subject's name merges the two groups. */
	const openRenameSubject = (subject: string) => {
		const handle = ctx.ui.openDialog(
			{
				title: `Rename ${subject}`,
				content: (body, signal) => {
					const box = el(doc, "div", "mt-root mt-dialog");
					box.append(el(doc, "h2", "mt-dialog-title", "Rename subject"));
					const others = (data?.subjects ?? []).filter(name => name !== subject);
					const listId = `mt-rename-${Math.random().toString(36).slice(2)}`;
					const datalist = el(doc, "datalist");
					datalist.id = listId;
					for (const name of others) {
						const option = el(doc, "option");
						option.value = name;
						datalist.append(option);
					}
					const input = el(doc, "input", "mt-input");
					input.value = subject;
					input.maxLength = FIELD_LIMITS.subject;
					input.setAttribute("list", listId);
					const label = el(doc, "label", "mt-field");
					label.append(el(doc, "span", "mt-field-label", "New name"), input);
					const hint = el(doc, "p", "mt-muted mt-hint");
					const updateHint = () => {
						const target = input.value.trim();
						hint.textContent =
							target !== subject && others.includes(target)
								? `Merges every entry in ${subject} into ${target}.`
								: others.length
									? "Pick an existing subject to merge into it."
									: "";
					};
					input.addEventListener("input", updateHint, { signal });
					updateHint();
					const error = el(doc, "p", "mt-error");
					const actions = el(doc, "div", "mt-actions");
					box.append(label, datalist, hint, error, actions);
					body.append(box);
					const submit = async () => {
						try {
							await call(ctx, "rename-subject", { from: subject, to: input.value });
							const target = input.value.trim();
							if (closedSubjects.delete(subject)) closedSubjects.add(target);
							handle.dispose();
							void load();
						} catch (failure) {
							error.textContent = errorText(failure);
						}
					};
					input.addEventListener(
						"keydown",
						event => {
							if (event.key === "Enter") void submit();
						},
						{ signal },
					);
					button(ctx, actions, signal, { label: "Rename", onClick: submit });
					button(ctx, actions, signal, { label: "Cancel", variant: "ghost", onClick: () => handle.dispose() });
					input.focus();
					input.select();
					return () => box.remove();
				},
			},
			{ signal: viewSignal },
		);
	};

	/** Entries deleted while this view is open; shown in place as an Undo row until the view closes. */
	const recentlyDeleted = new Map<string, Entry>();

	const deleteEntry = async (entry: Entry) => {
		try {
			const result = await call(ctx, "delete-entry", { id: entry.id });
			recentlyDeleted.set(entry.id, result.entry);
			actionError = "";
		} catch (failure) {
			actionError = errorText(failure);
		}
		void load();
	};

	const restoreEntry = async (entry: Entry) => {
		try {
			await call(ctx, "restore-entry", { id: entry.id });
			recentlyDeleted.delete(entry.id);
			actionError = "";
		} catch (failure) {
			actionError = errorText(failure);
		}
		void load();
	};

	/** Long problems are clipped to ~6 lines with a fade and a Show more / Show less toggle. */
	const mountClampedProblem = (parent: HTMLElement, text: string, signal: AbortSignal) => {
		const clamp = el(doc, "div", "mt-clamp");
		const markdown = el(doc, "div", "mt-problem");
		clamp.append(markdown);
		const toggle = el(doc, "button", "mt-toggle", "Show more");
		toggle.type = "button";
		toggle.hidden = true;
		toggle.setAttribute("aria-expanded", "false");
		parent.append(clamp, toggle);
		let expanded = false;
		const update = () => {
			const overflowing = markdown.scrollHeight > PROBLEM_CLAMP_PX + 8;
			toggle.hidden = !overflowing;
			clamp.classList.toggle("mt-clamped", overflowing && !expanded);
		};
		toggle.addEventListener(
			"click",
			() => {
				expanded = !expanded;
				toggle.textContent = expanded ? "Show less" : "Show more";
				toggle.setAttribute("aria-expanded", String(expanded));
				update();
			},
			{ signal },
		);
		// Markdown, math and diagrams render asynchronously, so re-measure on every size change.
		const view = doc.defaultView;
		if (view?.ResizeObserver) {
			const observer = new view.ResizeObserver(update);
			observer.observe(markdown);
			signal.addEventListener("abort", () => observer.disconnect(), { once: true });
		}
		ctx.ui.mountMarkdown(markdown, { text }, { signal });
		update();
	};

	const COLUMNS = ["Concept", "Problem", "Why it happened", "How to avoid", ""] as const;

	const cell = (label: string, className: string) => {
		const td = el(doc, "td", className);
		td.dataset.label = label;
		return td;
	};

	const renderDeletedRow = (entry: Entry, signal: AbortSignal) => {
		const row = el(doc, "tr", "mt-row mt-row-deleted");
		const td = cell("", "mt-col-deleted");
		td.colSpan = COLUMNS.length;
		const line = el(doc, "div", "mt-status-line");
		const concept = el(doc, "span", "mt-muted mt-inline-md");
		line.append(el(doc, "span", "mt-status", "Deleted"), el(doc, "span", "mt-muted", " · "), concept);
		ctx.ui.mountMarkdown(concept, { text: entry.concept }, { signal });
		button(ctx, line, signal, { label: "Undo", variant: "link", onClick: () => restoreEntry(entry) });
		td.append(line);
		row.append(td);
		return row;
	};

	const renderRow = (entry: Entry, signal: AbortSignal) => {
		if (entry.status === "deleted") return renderDeletedRow(entry, signal);
		const row = el(doc, "tr", "mt-row");
		const concept = cell("Concept", "mt-col-concept");
		const conceptText = el(doc, "div", "mt-concept");
		concept.append(conceptText, causeChip(doc, entry.cause));
		ctx.ui.mountMarkdown(conceptText, { text: entry.concept }, { signal });
		const problem = cell("Problem", "mt-col-problem");
		if (entry.problemStatement) mountClampedProblem(problem, entry.problemStatement, signal);
		else problem.append(el(doc, "span", "mt-muted", "—"));
		const markdownCell = (label: string, className: string, text: string) => {
			const td = cell(label, className);
			const box = el(doc, "div", "mt-text");
			td.append(box);
			ctx.ui.mountMarkdown(box, { text }, { signal });
			return td;
		};
		const why = markdownCell("Why it happened", "mt-col-why", entry.whyHappened);
		const avoid = markdownCell("How to avoid", "mt-col-avoid", entry.howToAvoid);
		const actions = cell("", "mt-col-actions");
		const icons = el(doc, "div", "mt-icon-actions");
		actions.append(icons);
		if (entry.chatId)
			button(ctx, icons, signal, {
				label: "Open session",
				icon: ICON_OPEN,
				iconOnly: true,
				size: "icon-sm",
				variant: "ghost",
				title: entry.sessionTitle ? `Open “${entry.sessionTitle}”` : "Open session",
				onClick: () => ctx.app.openSession(entry.chatId),
			});
		button(ctx, icons, signal, {
			label: "Edit",
			icon: ICON_EDIT,
			iconOnly: true,
			size: "icon-sm",
			variant: "ghost",
			title: "Edit",
			onClick: () => openEditor(entry),
		});
		button(ctx, icons, signal, {
			label: "Delete",
			icon: ICON_DELETE,
			iconOnly: true,
			size: "icon-sm",
			variant: "ghost",
			title: "Delete",
			onClick: () => deleteEntry(entry),
		});
		row.append(concept, problem, why, avoid, actions);
		return row;
	};

	const renderTable = (rows: HTMLTableRowElement[]) => {
		const wrap = el(doc, "div", "mt-table-wrap");
		const table = el(doc, "table", "mt-table");
		const head = el(doc, "thead");
		const headRow = el(doc, "tr");
		for (const name of COLUMNS) {
			const th = el(doc, "th", undefined, name);
			if (!name) th.append(el(doc, "span", "mt-sr-only", "Actions"));
			headRow.append(th);
		}
		head.append(headRow);
		const body = el(doc, "tbody");
		body.append(...rows);
		table.append(head, body);
		wrap.append(table);
		return wrap;
	};

	const renderContent = (signal: AbortSignal): RenderedLibrary | undefined => {
		for (const text of [message, actionError]) if (text) content.append(el(doc, "p", "mt-error", text));
		if (!data) {
			content.append(el(doc, "p", "mt-muted", "Loading…"));
			return undefined;
		}
		const shown = [...data.entries, ...recentlyDeleted.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		if (!shown.length) {
			content.append(
				el(
					doc,
					"p",
					"mt-muted mt-empty",
					"No mistakes saved yet. When the practice agent spots a meaningful gap in your thinking, it will propose an entry at the end of the problem for you to save. You can also draft entries from your past practice sessions.",
				),
			);
			const actions = el(doc, "div", "mt-actions");
			content.append(actions);
			button(ctx, actions, signal, { label: "Import from practice sessions", variant: "outline", onClick: () => ctx.app.openSettings() });
			return undefined;
		}
		const bySubject = new Map<string, Entry[]>();
		for (const entry of shown) {
			const list = bySubject.get(entry.subject) ?? [];
			list.push(entry);
			bySubject.set(entry.subject, list);
		}
		const groups: RenderedLibrary["groups"] = [];
		for (const subject of [...bySubject.keys()].sort((a, b) => a.localeCompare(b))) {
			const group = el(doc, "details", "mt-group");
			group.addEventListener("toggle", () => {
				// While searching, groups are forced open; that must not overwrite the user's own choice.
				if (searchTerms(search.value).length) return;
				if (group.open) closedSubjects.delete(subject);
				else closedSubjects.add(subject);
			});
			const summary = el(doc, "summary", "mt-group-summary");
			const groupCount = el(doc, "span", "mt-group-count");
			summary.append(el(doc, "span", "mt-group-name", subject), groupCount);
			const summaryActions = el(doc, "span", "mt-group-actions");
			// A click inside <summary> would also toggle the group.
			summaryActions.addEventListener("click", event => event.preventDefault(), { signal });
			summary.append(summaryActions);
			if (data.subjects.includes(subject))
				button(ctx, summaryActions, signal, {
					label: "Rename subject",
					icon: ICON_EDIT,
					iconOnly: true,
					size: "icon-sm",
					variant: "ghost",
					title: "Rename or merge subject",
					onClick: () => openRenameSubject(subject),
				});
			const rows = bySubject.get(subject)!.map(entry => ({ entry, element: renderRow(entry, signal) }));
			group.append(summary, renderTable(rows.map(row => row.element)));
			content.append(group);
			groups.push({ subject, element: group, count: groupCount, rows });
		}
		const noMatch = el(doc, "p", "mt-muted");
		content.append(noMatch);
		return { groups, noMatch };
	};

	/** The only place that shows, hides, opens and counts rendered entries. */
	const applyFilter = () => {
		count.hidden = !rendered;
		search.hidden = !rendered;
		if (!rendered || !data) return;
		const terms = searchTerms(search.value);
		const searching = terms.length > 0;
		let matchingSaved = 0;
		let anyMatch = false;
		for (const group of rendered.groups) {
			let groupSaved = 0;
			let groupMatches = false;
			for (const row of group.rows) {
				const match = entryMatches(row.entry, terms);
				row.element.hidden = !match;
				groupMatches ||= match;
				if (match && row.entry.status === "saved") groupSaved++;
			}
			group.element.hidden = !groupMatches;
			group.element.open = searching || !closedSubjects.has(group.subject);
			group.count.textContent = String(groupSaved);
			matchingSaved += groupSaved;
			anyMatch ||= groupMatches;
		}
		count.textContent = searching ? `${matchingSaved} of ${data.entries.length}` : `${data.entries.length} saved`;
		rendered.noMatch.hidden = anyMatch;
		rendered.noMatch.textContent = `No mistakes match “${search.value.trim()}”.`;
	};

	search.addEventListener("input", applyFilter, { signal: viewSignal });
	search.addEventListener(
		"keydown",
		event => {
			if (event.key !== "Escape") return;
			search.value = "";
			applyFilter();
		},
		{ signal: viewSignal },
	);

	/** Imported drafts and rewrites waiting for review, and the offer to rewrite outdated entries. */
	const renderReviewArea = (signal: AbortSignal) => {
		reviewArea.replaceChildren();
		if (!data) return;
		if (data.outdated > 0 && !jobRunning) {
			const notice = el(doc, "div", "mt-card mt-notice");
			notice.append(el(doc, "p", "mt-notice-text", outdatedText(data.outdated)));
			const error = el(doc, "p", "mt-error");
			const actions = el(doc, "div", "mt-actions");
			notice.append(error, actions);
			button(ctx, actions, signal, {
				label: `Suggest ${plural(data.outdated, "rewrite", "rewrites")}`,
				variant: "outline",
				onClick: async () => {
					try {
						await call(ctx, "start-rewrite", {});
						await jobLine.load(true);
					} catch (failure) {
						error.textContent = errorText(failure);
					}
				},
			});
			reviewArea.append(notice);
		}
		const review = renderReview(ctx, doc, signal, {
			review: data.review,
			subjects: data.subjects,
			dismissed: dismissedDrafts,
			viewSignal,
			reload: () => void load(),
			open: reviewOpen,
			onToggle: open => {
				reviewOpen = open;
				writeReviewOpen(storage, open);
			},
		});
		if (review) reviewArea.append(review);
	};

	const render = () => {
		scope.abort();
		scope = childScope(viewSignal);
		content.replaceChildren();
		renderReviewArea(scope.signal);
		rendered = renderContent(scope.signal);
		applyFilter();
	};

	const load = async () => {
		try {
			const next = await call(ctx, "list-entries", {});
			if (viewSignal.aborted) return;
			data = next;
			if (reviewBeforeJob && hasNewReviewItems(reviewBeforeJob, next.review)) {
				// Open for this view only, so an explicit close stays the saved choice.
				reviewOpen = true;
				reviewBeforeJob = undefined;
			}
			if (jobEnded) {
				reviewBeforeJob = undefined;
				jobEnded = false;
			}
			// Drop Undo rows for entries restored elsewhere (e.g. from their session card).
			for (const entry of next.entries) recentlyDeleted.delete(entry.id);
			for (const entry of [...next.entries, ...next.review]) dismissedDrafts.delete(entry.id);
			message = "";
		} catch (error) {
			if (viewSignal.aborted) return;
			message = errorText(error);
		}
		render();
	};

	subscribeRefresh(viewSignal, () => void load());
	render();
	void load();
	return () => {
		scope.abort();
		root.remove();
	};
}
