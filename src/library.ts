/** Library view: saved entries grouped by subject, as one box per subject or every table on one
 * page, with in-place Undo for deletions. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Entry, EntryFields, OperationOutput } from "./contract.ts";
import { causeChip, el } from "./form.ts";
import { type CommitField, isEditing, isFinishKey, isMenuOpen, liveCause, liveSubject, liveText } from "./live-field.ts";
import { mountJobLine } from "./job-line.ts";
import {
	hasNewReviewItems,
	readClosedSubjects,
	readLibraryView,
	readReviewOpen,
	writeClosedSubjects,
	writeLibraryView,
	writeReviewOpen,
} from "./review-fold.ts";
import { createReviewSection, outdatedText } from "./review.ts";
import { entryMatches, searchTerms } from "./search.ts";
import { createMark, createSubjectEditor, paintMark } from "./subject-editor.ts";
import { subjectLook } from "./subject-icons.ts";
import { button, call, childScope, errorText, plural, reconcileChildren, subscribeRefresh } from "./ui-common.ts";

const svg = (paths: string) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON_OPEN = svg('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');
const ICON_EDIT = svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>');
const ICON_DELETE = svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>');
const ICON_BACK = svg('<path d="m15 18-6-6 6-6"/>');
const ICON_BOXES = svg(
	'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
);
const ICON_LIST = svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>');

/** With fewer saved entries than this, or a single subject, boxes only add a click before the
 * table, so the library shows the list instead. */
const BOXES_MIN_ENTRIES = 8;
/** A subject box counts entries saved within this many days as new. */
const RECENT_DAYS = 7;

/** Matches the max-height of `.mt-clamp.mt-clamped` in styles.css (about 6 lines). */
const PROBLEM_CLAMP_PX = 150;
/** Rows hydrated synchronously per open render/toggle; the rest hydrate lazily near the viewport. */
const INITIAL_HYDRATE_COUNT = 20;
const FALLBACK_BATCH_SIZE = 16;
const VIEWPORT_BUFFER_MARGIN = "600px 0px";

type LibraryData = OperationOutput<"list-entries">;

interface RenderedRow {
	entry: Entry;
	element: HTMLTableRowElement;
	scope: AbortController;
	hydrated: boolean;
}

interface RenderedGroup {
	subject: string;
	element: HTMLDetailsElement;
	summary: HTMLElement;
	mark: HTMLElement;
	lookKey: string;
	count: HTMLElement;
	summaryActions: HTMLElement;
	tbody: HTMLTableSectionElement;
	scope: AbortController;
	renameScope?: AbortController;
	entries: Entry[];
	rows: RenderedRow[];
	lastOpen: boolean;
}

/** What render() put on screen, so the search filter can show and hide it without re-rendering. */
interface RenderedLibrary {
	groups: RenderedGroup[];
	noMatch: HTMLElement;
	/** Subjects with a box, i.e. at least one saved entry. */
	boxCount: number;
}

interface SubjectBox {
	element: HTMLButtonElement;
	marks: HTMLElement[];
	lookKey: string;
	count: HTMLElement;
	recent: HTMLElement;
	scope: AbortController;
}

export function mountLibrary(ctx: PluginFrontendContext, container: HTMLElement, viewSignal: AbortSignal): () => void {
	const libraryScope = childScope(viewSignal);
	const signal = libraryScope.signal;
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
	const jobLine = mountJobLine(ctx, jobArea, signal, {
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
	const closedSubjects = readClosedSubjects(storage);
	let view = readLibraryView(storage);
	/** The subject opened from its box. Not stored: the library opens on the boxes again. */
	let selectedSubject: string | undefined;
	let rendered: RenderedLibrary | undefined;
	let data: LibraryData | undefined;
	let message = "";
	/** Error from the last delete or undo; kept across the reload that follows it. */
	let actionError = "";
	let pendingActions = 0;
	let missedRefresh = false;
	let loading = false;
	let reloadNeeded = false;
	let requestEpoch = 0;

	const messageEl = el(doc, "p", "mt-error");
	const actionErrorEl = el(doc, "p", "mt-error");
	const loadingEl = el(doc, "p", "mt-muted", "Loading…");
	const noMatch = el(doc, "p", "mt-muted");
	let emptyState: { text: HTMLElement; actions: HTMLElement; scope: AbortController } | undefined;
	let noticeState: { outdated: number; element: HTMLElement; scope: AbortController } | undefined;
	const groupsBySubject = new Map<string, RenderedGroup>();
	const rowsById = new Map<string, RenderedRow>();
	const boxesBySubject = new Map<string, SubjectBox>();
	const boxesEl = el(doc, "div", "mt-subject-boxes");
	const toolbar = el(doc, "div", "mt-library-toolbar");
	const backSlot = el(doc, "span", "mt-toolbar-item");
	const showListSlot = el(doc, "span", "mt-toolbar-item");
	const showBoxesSlot = el(doc, "span", "mt-toolbar-item");
	const foldSlot = el(doc, "span", "mt-toolbar-item");
	toolbar.append(backSlot, showListSlot, showBoxesSlot, foldSlot);

	const reload = () => {
		missedRefresh = false;
		void load();
	};

	const runAction = async <T>(work: () => Promise<T>): Promise<T> => {
		pendingActions++;
		requestEpoch++;
		try {
			return await work();
		} finally {
			pendingActions--;
			if (!signal.aborted && pendingActions === 0 && missedRefresh) {
				missedRefresh = false;
				void load();
			}
		}
	};

	const reviewSection = createReviewSection(ctx, doc, signal, {
		review: [],
		subjects: [],
		dismissed: dismissedDrafts,
		viewSignal: signal,
		reload,
		runAction,
		open: reviewOpen,
		onToggle: open => {
			reviewOpen = open;
			writeReviewOpen(storage, open);
		},
	});

	/** Rename a subject, or choose its picture and colour. Typing an existing subject's name merges the two. */
	const openEditSubject = (subject: string) => {
		const handle = ctx.ui.openDialog(
			{
				title: `Edit ${subject}`,
				content: (body, dialogSignal) => {
					const box = el(doc, "div", "mt-root mt-dialog mt-subject-dialog");
					box.append(el(doc, "h2", "mt-dialog-title", "Edit subject"));
					const others = (data?.subjects ?? []).filter(name => name !== subject);
					const editor = createSubjectEditor(doc, dialogSignal, { subject, look: storedLook(subject) ?? {}, others });
					const error = el(doc, "p", "mt-error");
					const actions = el(doc, "div", "mt-actions");
					box.append(editor.element, error, actions);
					body.append(box);
					/** The subject's name on the server; a failed save after a rename retries only the look. */
					let current = subject;
					const submit = async () => {
						error.textContent = "";
						try {
							await runAction(async () => {
								const { name, look, lookChanged } = editor.read();
								if (name.trim() !== current) {
									const result = await call(ctx, "rename-subject", { from: current, to: name });
									const target = result.subject;
									if (selectedSubject === current) selectedSubject = target;
									if (closedSubjects.delete(current)) {
										if (!data?.subjects.includes(target) || closedSubjects.has(target)) closedSubjects.add(target);
										writeClosedSubjects(storage, closedSubjects);
									}
									current = target;
								}
								// An untouched look follows the rename on the server, and a merge keeps the target's.
								if (lookChanged) await call(ctx, "set-subject-look", { subject: current, look });
								handle.dispose();
								reload();
							});
						} catch (failure) {
							error.textContent = errorText(failure);
						}
					};
					editor.nameInput.addEventListener(
						"keydown",
						event => {
							if (event.key === "Enter") void submit();
						},
						{ signal: dialogSignal },
					);
					button(ctx, actions, dialogSignal, { label: "Save", onClick: submit });
					button(ctx, actions, dialogSignal, { label: "Cancel", variant: "ghost", onClick: () => handle.dispose() });
					editor.nameInput.focus();
					editor.nameInput.select();
					return () => box.remove();
				},
			},
			{ signal },
		);
	};

	/** Entries deleted while this view is open; shown in place as an Undo row until the view closes. */
	const recentlyDeleted = new Map<string, Entry>();

	const deleteEntry = (entry: Entry) =>
		runAction(async () => {
			try {
				const result = await call(ctx, "delete-entry", { id: entry.id });
				recentlyDeleted.set(entry.id, result.entry);
				actionError = "";
			} catch (failure) {
				actionError = errorText(failure);
			}
			reload();
		});

	const restoreEntry = (entry: Entry) =>
		runAction(async () => {
			try {
				await call(ctx, "restore-entry", { id: entry.id });
				recentlyDeleted.delete(entry.id);
				actionError = "";
			} catch (failure) {
				actionError = errorText(failure);
			}
			reload();
		});

	/** Long problems are clipped to ~6 lines with a fade and a Show more / Show less toggle. */
	const mountClampedProblem = (parent: HTMLElement, text: string, rowSignal: AbortSignal) => {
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
			{ signal: rowSignal },
		);
		// Markdown, math and diagrams render asynchronously, so re-measure on every size change.
		const view = doc.defaultView;
		if (view?.ResizeObserver) {
			const observer = new view.ResizeObserver(update);
			observer.observe(markdown);
			rowSignal.addEventListener("abort", () => observer.disconnect(), { once: true });
		}
		ctx.ui.mountMarkdown(markdown, { text }, { signal: rowSignal });
		update();
	};

	const COLUMNS = ["Concept", "Problem", "Why it happened", "How to avoid", ""] as const;

	const cell = (label: string, className: string) => {
		const td = el(doc, "td", className);
		td.dataset.label = label;
		return td;
	};

	const populateDeletedRow = (row: HTMLTableRowElement, getEntry: () => Entry, rowSignal: AbortSignal) => {
		const entry = getEntry();
		row.className = "mt-row mt-row-deleted";
		const td = cell("", "mt-col-deleted");
		td.colSpan = COLUMNS.length;
		const line = el(doc, "div", "mt-status-line");
		const concept = el(doc, "span", "mt-muted mt-inline-md");
		line.append(el(doc, "span", "mt-status", "Deleted"), el(doc, "span", "mt-muted", " · "), concept);
		ctx.ui.mountMarkdown(concept, { text: entry.concept }, { signal: rowSignal });
		button(ctx, line, rowSignal, { label: "Undo", variant: "link", onClick: () => restoreEntry(getEntry()) });
		td.append(line);
		row.replaceChildren(td);
	};

	/** The one row whose pencil is on. Pressing or focusing anywhere outside it, Escape, Enter,
	 * or another row's pencil turns it off, so it never stays lit on a row you left. */
	let editingRow: HTMLTableRowElement | undefined;
	const setEditingRow = (row: HTMLTableRowElement | undefined) => {
		if (editingRow === row) return;
		editingRow?.classList.remove("mt-row-editing");
		editingRow = row;
		row?.classList.add("mt-row-editing");
	};
	const leaveRow = (event: Event) => {
		if (!editingRow || isMenuOpen()) return;
		if (!editingRow.isConnected || !editingRow.contains(event.target as Node)) setEditingRow(undefined);
	};
	doc.addEventListener("pointerdown", leaveRow, { capture: true, signal });
	doc.addEventListener("focusin", leaveRow, { signal });
	doc.addEventListener(
		"keydown",
		event => {
			if (!editingRow || isEditing(editingRow) || isMenuOpen()) return;
			// Escape inside a field only closes the field; a second Escape turns the pencil off.
			if (event.key === "Escape") {
				setEditingRow(undefined);
				return;
			}
			if (isFinishKey(event) && !(event.target as Element | null)?.closest?.("button, a, input, textarea, [role='button']")) {
				event.preventDefault();
				setEditingRow(undefined);
			}
		},
		{ signal },
	);

	/** Every field edits in place and saves when focus leaves it. The pencil shows which parts
	 * can change and adds the subject, which is otherwise the group heading. */
	const populateSavedRow = (row: HTMLTableRowElement, getEntry: () => Entry, setEntry: (entry: Entry) => void, rowSignal: AbortSignal) => {
		const entry = getEntry();
		row.className = "mt-row";
		const commit: CommitField = (key, value) =>
			runAction(async () => {
				const result = await call(ctx, "update-entry", { id: getEntry().id, edits: { [key]: value } as Partial<EntryFields> });
				// Keep this row on screen when the reload arrives; a new subject moves it to another group.
				if (result.entry.subject === getEntry().subject) setEntry(result.entry);
				reload();
			});
		const exitRow = () => {
			if (editingRow === row) setEditingRow(undefined);
		};
		const live = (key: "concept" | "whyHappened" | "howToAvoid", className: string) =>
			liveText(ctx, doc, {
				key,
				value: entry[key],
				className,
				commit,
				onDone: (_value, finished) => {
					if (finished) exitRow();
				},
				signal: rowSignal,
			}).element;
		const concept = cell("Concept", "mt-col-concept");
		const subject = el(doc, "div", "mt-row-subject");
		subject.append(liveSubject(ctx, doc, entry.subject, data?.subjects ?? [], commit, rowSignal, exitRow));
		concept.append(subject, live("concept", "mt-concept"), liveCause(ctx, doc, entry.cause, commit, rowSignal));
		const problem = cell("Problem", "mt-col-problem");
		if (entry.problemStatement) mountClampedProblem(problem, entry.problemStatement, rowSignal);
		else problem.append(el(doc, "span", "mt-muted", "—"));
		const why = cell("Why it happened", "mt-col-why");
		why.append(live("whyHappened", "mt-text"));
		const avoid = cell("How to avoid", "mt-col-avoid");
		avoid.append(live("howToAvoid", "mt-text"));
		const actions = cell("", "mt-col-actions");
		const icons = el(doc, "div", "mt-icon-actions");
		actions.append(icons);
		if (entry.chatId)
			button(ctx, icons, rowSignal, {
				label: "Open session",
				icon: ICON_OPEN,
				iconOnly: true,
				size: "icon-sm",
				variant: "ghost",
				title: entry.sessionTitle ? `Open “${entry.sessionTitle}”` : "Open session",
				onClick: () => ctx.app.openSession(getEntry().chatId),
			});
		button(ctx, icons, rowSignal, {
			label: "Edit",
			icon: ICON_EDIT,
			iconOnly: true,
			size: "icon-sm",
			variant: "ghost",
			title: "Edit: click any text in the row to change it",
			onClick: () => setEditingRow(editingRow === row ? undefined : row),
		});
		button(ctx, icons, rowSignal, {
			label: "Delete",
			icon: ICON_DELETE,
			iconOnly: true,
			size: "icon-sm",
			variant: "ghost",
			title: "Delete",
			onClick: () => deleteEntry(getEntry()),
		});
		row.replaceChildren(concept, problem, why, avoid, actions);
	};

	const populatePlaceholderRow = (row: HTMLTableRowElement, entry: Entry) => {
		row.className = "mt-row mt-row-placeholder";
		const concept = cell("Concept", "mt-col-concept");
		concept.append(el(doc, "div", "mt-concept", entry.concept), causeChip(doc, entry.cause));
		row.replaceChildren(
			concept,
			cell("Problem", "mt-col-problem"),
			cell("Why it happened", "mt-col-why"),
			cell("How to avoid", "mt-col-avoid"),
			cell("", "mt-col-actions"),
		);
	};

	const observedElements = new Map<Element, RenderedRow>();
	const pendingFallback = new Set<RenderedRow>();
	let rowObserver: IntersectionObserver | undefined;
	let fallbackScheduled = false;

	const findScrollRoot = (node: HTMLElement): Element | null => {
		const view = doc.defaultView;
		if (typeof view?.getComputedStyle !== "function") return null;
		let cur = node.parentElement;
		while (cur && cur !== doc.body && cur !== doc.documentElement) {
			const overflowY = view.getComputedStyle(cur).overflowY;
			if ((overflowY === "auto" || overflowY === "scroll") && cur.scrollHeight > cur.clientHeight) return cur;
			cur = cur.parentElement;
		}
		return null;
	};

	const unobserveRow = (row: RenderedRow) => {
		if (observedElements.delete(row.element)) rowObserver?.unobserve(row.element);
		pendingFallback.delete(row);
	};

	const hydrateRow = (row: RenderedRow) => {
		if (row.hydrated || row.scope.signal.aborted) return;
		row.hydrated = true;
		unobserveRow(row);
		if (row.entry.status === "deleted") populateDeletedRow(row.element, () => row.entry, row.scope.signal);
		else
			populateSavedRow(
				row.element,
				() => row.entry,
				next => {
					row.entry = next;
				},
				row.scope.signal,
			);
	};

	const disposeRow = (row: RenderedRow) => {
		unobserveRow(row);
		row.scope.abort();
		row.element.remove();
	};

	const ensureRowObserver = (): IntersectionObserver | undefined => {
		if (rowObserver) return rowObserver;
		const view = doc.defaultView;
		if (typeof view?.IntersectionObserver !== "function") return undefined;
		rowObserver = new view.IntersectionObserver(
			entries => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const row = observedElements.get(entry.target);
					if (row && !row.element.hidden) hydrateRow(row);
				}
			},
			{ root: findScrollRoot(root), rootMargin: VIEWPORT_BUFFER_MARGIN },
		);
		signal.addEventListener(
			"abort",
			() => {
				rowObserver?.disconnect();
				rowObserver = undefined;
				observedElements.clear();
			},
			{ once: true },
		);
		return rowObserver;
	};

	const scheduleFallback = () => {
		if (fallbackScheduled || !pendingFallback.size || signal.aborted) return;
		fallbackScheduled = true;
		const run = () => {
			fallbackScheduled = false;
			if (signal.aborted) return;
			let count = 0;
			for (const row of [...pendingFallback]) {
				pendingFallback.delete(row);
				if (row.hydrated || row.scope.signal.aborted || row.element.hidden || !row.element.parentNode) continue;
				hydrateRow(row);
				if (++count >= FALLBACK_BATCH_SIZE) break;
			}
			if (pendingFallback.size) scheduleFallback();
		};
		const view = doc.defaultView;
		if (typeof view?.requestAnimationFrame === "function") view.requestAnimationFrame(run);
		else setTimeout(run, 0);
	};

	const syncRowObservation = (row: RenderedRow) => {
		if (row.hydrated || row.element.hidden) {
			unobserveRow(row);
			return;
		}
		const observer = ensureRowObserver();
		if (observer) {
			if (!observedElements.has(row.element)) {
				observedElements.set(row.element, row);
				observer.observe(row.element);
			}
			return;
		}
		pendingFallback.add(row);
		scheduleFallback();
	};

	const createTable = () => {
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
		const tbody = el(doc, "tbody");
		table.append(head, tbody);
		wrap.append(table);
		return { wrap, tbody };
	};

	const clearGroupBody = (group: RenderedGroup) => {
		for (const row of group.rows) {
			disposeRow(row);
			if (rowsById.get(row.entry.id) === row) rowsById.delete(row.entry.id);
		}
		group.rows = [];
		group.tbody.replaceChildren();
	};

	interface SyncBodyOptions {
		searching: boolean;
		matchingIds: ReadonlySet<string> | undefined;
		syncBudget: { remaining: number };
		onlyMatching: boolean;
	}

	const syncGroupBody = (group: RenderedGroup, opts: SyncBodyOptions, usedRowIds?: Set<string>) => {
		const entries = opts.onlyMatching && opts.matchingIds ? group.entries.filter(entry => opts.matchingIds!.has(entry.id)) : group.entries;
		const rows: RenderedRow[] = [];
		const pendingObserve: RenderedRow[] = [];
		for (const entry of entries) {
			const match = !opts.searching || !opts.matchingIds || opts.matchingIds.has(entry.id);
			const withinInitialWindow = match && entry.status !== "deleted" && opts.syncBudget.remaining > 0;
			if (withinInitialWindow) opts.syncBudget.remaining--;
			const existing = rowsById.get(entry.id);
			// A row the learner is typing in stays as it is; its fields save themselves.
			if (existing?.hydrated && existing.entry.status === entry.status && existing.entry.subject === entry.subject && isEditing(existing.element)) {
				existing.element.hidden = !match;
				rows.push(existing);
				pendingObserve.push(existing);
				usedRowIds?.add(entry.id);
				continue;
			}
			if (existing && existing.entry.updatedAt === entry.updatedAt && existing.entry.status === entry.status && existing.entry.subject === entry.subject) {
				existing.entry = entry;
				existing.element.hidden = !match;
				if (!existing.hydrated && match && (entry.status === "deleted" || withinInitialWindow)) {
					hydrateRow(existing);
				}
				rows.push(existing);
				pendingObserve.push(existing);
				usedRowIds?.add(entry.id);
				continue;
			}
			const wasHydrated = existing?.hydrated === true;
			if (existing) disposeRow(existing);
			const rowScope = childScope(group.scope.signal);
			const element = el(doc, "tr", "mt-row");
			const row: RenderedRow = { entry, element, scope: rowScope, hydrated: false };
			element.hidden = !match;
			const shouldHydrate = wasHydrated || entry.status === "deleted" || withinInitialWindow;
			if (shouldHydrate) hydrateRow(row);
			else populatePlaceholderRow(element, entry);
			rowsById.set(entry.id, row);
			rows.push(row);
			pendingObserve.push(row);
			usedRowIds?.add(entry.id);
		}
		group.rows = rows;
		reconcileChildren(
			group.tbody,
			rows.map(row => row.element),
		);
		// Observe after tbody is in the DOM so scrollRoot/viewport geometry includes placeholders.
		for (const row of pendingObserve) syncRowObservation(row);
	};

	/** The learner's own look for a subject, if they chose one. */
	const storedLook = (subject: string) => {
		const record = data?.looks.find(look => look.subject === subject);
		if (!record) return undefined;
		const { subject: _, ...look } = record;
		return look;
	};
	/** Changes whenever the subject's mark would draw differently, so reused marks know to repaint. */
	const lookKey = (subject: string) => JSON.stringify(storedLook(subject) ?? {});
	const lookOf = (subject: string) => subjectLook(subject, storedLook(subject));

	const openSubject = (subject: string) => {
		selectedSubject = subject;
		applyFilter();
		groupsBySubject.get(subject)?.summary.focus();
	};

	const closeSubject = () => {
		const subject = selectedSubject;
		selectedSubject = undefined;
		applyFilter();
		if (!subject) return;
		const box = boxesBySubject.get(subject);
		if (box && !boxesEl.hidden) box.element.focus();
		else groupsBySubject.get(subject)?.summary.focus();
	};

	const setView = (next: typeof view) => {
		view = next;
		writeLibraryView(storage, next);
		applyFilter();
	};

	const setAllFolded = (folded: boolean) => {
		if (!rendered) return;
		for (const group of rendered.groups) {
			if (folded) closedSubjects.add(group.subject);
			else closedSubjects.delete(group.subject);
		}
		writeClosedSubjects(storage, closedSubjects);
		applyFilter();
	};

	button(ctx, backSlot, signal, { label: "All subjects", icon: ICON_BACK, variant: "ghost", onClick: closeSubject });
	button(ctx, showListSlot, signal, { label: "Show list", icon: ICON_LIST, variant: "ghost", onClick: () => setView("list") });
	button(ctx, showBoxesSlot, signal, { label: "Show boxes", icon: ICON_BOXES, variant: "ghost", onClick: () => setView("boxes") });
	button(ctx, foldSlot, signal, { label: "Expand all", variant: "ghost", onClick: () => setAllFolded(false) });
	button(ctx, foldSlot, signal, { label: "Collapse all", variant: "ghost", onClick: () => setAllFolded(true) });

	/** One box per subject with saved entries; boxes are reused so focus survives live refreshes. */
	const syncBoxes = (bySubject: ReadonlyMap<string, Entry[]>, subjects: readonly string[]): number => {
		const recentSince = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
		const desired: Element[] = [];
		const used = new Set<string>();
		for (const subject of subjects) {
			const saved = (bySubject.get(subject) ?? []).filter(entry => entry.status === "saved");
			if (!saved.length) continue;
			used.add(subject);
			let box = boxesBySubject.get(subject);
			if (!box) {
				const scope = childScope(signal);
				const element = el(doc, "button", "mt-subject-box");
				element.type = "button";
				const meta = el(doc, "span", "mt-subject-box-meta");
				const boxCount = el(doc, "span");
				const recent = el(doc, "span", "mt-subject-box-recent");
				meta.append(boxCount, recent);
				const marks = [createMark(doc, "mt-subject-watermark", lookOf(subject)), createMark(doc, "mt-subject-box-icon", lookOf(subject))];
				element.append(...marks, el(doc, "span", "mt-subject-box-name", subject), meta);
				element.addEventListener("click", () => openSubject(subject), { signal: scope.signal });
				box = { element, marks, lookKey: "", count: boxCount, recent, scope };
				boxesBySubject.set(subject, box);
			}
			const key = lookKey(subject);
			if (box.lookKey !== key) {
				box.lookKey = key;
				const look = lookOf(subject);
				box.element.setAttribute("style", `--mt-subject-hue: ${look.hue}`);
				for (const mark of box.marks) paintMark(mark, look);
			}
			box.count.textContent = plural(saved.length, "mistake", "mistakes");
			const recentCount = saved.filter(entry => Date.parse(entry.createdAt) >= recentSince).length;
			box.recent.textContent = recentCount ? `${recentCount} new this week` : "";
			box.recent.hidden = !recentCount;
			desired.push(box.element);
		}
		for (const [subject, box] of boxesBySubject) {
			if (used.has(subject)) continue;
			box.scope.abort();
			box.element.remove();
			boxesBySubject.delete(subject);
		}
		reconcileChildren(boxesEl, desired);
		return desired.length;
	};

	const clearGroups = () => {
		for (const group of groupsBySubject.values()) {
			clearGroupBody(group);
			group.renameScope?.abort();
			group.scope.abort();
			group.element.remove();
		}
		groupsBySubject.clear();
		for (const row of rowsById.values()) disposeRow(row);
		rowsById.clear();
		pendingFallback.clear();
	};

	const clearEmpty = () => {
		if (!emptyState) return;
		emptyState.scope.abort();
		emptyState.text.remove();
		emptyState.actions.remove();
		emptyState = undefined;
	};

	const renderContent = (): RenderedLibrary | undefined => {
		const desired: Element[] = [];
		if (message) {
			messageEl.textContent = message;
			desired.push(messageEl);
		}
		if (actionError) {
			actionErrorEl.textContent = actionError;
			desired.push(actionErrorEl);
		}
		if (!data) {
			clearGroups();
			clearEmpty();
			desired.push(loadingEl);
			reconcileChildren(content, desired);
			return undefined;
		}
		const shown = [...data.entries, ...recentlyDeleted.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		if (!shown.length) {
			clearGroups();
			syncBoxes(new Map(), []);
			if (!emptyState) {
				const scope = childScope(signal);
				const text = el(
					doc,
					"p",
					"mt-muted mt-empty",
					"No mistakes saved yet. When the practice agent spots a meaningful gap in your thinking, it will propose an entry at the end of the problem for you to save. You can also draft entries from your past practice sessions.",
				);
				const actions = el(doc, "div", "mt-actions");
				button(ctx, actions, scope.signal, { label: "Import from practice sessions", variant: "outline", onClick: () => ctx.app.openSettings() });
				emptyState = { text, actions, scope };
			}
			desired.push(emptyState.text, emptyState.actions);
			reconcileChildren(content, desired);
			return undefined;
		}
		clearEmpty();
		const bySubject = new Map<string, Entry[]>();
		for (const entry of shown) {
			const list = bySubject.get(entry.subject) ?? [];
			list.push(entry);
			bySubject.set(entry.subject, list);
		}
		const usedSubjects = new Set<string>();
		const groups: RenderedLibrary["groups"] = [];
		const subjects = [...bySubject.keys()].sort((a, b) => a.localeCompare(b));
		const boxCount = syncBoxes(bySubject, subjects);
		desired.push(toolbar, boxesEl);
		for (const subject of subjects) {
			usedSubjects.add(subject);
			let group = groupsBySubject.get(subject);
			if (!group) {
				const scope = childScope(signal);
				const element = el(doc, "details", "mt-group");
				const initialOpen = !closedSubjects.has(subject);
				element.open = initialOpen;
				const summary = el(doc, "summary", "mt-group-summary");
				const groupCount = el(doc, "span", "mt-group-count");
				const summaryActions = el(doc, "span", "mt-group-actions");
				// A click inside <summary> would also toggle the group.
				summaryActions.addEventListener("click", event => event.preventDefault(), { signal: scope.signal });
				const mark = createMark(doc, "mt-group-icon", lookOf(subject));
				summary.append(mark, el(doc, "span", "mt-group-name", subject), groupCount, summaryActions);
				const { wrap, tbody } = createTable();
				element.append(summary, wrap);
				const created: RenderedGroup = {
					subject,
					element,
					summary,
					mark,
					lookKey: lookKey(subject),
					count: groupCount,
					summaryActions,
					tbody,
					scope,
					entries: [],
					rows: [],
					lastOpen: initialOpen,
				};
				element.addEventListener(
					"toggle",
					() => {
						if (element.open === created.lastOpen) return;
						created.lastOpen = element.open;
						const terms = searchTerms(search.value);
						const searching = terms.length > 0;
						// While searching or showing one subject, groups are forced open; that must not overwrite the user's own choice.
						if (!searching && !selectedSubject) {
							if (element.open) closedSubjects.delete(subject);
							else closedSubjects.add(subject);
							writeClosedSubjects(storage, closedSubjects);
						}
						if (!element.open) {
							clearGroupBody(created);
							return;
						}
						const matchingIds = searching ? new Set(created.entries.filter(entry => entryMatches(entry, terms)).map(entry => entry.id)) : undefined;
						syncGroupBody(created, {
							searching,
							matchingIds,
							syncBudget: { remaining: INITIAL_HYDRATE_COUNT },
							onlyMatching: searching && closedSubjects.has(subject),
						});
					},
					{ signal: scope.signal },
				);
				group = created;
				groupsBySubject.set(subject, group);
			}
			const key = lookKey(subject);
			if (group.lookKey !== key) {
				group.lookKey = key;
				paintMark(group.mark, lookOf(subject));
			}
			const canRename = data.subjects.includes(subject);
			if (canRename && !group.renameScope) {
				group.renameScope = childScope(group.scope.signal);
				button(ctx, group.summaryActions, group.renameScope.signal, {
					label: "Edit subject",
					icon: ICON_EDIT,
					iconOnly: true,
					size: "icon-sm",
					variant: "ghost",
					title: "Rename, merge or change the picture",
					onClick: () => openEditSubject(subject),
				});
			} else if (!canRename && group.renameScope) {
				group.renameScope.abort();
				group.renameScope = undefined;
				group.summaryActions.replaceChildren();
			}
			group.entries = bySubject.get(subject)!;
			groups.push(group);
			desired.push(group.element);
		}
		for (const [subject, group] of groupsBySubject) {
			if (usedSubjects.has(subject)) continue;
			clearGroupBody(group);
			group.renameScope?.abort();
			group.scope.abort();
			group.element.remove();
			groupsBySubject.delete(subject);
		}
		desired.push(noMatch);
		reconcileChildren(content, desired);
		return { groups, noMatch, boxCount };
	};

	/** The only place that shows, hides, opens, mounts and counts rendered entries. */
	const applyFilter = () => {
		count.hidden = !rendered;
		search.hidden = !rendered;
		if (!rendered || !data) return;
		const terms = searchTerms(search.value);
		const searching = terms.length > 0;
		if (selectedSubject && !rendered.groups.some(group => group.subject === selectedSubject)) selectedSubject = undefined;
		const boxesAllowed = rendered.boxCount >= 2 && data.entries.length >= BOXES_MIN_ENTRIES;
		// A search always lists matches from every subject; clearing it returns to the boxes or the subject.
		const mode = searching ? "search" : selectedSubject ? "subject" : view === "boxes" && boxesAllowed ? "boxes" : "list";
		let matchingSaved = 0;
		let anyMatch = false;
		const usedRowIds = new Set<string>();
		const syncBudget = { remaining: INITIAL_HYDRATE_COUNT };
		for (const group of rendered.groups) {
			const matchingIds = searching ? new Set<string>() : undefined;
			let groupSaved = 0;
			let groupMatches = false;
			for (const entry of group.entries) {
				const match = !searching || entryMatches(entry, terms);
				if (match) {
					matchingIds?.add(entry.id);
					groupMatches = true;
					if (entry.status === "saved") groupSaved++;
				}
			}
			const isClosedByUser = closedSubjects.has(group.subject);
			const selected = mode === "subject" && group.subject === selectedSubject;
			// Parked groups are off screen behind the boxes or another subject; their rows wait unmounted.
			const parked = mode === "boxes" || (mode === "subject" && !selected);
			const open = parked ? group.element.open : selected || (searching ? groupMatches || !isClosedByUser : !isClosedByUser);
			group.element.hidden = parked || !groupMatches;
			group.lastOpen = open;
			if (group.element.open !== open) group.element.open = open;
			if (parked || !open) {
				clearGroupBody(group);
			} else {
				syncGroupBody(
					group,
					{
						searching,
						matchingIds,
						syncBudget,
						onlyMatching: searching && isClosedByUser,
					},
					usedRowIds,
				);
			}
			group.count.textContent = String(groupSaved);
			matchingSaved += groupSaved;
			anyMatch ||= groupMatches;
		}
		for (const [id, row] of rowsById) {
			if (usedRowIds.has(id)) continue;
			disposeRow(row);
			rowsById.delete(id);
		}
		count.textContent = searching ? `${matchingSaved} of ${data.entries.length}` : `${data.entries.length} saved`;
		boxesEl.hidden = mode !== "boxes";
		backSlot.hidden = mode !== "subject";
		showListSlot.hidden = mode !== "boxes";
		showBoxesSlot.hidden = mode !== "list" || !boxesAllowed;
		foldSlot.hidden = mode !== "list" || rendered.groups.length < 2;
		toolbar.hidden = backSlot.hidden && showListSlot.hidden && showBoxesSlot.hidden && foldSlot.hidden;
		rendered.noMatch.hidden = anyMatch;
		rendered.noMatch.textContent = `No mistakes match “${search.value.trim()}”.`;
	};

	search.addEventListener("input", applyFilter, { signal });
	search.addEventListener(
		"keydown",
		event => {
			if (event.key !== "Escape") return;
			search.value = "";
			applyFilter();
		},
		{ signal },
	);

	/** Imported drafts and rewrites waiting for review, and the offer to rewrite outdated entries. */
	const renderReviewArea = () => {
		const desired: Element[] = [];
		if (data && data.outdated > 0 && !jobRunning) {
			if (!noticeState || noticeState.outdated !== data.outdated) {
				noticeState?.scope.abort();
				const scope = childScope(signal);
				const notice = el(doc, "div", "mt-card mt-notice");
				notice.append(el(doc, "p", "mt-notice-text", outdatedText(data.outdated)));
				const error = el(doc, "p", "mt-error");
				const actions = el(doc, "div", "mt-actions");
				notice.append(error, actions);
				button(ctx, actions, scope.signal, {
					label: `Suggest ${plural(data.outdated, "rewrite", "rewrites")}`,
					variant: "outline",
					onClick: async () => {
						error.textContent = "";
						try {
							await call(ctx, "start-rewrite", {});
							await jobLine.load(true);
						} catch (failure) {
							error.textContent = errorText(failure);
						}
					},
				});
				noticeState = { outdated: data.outdated, element: notice, scope };
			}
			desired.push(noticeState.element);
		} else if (noticeState) {
			noticeState.scope.abort();
			noticeState = undefined;
		}
		const review = data
			? reviewSection.update({
					review: data.review,
					subjects: data.subjects,
					dismissed: dismissedDrafts,
					viewSignal: signal,
					reload,
					runAction,
					open: reviewOpen,
					onToggle: open => {
						reviewOpen = open;
						writeReviewOpen(storage, open);
					},
				})
			: undefined;
		if (review) desired.push(review);
		reconcileChildren(reviewArea, desired);
	};

	const render = () => {
		renderReviewArea();
		rendered = renderContent();
		applyFilter();
	};

	const load = async () => {
		if (loading) {
			reloadNeeded = true;
			return;
		}
		loading = true;
		try {
			do {
				reloadNeeded = false;
				const startEpoch = requestEpoch;
				let next: LibraryData | undefined;
				let loadError = "";
				try {
					next = await call(ctx, "list-entries", {});
				} catch (error) {
					loadError = errorText(error);
				}
				if (signal.aborted) return;
				if (startEpoch !== requestEpoch) {
					if (pendingActions > 0) {
						missedRefresh = true;
						reloadNeeded = false;
					} else {
						reloadNeeded = true;
					}
					continue;
				}
				if (next) {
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
				} else {
					message = loadError;
				}
				render();
			} while (reloadNeeded && !signal.aborted);
		} finally {
			loading = false;
		}
	};

	subscribeRefresh(signal, () => {
		if (pendingActions > 0) missedRefresh = true;
		else void load();
	});
	render();
	void load();
	return () => {
		libraryScope.abort();
		root.remove();
	};
}
