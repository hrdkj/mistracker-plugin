import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginButtonProps, PluginFrontendContext, PluginMarkdownProps, PluginWidgetOptions } from "learnharness-plugin-api";
import type { Entry, JobStatus, OperationName, SubjectLookRecord } from "../src/contract.ts";
import { ICONS } from "../src/subject-icons.ts";
import { mountLibrary } from "../src/library.ts";
import { renderReview } from "../src/review.ts";
import { CLOSED_SUBJECTS_KEY, LIBRARY_VIEW_KEY, REVIEW_OPEN_KEY } from "../src/review-fold.ts";
import { refreshers } from "../src/ui-common.ts";

class FakeClassList {
	private set = new Set<string>();
	constructor(private owner: FakeElement) {}
	sync(className: string) {
		this.set = new Set(className.split(/\s+/).filter(Boolean));
	}
	private flush() {
		this.owner._className = [...this.set].join(" ");
	}
	add(...tokens: string[]) {
		for (const t of tokens) if (t) this.set.add(t);
		this.flush();
	}
	remove(...tokens: string[]) {
		for (const t of tokens) this.set.delete(t);
		this.flush();
	}
	toggle(token: string, force?: boolean) {
		const next = force === undefined ? !this.set.has(token) : force;
		if (next) this.set.add(token);
		else this.set.delete(token);
		this.flush();
		return next;
	}
	contains(token: string) {
		return this.set.has(token);
	}
}

class FakeElement {
	_className = "";
	classList = new FakeClassList(this);
	dataset: Record<string, string> = {};
	attributes = new Map<string, string>();
	listeners = new Map<string, Set<(event: any) => void>>();
	childrenList: FakeElement[] = [];
	parentNode: FakeElement | null = null;
	hidden = false;
	open = false;
	type = "";
	placeholder = "";
	value = "";
	id = "";
	title = "";
	colSpan = 1;
	maxLength = 0;
	rows = 0;
	scrollHeight = 20;
	selectionStart: number | null = null;
	selectionEnd: number | null = null;
	style: Record<string, string> = {};
	private _text = "";

	constructor(
		public ownerDocument: FakeDocument,
		public tagName: string,
	) {}

	get className() {
		return this._className;
	}
	set className(value: string) {
		this._className = value;
		this.classList.sync(value);
	}

	get textContent(): string {
		if (this.childrenList.length) return this.childrenList.map(c => c.textContent).join("");
		return this._text;
	}
	set textContent(value: string) {
		for (const child of [...this.childrenList]) child.detach();
		this._text = value;
	}

	get parentElement(): FakeElement | null {
		return this.parentNode;
	}
	get children(): FakeElement[] {
		return [...this.childrenList];
	}
	get childNodes(): FakeElement[] {
		return [...this.childrenList];
	}
	get firstElementChild(): FakeElement | null {
		return this.childrenList[0] ?? null;
	}
	get nextElementSibling(): FakeElement | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childrenList.indexOf(this);
		return idx >= 0 ? (this.parentNode.childrenList[idx + 1] ?? null) : null;
	}

	setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
	}
	getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}

	contains(target: FakeElement | null): boolean {
		let cur = target;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}

	private detach() {
		if (this.ownerDocument.activeElement && this.contains(this.ownerDocument.activeElement)) {
			this.ownerDocument.activeElement = null;
		}
		if (!this.parentNode) return;
		const siblings = this.parentNode.childrenList;
		const idx = siblings.indexOf(this);
		if (idx >= 0) siblings.splice(idx, 1);
		this.parentNode = null;
	}

	remove() {
		this.detach();
	}

	append(...nodes: (FakeElement | string)[]) {
		for (const node of nodes) {
			if (typeof node === "string") {
				this._text += node;
				continue;
			}
			node.detach();
			node.parentNode = this;
			this.childrenList.push(node);
		}
	}

	insertBefore(node: FakeElement, ref: FakeElement | null) {
		node.detach();
		node.parentNode = this;
		if (!ref) {
			this.childrenList.push(node);
			return node;
		}
		const idx = this.childrenList.indexOf(ref);
		if (idx < 0) this.childrenList.push(node);
		else this.childrenList.splice(idx, 0, node);
		return node;
	}

	replaceChildren(...nodes: FakeElement[]) {
		for (const child of [...this.childrenList]) child.detach();
		this._text = "";
		this.append(...nodes);
	}

	addEventListener(type: string, fn: (event: any) => void, options?: { signal?: AbortSignal; once?: boolean }) {
		if (options?.signal?.aborted) return;
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		const wrapped = options?.once
			? (event: any) => {
					set!.delete(wrapped);
					fn(event);
				}
			: fn;
		set.add(wrapped);
		options?.signal?.addEventListener(
			"abort",
			() => {
				set!.delete(wrapped);
			},
			{ once: true },
		);
	}

	dispatch(type: string, event: Record<string, unknown> = {}) {
		const ev = {
			type,
			defaultPrevented: false,
			target: event.target ?? this,
			preventDefault() {
				this.defaultPrevented = true;
			},
			stopPropagation() {},
			...event,
		};
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
		return ev;
	}

	click() {
		this.dispatch("click");
	}

	focus() {
		if (this.ownerDocument.body.contains(this)) this.ownerDocument.activeElement = this;
	}

	blur() {
		if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
		this.dispatch("blur");
	}

	setSelectionRange(start: number, end: number) {
		this.selectionStart = start;
		this.selectionEnd = end;
	}

	setRangeText(replacement: string, start: number, end: number) {
		this.value = this.value.slice(0, start) + replacement + this.value.slice(end);
		const caret = start + replacement.length;
		this.selectionStart = caret;
		this.selectionEnd = caret;
	}

	select() {}

	get isConnected(): boolean {
		return this === this.ownerDocument.body || this.ownerDocument.body.contains(this);
	}

	closest(selector: string): FakeElement | null {
		let cur: FakeElement | null = this;
		while (cur) {
			if (matchesSelector(cur, selector)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}

	querySelector(selector: string): FakeElement | null {
		return this.find(el => el !== this && matchesSelector(el, selector)) ?? null;
	}

	findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
		const out: FakeElement[] = [];
		const walk = (node: FakeElement) => {
			if (predicate(node)) out.push(node);
			for (const child of node.childrenList) walk(child);
		};
		walk(this);
		return out;
	}

	find(predicate: (el: FakeElement) => boolean): FakeElement | undefined {
		return this.findAll(predicate)[0];
	}
}

class FakeDocument {
	activeElement: FakeElement | null = null;
	body: FakeElement;
	documentElement: FakeElement;
	defaultView: {
		localStorage: { getItem(k: string): string | null; setItem(k: string, v: string): void };
		ResizeObserver: new (cb: () => void) => { observe(el: FakeElement): void; disconnect(): void };
		IntersectionObserver?: new (
			cb: (entries: { target: FakeElement; isIntersecting: boolean }[]) => void,
		) => { observe(el: FakeElement): void; unobserve(el: FakeElement): void; disconnect(): void };
	};
	storage = new Map<string, string>();
	observers: { target: FakeElement; cb: () => void; disconnected: boolean }[] = [];
	intersectionObservers: { targets: Set<FakeElement>; cb: (entries: { target: FakeElement; isIntersecting: boolean }[]) => void; disconnected: boolean }[] = [];

	constructor(options: { intersectionObserver?: boolean } = {}) {
		this.body = new FakeElement(this, "body");
		this.documentElement = new FakeElement(this, "html");
		const doc = this;
		this.defaultView = {
			localStorage: {
				getItem: key => doc.storage.get(key) ?? null,
				setItem: (key, value) => {
					doc.storage.set(key, value);
				},
			},
			ResizeObserver: class {
				record: { target: FakeElement; cb: () => void; disconnected: boolean };
				constructor(cb: () => void) {
					this.record = { target: null!, cb, disconnected: false };
				}
				observe(target: FakeElement) {
					this.record.target = target;
					doc.observers.push(this.record);
				}
				disconnect() {
					this.record.disconnected = true;
				}
			},
			...(options.intersectionObserver !== false
				? {
						IntersectionObserver: class {
							record: { targets: Set<FakeElement>; cb: (entries: { target: FakeElement; isIntersecting: boolean }[]) => void; disconnected: boolean };
							constructor(cb: (entries: { target: FakeElement; isIntersecting: boolean }[]) => void) {
								this.record = { targets: new Set(), cb, disconnected: false };
								doc.intersectionObservers.push(this.record);
							}
							observe(target: FakeElement) {
								this.record.targets.add(target);
							}
							unobserve(target: FakeElement) {
								this.record.targets.delete(target);
							}
							disconnect() {
								this.record.disconnected = true;
								this.record.targets.clear();
							}
						},
					}
				: {}),
		};
	}

	intersect(targets: FakeElement | FakeElement[], isIntersecting = true) {
		const list = Array.isArray(targets) ? targets : [targets];
		for (const observer of this.intersectionObservers) {
			if (observer.disconnected) continue;
			const hits = list.filter(t => observer.targets.has(t)).map(target => ({ target, isIntersecting }));
			if (hits.length) observer.cb(hits);
		}
	}

	createElement(tag: string): FakeElement {
		return new FakeElement(this, tag);
	}

	/** Document-level listeners (the row pencil's click-away and keyboard exit). */
	documentListeners: { type: string; listener: (event: any) => void }[] = [];
	addEventListener(type: string, listener: (event: any) => void, options?: { signal?: AbortSignal; once?: boolean; capture?: boolean }) {
		if (options?.signal?.aborted) return;
		const entry = {
			type,
			listener: options?.once
				? (event: any) => {
						const idx = this.documentListeners.indexOf(entry);
						if (idx >= 0) this.documentListeners.splice(idx, 1);
						listener(event);
					}
				: listener,
		};
		this.documentListeners.push(entry);
		options?.signal?.addEventListener(
			"abort",
			() => {
				const idx = this.documentListeners.indexOf(entry);
				if (idx >= 0) this.documentListeners.splice(idx, 1);
			},
			{ once: true },
		);
	}

	dispatch(type: string, event: Record<string, unknown> = {}) {
		const ev = {
			type,
			defaultPrevented: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
			stopPropagation() {},
			...event,
		};
		for (const entry of [...this.documentListeners]) {
			if (entry.type === type) entry.listener(ev);
		}
		return ev;
	}
}

function matchesSelector(el: FakeElement, selector: string): boolean {
	for (const part of selector.split(",").map(s => s.trim())) {
		if (!part) continue;
		if (part.startsWith(".")) {
			if (el.classList.contains(part.slice(1))) return true;
			continue;
		}
		const attrMatch = /^\[([a-zA-Z0-9_-]+)='([^']*)'\]$/.exec(part) ?? /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(part);
		if (attrMatch) {
			const [, attr, val] = attrMatch;
			if (attr && el.getAttribute(attr) === val) return true;
			continue;
		}
		if (el.tagName === part.toLowerCase()) return true;
	}
	return false;
}

/** Buttons the library mounts once for its toolbar, whatever it shows. */
const TOOLBAR_LABELS = new Set(["All subjects", "Show list", "Show boxes", "Expand all", "Collapse all"]);

function makeEntry(overrides: Partial<Entry> = {}): Entry {
	const id = overrides.id ?? "e1";
	return {
		id,
		status: "saved",
		subject: "Math",
		concept: `Concept ${id}`,
		cause: "Misconception",
		whyHappened: `Why ${id}`,
		howToAvoid: `Avoid ${id}`,
		chatId: "chat1",
		sessionTitle: "Session 1",
		problemStatement: `Problem ${id}`,
		toolCallId: `tc-${id}`,
		createdAt: "2026-03-01T10:00:00.000Z",
		updatedAt: "2026-03-01T10:00:00.000Z",
		...overrides,
	};
}

function createHarness(
	options: {
		entries?: Entry[];
		review?: Entry[];
		outdated?: number;
		job?: JobStatus | null;
		reviewOpen?: boolean;
		closedSubjects?: string[];
		libraryView?: string;
		intersectionObserver?: boolean;
		longProblemIds?: string[];
		onCall?: (name: OperationName, input: any) => any;
	} = {},
) {
	const doc = new FakeDocument({ intersectionObserver: options.intersectionObserver });
	if (options.reviewOpen) doc.storage.set(REVIEW_OPEN_KEY, "1");
	if (options.closedSubjects?.length) doc.storage.set(CLOSED_SUBJECTS_KEY, JSON.stringify(options.closedSubjects));
	if (options.libraryView) doc.storage.set(LIBRARY_VIEW_KEY, options.libraryView);
	const rootContainer = doc.createElement("div");
	doc.body.append(rootContainer);

	const longIds = new Set(options.longProblemIds ?? []);
	const state = {
		entries: [...(options.entries ?? [])],
		review: [...(options.review ?? [])],
		outdated: options.outdated ?? 0,
		job: options.job ?? (null as JobStatus | null),
		looks: [] as SubjectLookRecord[],
	};

	const counts = {
		listCalls: 0,
		markdownMounts: [] as { text: string; container: FakeElement; signal: AbortSignal }[],
		buttonMounts: [] as { label: string; slot: FakeElement; signal: AbortSignal; props: PluginButtonProps }[],
	};

	const emitChanged = () => {
		for (const refresh of [...refreshers]) refresh();
	};

	const subjectsOf = () => [...new Set(state.entries.filter(e => e.status === "saved").map(e => e.subject))];

	const ctx = {
		call: async (name: OperationName, input: any) => {
			if (options.onCall) {
				const custom = await options.onCall(name, input);
				if (custom !== undefined) return custom;
			}
			if (name === "list-entries") {
				counts.listCalls++;
				return {
					entries: [...state.entries],
					subjects: subjectsOf(),
					looks: [...state.looks],
					review: [...state.review],
					outdated: state.outdated,
					job: state.job,
				};
			}
			if (name === "get-job") return { job: state.job };
			if (name === "set-subject-look") {
				state.looks = [...state.looks.filter(look => look.subject !== input.subject), { subject: input.subject, ...input.look }];
				emitChanged();
				return { look: input.look };
			}
			if (name === "rename-subject") {
				for (const entry of state.entries) if (entry.subject === input.from) entry.subject = input.to.trim();
				state.looks = state.looks.map(look => (look.subject === input.from ? { ...look, subject: input.to.trim() } : look));
				emitChanged();
				return { renamed: 1, subject: input.to.trim() };
			}
			if (name === "delete-entry") {
				const idx = state.entries.findIndex(e => e.id === input.id);
				const entry = {
					...state.entries[idx]!,
					status: "deleted" as const,
					updatedAt: new Date(Date.parse(state.entries[idx]!.updatedAt) + 1000).toISOString(),
				};
				state.entries.splice(idx, 1);
				emitChanged();
				return { entry };
			}
			if (name === "restore-entry") {
				const base = makeEntry({ id: input.id, status: "saved", updatedAt: "2026-03-02T10:00:00.000Z" });
				state.entries.push(base);
				emitChanged();
				return { entry: base };
			}
			if (name === "update-entry") {
				const idx = state.entries.findIndex(e => e.id === input.id);
				const prev = state.entries[idx]!;
				const next = { ...prev, ...input.edits, updatedAt: new Date(Date.parse(prev.updatedAt) + 1000).toISOString() };
				state.entries[idx] = next;
				emitChanged();
				return { entry: next };
			}
			if (name === "dismiss-proposal") {
				const idx = state.review.findIndex(e => e.id === input.id);
				const prev = state.review[idx]!;
				const dismissed = { ...prev, status: "dismissed" as const, updatedAt: new Date(Date.parse(prev.updatedAt) + 1000).toISOString() };
				state.review.splice(idx, 1);
				emitChanged();
				return { entry: dismissed };
			}
			if (name === "save-proposal") {
				const idx = state.review.findIndex(e => e.id === input.id);
				const prev = state.review[idx]!;
				const saved = { ...prev, status: "saved" as const, updatedAt: new Date(Date.parse(prev.updatedAt) + 1000).toISOString() };
				state.review.splice(idx, 1);
				state.entries.push(saved);
				emitChanged();
				return { entry: saved };
			}
			throw new Error(`Unexpected call: ${name}`);
		},
		ui: {
			mountMarkdown(container: HTMLElement, props: PluginMarkdownProps, opts: PluginWidgetOptions) {
				const el = container as unknown as FakeElement;
				counts.markdownMounts.push({ text: props.text, container: el, signal: opts.signal });
				el.textContent = props.text;
				if (longIds.has(props.text) || props.text.startsWith("LONG:")) {
					el.scrollHeight = 300;
					for (const obs of doc.observers) {
						if (obs.target === el && !obs.disconnected) obs.cb();
					}
				}
				return { update() {}, dispose() {} };
			},
			mountButton(slot: HTMLElement, props: PluginButtonProps, opts: PluginWidgetOptions) {
				const el = slot as unknown as FakeElement;
				const btn = doc.createElement("button");
				btn.textContent = props.label;
				btn.addEventListener(
					"click",
					() => {
						void props.onClick();
					},
					{ signal: opts.signal },
				);
				el.append(btn);
				counts.buttonMounts.push({ label: props.label, slot: el, signal: opts.signal, props });
				return { update() {}, dispose() {} };
			},
			openDialog() {
				return { update() {}, dispose() {} };
			},
		},
		app: {
			openSession() {},
			openSettings() {},
		},
	} as unknown as PluginFrontendContext;

	const controller = new AbortController();
	const cleanup = mountLibrary(ctx, rootContainer as unknown as HTMLElement, controller.signal);

	const flush = async () => {
		await new Promise(resolve => setTimeout(resolve, 0));
	};

	return {
		doc,
		rootContainer,
		state,
		counts,
		emitChanged,
		flush,
		ctx,
		cleanup: () => {
			controller.abort();
			cleanup();
		},
	};
}

test("reuses rows across refresh events when id and updatedAt are unchanged, preserving Show more and focus", async () => {
	const e1 = makeEntry({ id: "e1", concept: "C1", problemStatement: "LONG: problem 1", createdAt: "2026-03-01T10:00:00.000Z" });
	const e2 = makeEntry({ id: "e2", concept: "C2", problemStatement: "Short problem", createdAt: "2026-03-01T09:00:00.000Z" });
	const h = createHarness({ entries: [e1, e2] });
	await h.flush();

	const rowsBefore = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsBefore.length, 2);
	const [row1, row2] = rowsBefore;
	assert.equal(h.counts.markdownMounts.length, 8); // 4 per entry
	const initialButtons = h.counts.buttonMounts.length;

	// Expand "Show more" on row1 and keep keyboard focus on that toggle button.
	const toggle = row1!.find(el => el.classList.contains("mt-toggle"))!;
	assert.equal(toggle.hidden, false);
	toggle.focus();
	toggle.click();
	assert.equal(toggle.textContent, "Show less");
	assert.equal(toggle.getAttribute("aria-expanded"), "true");
	const clamp = row1!.find(el => el.classList.contains("mt-clamp"))!;
	assert.equal(clamp.classList.contains("mt-clamped"), false);
	assert.equal(h.doc.activeElement, toggle);

	// Simulate an import streaming 3 drafts one by one.
	for (let i = 1; i <= 3; i++) {
		h.state.review.unshift(
			makeEntry({
				id: `draft-${i}`,
				status: "pending",
				origin: "import",
				concept: `Draft ${i}`,
				createdAt: `2026-03-02T10:0${i}:00.000Z`,
				updatedAt: `2026-03-02T10:0${i}:00.000Z`,
			}),
		);
		h.emitChanged();
		await h.flush();
	}

	const rowsAfter = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsAfter[0], row1);
	assert.equal(rowsAfter[1], row2);
	// No new Markdown blocks or buttons mounted (and review section is folded so 0 review mounts too!).
	assert.equal(h.counts.markdownMounts.length, 8);
	assert.equal(h.counts.buttonMounts.length, initialButtons);
	assert.equal(toggle.textContent, "Show less");
	assert.equal(toggle.getAttribute("aria-expanded"), "true");
	assert.equal(clamp.classList.contains("mt-clamped"), false);
	assert.equal(h.doc.activeElement, toggle);

	// Now add a brand new saved entry newer than e1 (inserted before row1 in the same tbody) and focus stays on toggle!
	const e0 = makeEntry({ id: "e0", concept: "C0", createdAt: "2026-03-03T10:00:00.000Z", updatedAt: "2026-03-03T10:00:00.000Z" });
	h.state.entries.unshift(e0);
	h.emitChanged();
	await h.flush();

	const rowsWithE0 = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsWithE0.length, 3);
	assert.equal(rowsWithE0[1], row1);
	assert.equal(rowsWithE0[2], row2);
	assert.equal(h.counts.markdownMounts.length, 12); // Only the 4 blocks for e0!
	assert.equal(h.doc.activeElement, toggle);

	h.cleanup();
});

test("rebuilds only the row whose updatedAt or status changes, and runs one load per action", async () => {
	const e1 = makeEntry({ id: "e1", concept: "C1", createdAt: "2026-03-01T10:00:00.000Z" });
	const e2 = makeEntry({ id: "e2", concept: "C2", createdAt: "2026-03-01T09:00:00.000Z" });
	const h = createHarness({ entries: [e1, e2] });
	await h.flush();
	assert.equal(h.counts.listCalls, 1);

	const rowsBefore = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	const row1 = rowsBefore[0]!;
	const row2 = rowsBefore[1]!;

	// Focus row2's Edit button, then delete row1.
	const row2Edit = row2.findAll(el => el.tagName === "button").find(b => b.textContent === "Edit")!;
	row2Edit.focus();
	assert.equal(h.doc.activeElement, row2Edit);

	const row1Delete = row1.findAll(el => el.tagName === "button").find(b => b.textContent === "Delete")!;
	row1Delete.click();
	await h.flush();

	// Action + synchronous CHANGED_TOPIC triggered only ONE list-entries call, not two!
	assert.equal(h.counts.listCalls, 2);
	const rowsAfterDelete = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsAfterDelete.length, 2);
	assert.notEqual(rowsAfterDelete[0], row1);
	assert.equal(rowsAfterDelete[0]!.classList.contains("mt-row-deleted"), true);
	// row2 is completely untouched and still holds keyboard focus.
	assert.equal(rowsAfterDelete[1], row2);
	assert.equal(h.doc.activeElement, row2Edit);

	// Click Undo on row1 -> restores row1 with a single load; row2 still untouched.
	const mdBeforeUndo = h.counts.markdownMounts.length;
	const undoBtn = rowsAfterDelete[0]!.findAll(el => el.tagName === "button").find(b => b.textContent === "Undo")!;
	undoBtn.click();
	await h.flush();

	assert.equal(h.counts.listCalls, 3);
	const rowsAfterUndo = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsAfterUndo[1], row2);
	assert.equal(h.counts.markdownMounts.length, mdBeforeUndo + 4);
	assert.equal(h.doc.activeElement, row2Edit);

	h.cleanup();
});

test("folded review section renders body items only when opened and preserves toggle focus across updates", async () => {
	const d1 = makeEntry({ id: "d1", status: "pending", origin: "import", concept: "Draft 1", problemStatement: "Problem 1" });
	const d2 = makeEntry({ id: "d2", status: "pending", origin: "import", concept: "Draft 2", createdAt: "2026-03-01T11:00:00.000Z" });
	const h = createHarness({ review: [d1, d2], reviewOpen: false });
	await h.flush();

	const toggle = h.rootContainer.find(el => el.classList.contains("mt-review-toggle"))!;
	const body = h.rootContainer.find(el => el.classList.contains("mt-review-body"))!;
	assert.equal(toggle.getAttribute("aria-expanded"), "false");
	assert.equal(body.hidden, true);
	assert.equal(body.children.length, 0);
	assert.equal(h.counts.markdownMounts.length, 0);
	// Only the library toolbar and the empty-library "Import from practice sessions" button are mounted; zero review buttons.
	const initialButtons = h.counts.buttonMounts.length;
	assert.deepEqual(
		h.counts.buttonMounts.map(b => b.label).filter(label => !TOOLBAR_LABELS.has(label)),
		["Import from practice sessions"],
	);

	// Focus toggle and receive another draft while folded.
	toggle.focus();
	h.state.review.push(makeEntry({ id: "d3", status: "pending", origin: "import", concept: "Draft 3", createdAt: "2026-03-01T12:00:00.000Z" }));
	h.emitChanged();
	await h.flush();

	assert.equal(toggle.textContent.includes("To review (3)"), true);
	assert.equal(body.children.length, 0);
	assert.equal(h.counts.markdownMounts.length, 0);
	assert.equal(h.counts.buttonMounts.length, initialButtons);
	assert.equal(h.doc.activeElement, toggle);

	// Open the review section: now the 3 cards render.
	toggle.click();
	assert.equal(toggle.getAttribute("aria-expanded"), "true");
	assert.equal(body.hidden, false);
	assert.equal(body.children.length, 3);
	assert.equal(h.doc.storage.get(REVIEW_OPEN_KEY), "1");
	const mountsAfterOpen = h.counts.markdownMounts.length;
	assert.equal(mountsAfterOpen > 0, true);

	// Keep focus on d2's Save button when d4 arrives while open.
	const d2Card = body.children[1]!;
	const d2Save = d2Card.findAll(el => el.tagName === "button").find(b => b.textContent === "Save")!;
	d2Save.focus();
	h.state.review.push(makeEntry({ id: "d4", status: "pending", origin: "import", concept: "Draft 4", createdAt: "2026-03-01T13:00:00.000Z" }));
	h.emitChanged();
	await h.flush();

	assert.equal(body.children.length, 4);
	assert.equal(body.children[2], d2Card);
	assert.equal(h.doc.activeElement, d2Save);

	// Dismiss d4 while open: only d4 turns into Dismissed · Undo; d2Card stays untouched with focus.
	const d4Card = body.children[0]!;
	const d4Dismiss = d4Card.findAll(el => el.tagName === "button").find(b => b.textContent === "Dismiss")!;
	d4Dismiss.click();
	await h.flush();
	assert.equal(body.children.length, 4);
	assert.notEqual(body.children[0], d4Card);
	assert.equal(body.children[0]!.classList.contains("mt-card-compact"), true);
	assert.equal(body.children[2], d2Card);
	assert.equal(h.doc.activeElement, d2Save);

	// Collapse again: body clears and disposes mounted children.
	const itemSignals = h.counts.markdownMounts.map(m => m.signal);
	toggle.click();
	assert.equal(body.hidden, true);
	assert.equal(body.children.length, 0);
	assert.equal(
		itemSignals.every(s => s.aborted),
		true,
	);
	assert.equal(h.doc.storage.get(REVIEW_OPEN_KEY), "0");

	h.cleanup();
});

test("reuses subject group summary and Rename button, and auto-opens review when job adds items", async () => {
	const e1 = makeEntry({ id: "e1", subject: "Algebra", concept: "C1" });
	const jobRunning: JobStatus = {
		kind: "import",
		model: "Acme",
		total: 2,
		done: 1,
		written: 1,
		empty: 0,
		failed: 0,
		running: true,
		cancelled: false,
		stopped: false,
	};
	const h = createHarness({ entries: [e1], job: jobRunning, reviewOpen: false });
	await h.flush();

	const renameBtn = h.rootContainer.findAll(el => el.tagName === "button").find(b => b.textContent === "Edit subject")!;
	renameBtn.focus();
	assert.equal(h.doc.activeElement, renameBtn);

	// Job adds a new review draft -> auto-opens review section while keeping focus on Rename subject.
	h.state.review.push(makeEntry({ id: "d1", status: "pending", origin: "import", concept: "Draft 1" }));
	h.emitChanged();
	await h.flush();

	const body = h.rootContainer.find(el => el.classList.contains("mt-review-body"))!;
	assert.equal(body.hidden, false);
	assert.equal(body.children.length, 1);
	assert.equal(h.doc.activeElement, renameBtn);

	h.cleanup();
});

test("standalone renderReview does not render items until opened", () => {
	const doc = new FakeDocument();
	let markdownCalls = 0;
	let buttonCalls = 0;
	let toggledTo: boolean | undefined;
	const ctx = {
		ui: {
			mountMarkdown(_c: HTMLElement, _p: PluginMarkdownProps) {
				markdownCalls++;
				return { update() {}, dispose() {} };
			},
			mountButton(_s: HTMLElement, _p: PluginButtonProps) {
				buttonCalls++;
				return { update() {}, dispose() {} };
			},
		},
		app: { openSession() {} },
	} as unknown as PluginFrontendContext;

	const controller = new AbortController();
	const section = renderReview(ctx, doc as unknown as Document, controller.signal, {
		review: [makeEntry({ id: "d1", status: "pending", origin: "import" })],
		subjects: ["Math"],
		dismissed: new Map(),
		viewSignal: controller.signal,
		reload: () => {},
		open: false,
		onToggle: open => {
			toggledTo = open;
		},
	}) as unknown as FakeElement;

	const body = section.find(el => el.classList.contains("mt-review-body"))!;
	const toggle = section.find(el => el.classList.contains("mt-review-toggle"))!;
	assert.equal(body.hidden, true);
	assert.equal(body.children.length, 0);
	assert.equal(markdownCalls, 0);
	assert.equal(buttonCalls, 0);

	toggle.click();
	assert.equal(toggledTo, true);
	assert.equal(body.hidden, false);
	assert.equal(body.children.length, 1);
	assert.equal(markdownCalls > 0, true);
	assert.equal(buttonCalls > 0, true);

	controller.abort();
});

test("ignores stale list-entries responses that started before a local delete action", async () => {
	const e1 = makeEntry({ id: "e1", concept: "C1" });
	let releaseFirstList!: (value: any) => void;
	let listCall = 0;
	const h = createHarness({
		entries: [e1],
		onCall: name => {
			if (name === "list-entries") {
				listCall++;
				if (listCall === 2) {
					return new Promise(resolve => {
						releaseFirstList = resolve;
					});
				}
			}
			return undefined;
		},
	});
	await h.flush();

	// Trigger an in-flight list-entries (#2) that returns a pre-delete snapshot.
	h.emitChanged();
	assert.equal(typeof releaseFirstList, "function");

	// User deletes e1 while list #2 is still in flight.
	const delBtn = h.rootContainer.findAll(el => el.tagName === "button").find(b => b.textContent === "Delete")!;
	delBtn.click();
	await h.flush();

	// Now list #2 resolves late with the stale snapshot still containing e1 as saved.
	releaseFirstList({ entries: [e1], subjects: ["Math"], review: [], outdated: 0, job: null });
	await h.flush();

	// The Undo row for e1 must still be visible (stale snapshot did not wipe recentlyDeleted).
	const deletedRow = h.rootContainer.find(el => el.classList.contains("mt-row-deleted"));
	assert.ok(deletedRow);

	h.cleanup();
});

test("persisted collapsed subjects stay unmounted until opened, and clear rows when collapsed", async () => {
	const entries = [
		makeEntry({ id: "a1", subject: "Algebra", createdAt: "2026-03-01T10:00:00.000Z" }),
		makeEntry({ id: "a2", subject: "Algebra", createdAt: "2026-03-01T09:00:00.000Z" }),
		makeEntry({ id: "a3", subject: "Algebra", createdAt: "2026-03-01T08:00:00.000Z" }),
		makeEntry({ id: "c1", subject: "Calculus", createdAt: "2026-03-01T11:00:00.000Z" }),
		makeEntry({ id: "c2", subject: "Calculus", createdAt: "2026-03-01T07:00:00.000Z" }),
	];
	const h = createHarness({ entries, closedSubjects: ["Algebra"] });
	await h.flush();

	const groups = h.rootContainer.findAll(el => el.classList.contains("mt-group"));
	assert.equal(groups.length, 2);
	const [algebra, calculus] = groups;
	assert.equal(algebra!.open, false);
	assert.equal(algebra!.find(el => el.tagName === "tbody")!.children.length, 0);
	assert.equal(calculus!.open, true);
	assert.equal(calculus!.find(el => el.tagName === "tbody")!.children.length, 2);
	// Only Calculus's 2 rows mounted (4 Markdown blocks each = 8).
	assert.equal(h.counts.markdownMounts.length, 8);

	// Live refresh while Algebra is closed keeps it unmounted.
	h.emitChanged();
	await h.flush();
	assert.equal(algebra!.open, false);
	assert.equal(algebra!.find(el => el.tagName === "tbody")!.children.length, 0);
	assert.equal(h.counts.markdownMounts.length, 8);

	// Open Algebra: its 3 rows mount immediately and storage updates.
	algebra!.open = true;
	algebra!.dispatch("toggle");
	assert.equal(algebra!.find(el => el.tagName === "tbody")!.children.length, 3);
	assert.equal(h.counts.markdownMounts.length, 20);
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!), []);

	// Collapse Calculus: its rows unmount, their scopes abort, and storage remembers it.
	const calculusSignals = h.counts.markdownMounts.slice(0, 8).map(m => m.signal);
	calculus!.open = false;
	calculus!.dispatch("toggle");
	assert.equal(calculus!.find(el => el.tagName === "tbody")!.children.length, 0);
	assert.equal(
		calculusSignals.every(s => s.aborted),
		true,
	);
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!), ["Calculus"]);

	h.cleanup();
});

test("search filters on entry data, mounts only matching rows in closed subjects, and restores fold state on clear", async () => {
	const entries = [
		makeEntry({ id: "a1", subject: "Algebra", concept: "Eigenvalue decomposition", createdAt: "2026-03-01T10:00:00.000Z" }),
		makeEntry({ id: "a2", subject: "Algebra", concept: "Gaussian elimination", createdAt: "2026-03-01T09:00:00.000Z" }),
		makeEntry({ id: "a3", subject: "Algebra", concept: "Determinant sign", createdAt: "2026-03-01T08:00:00.000Z" }),
		makeEntry({ id: "c1", subject: "Calculus", concept: "Eigenvalue flow", problemStatement: "LONG: calculus problem", createdAt: "2026-03-01T11:00:00.000Z" }),
		makeEntry({ id: "c2", subject: "Calculus", concept: "Chain rule", createdAt: "2026-03-01T07:00:00.000Z" }),
	];
	const h = createHarness({ entries, closedSubjects: ["Algebra"] });
	await h.flush();

	const [algebra, calculus] = h.rootContainer.findAll(el => el.classList.contains("mt-group"));
	const c1Toggle = calculus!.find(el => el.classList.contains("mt-toggle"))!;
	c1Toggle.click();
	assert.equal(c1Toggle.textContent, "Show less");
	assert.equal(h.counts.markdownMounts.length, 8);

	const search = h.rootContainer.find(el => el.classList.contains("mt-search"))!;
	search.value = "eigenvalue";
	search.dispatch("input");

	// Algebra auto-opens and mounts only the 1 matching entry (a1), not a2/a3.
	assert.equal(algebra!.open, true);
	assert.equal(algebra!.hidden, false);
	const algebraTbody = algebra!.find(el => el.tagName === "tbody")!;
	assert.equal(algebraTbody.children.length, 1);
	assert.equal(h.counts.markdownMounts.length, 12);
	// Simulated browser async toggle event after programmatic open must not overwrite persisted fold state.
	algebra!.dispatch("toggle");
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!), ["Algebra"]);

	// Temporary query with no Calculus matches hides Calculus without losing c1's Show less state.
	search.value = "gaussian";
	search.dispatch("input");
	assert.equal(calculus!.hidden, true);
	assert.equal(algebraTbody.children.length, 1);

	// Clear search via Escape: Algebra folds back and disposes its body; Calculus keeps Show less.
	search.dispatch("keydown", { key: "Escape" });
	assert.equal(algebra!.open, false);
	assert.equal(algebraTbody.children.length, 0);
	assert.equal(calculus!.hidden, false);
	assert.equal(c1Toggle.textContent, "Show less");
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!), ["Algebra"]);

	h.cleanup();
});

test("hydrates first batch synchronously and lazy-hydrates offscreen rows on intersection without regressing on refresh", async () => {
	const entries = Array.from({ length: 26 }, (_, i) => {
		const n = String(i + 1).padStart(2, "0");
		return makeEntry({
			id: `e${n}`,
			subject: "Physics",
			concept: `Concept ${n}`,
			createdAt: `2026-03-01T10:${n}:00.000Z`,
		});
	});
	const h = createHarness({ entries });
	await h.flush();

	const rows = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rows.length, 26);
	assert.equal(rows.filter(r => !r.classList.contains("mt-row-placeholder")).length, 20);
	assert.equal(rows.filter(r => r.classList.contains("mt-row-placeholder")).length, 6);
	assert.equal(h.counts.markdownMounts.length, 80); // 20 * 4

	// Scroll row 22 into view via IntersectionObserver -> only row 22 hydrates.
	const row22 = rows[21]!;
	h.doc.intersect(row22);
	assert.equal(row22.classList.contains("mt-row-placeholder"), false);
	assert.equal(h.counts.markdownMounts.length, 84);
	assert.equal(rows.filter(r => r.classList.contains("mt-row-placeholder")).length, 5);

	// Updating row 22 (new updatedAt) re-hydrates row 22 in place instead of turning it back into a placeholder.
	const targetEntry = h.state.entries.find(e => e.concept === "Concept 05")!; // index 21 is newest-first: 26-21 = 05
	const editBtn = row22.findAll(el => el.tagName === "button").find(b => b.textContent === "Edit")!;
	assert.ok(editBtn);
	targetEntry.updatedAt = "2026-03-02T10:00:00.000Z";
	h.emitChanged();
	await h.flush();
	assert.equal(row22.classList.contains("mt-row-placeholder"), false);
	assert.equal(rows.filter(r => r.classList.contains("mt-row-placeholder")).length, 5);

	h.cleanup();
});

test("falls back to batched hydration when IntersectionObserver is unavailable", async () => {
	const entries = Array.from({ length: 24 }, (_, i) => {
		const n = String(i + 1).padStart(2, "0");
		return makeEntry({
			id: `e${n}`,
			subject: "Physics",
			createdAt: `2026-03-01T10:${n}:00.000Z`,
		});
	});
	const h = createHarness({ entries, intersectionObserver: false });
	// Wait microtasks only: first 20 hydrate synchronously, remaining 4 wait for the fallback batch.
	await Promise.resolve();
	await Promise.resolve();
	const rowsBeforeBatch = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rowsBeforeBatch.length, 24);
	assert.equal(rowsBeforeBatch.filter(r => r.classList.contains("mt-row-placeholder")).length, 4);
	assert.equal(h.counts.markdownMounts.length, 80);

	await h.flush();
	await h.flush();

	const rows = h.rootContainer.findAll(el => el.tagName === "tr" && el.classList.contains("mt-row"));
	assert.equal(rows.length, 24);
	assert.equal(rows.filter(r => r.classList.contains("mt-row-placeholder")).length, 0);
	assert.equal(h.counts.markdownMounts.length, 96);

	h.cleanup();
});

function boxesHarness(options: { stored?: string } = {}) {
	const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
	const entries = ["Physics", "Chemistry", "Maths"].flatMap((subject, s) =>
		[0, 1, 2].map(i =>
			makeEntry({
				id: `${subject}-${i}`,
				subject,
				concept: `${subject} concept ${i}`,
				createdAt: subject === "Physics" && i === 0 ? recent : `2026-03-0${s + 1}T1${i}:00:00.000Z`,
			}),
		),
	);
	const h = createHarness({ entries, libraryView: options.stored });
	const q = {
		boxes: () => h.rootContainer.find(el => el.classList.contains("mt-subject-boxes"))!,
		box: (subject: string) =>
			h.rootContainer
				.findAll(el => el.classList.contains("mt-subject-box"))
				.find(box => box.find(el => el.classList.contains("mt-subject-box-name"))?.textContent === subject)!,
		group: (subject: string) =>
			h.rootContainer
				.findAll(el => el.classList.contains("mt-group"))
				.find(group => group.find(el => el.classList.contains("mt-group-name"))?.textContent === subject)!,
		rows: (subject: string) => q.group(subject).find(el => el.tagName === "tbody")!.children.length,
		button: (label: string) => h.rootContainer.findAll(el => el.tagName === "button").find(b => b.textContent === label)!,
		/** The toolbar item that holds a host button: button → slot → item. */
		shown: (label: string) => !q.button(label).parentNode!.parentNode!.hidden,
	};
	return { h, q };
}

test("subject boxes open one subject at a time and park every table until then", async () => {
	const { h, q } = boxesHarness();
	await h.flush();

	assert.equal(q.boxes().hidden, false);
	assert.deepEqual(
		q.boxes().children.map(box => box.find(el => el.classList.contains("mt-subject-box-name"))!.textContent),
		["Chemistry", "Maths", "Physics"],
	);
	assert.equal(q.box("Physics").find(el => el.classList.contains("mt-subject-box-meta"))!.textContent, "3 mistakes1 new this week");
	assert.equal(q.box("Maths").find(el => el.classList.contains("mt-subject-box-recent"))!.hidden, true);
	for (const subject of ["Physics", "Chemistry", "Maths"]) {
		assert.equal(q.group(subject).hidden, true);
		assert.equal(q.rows(subject), 0);
	}
	assert.equal(h.counts.markdownMounts.length, 0);
	assert.equal(q.shown("Show list"), true);
	assert.equal(q.shown("All subjects"), false);
	assert.equal(q.shown("Expand all"), false);

	// Open Physics: only its table shows, open, with focus on its header.
	q.box("Physics").click();
	assert.equal(q.boxes().hidden, true);
	assert.equal(q.group("Physics").hidden, false);
	assert.equal(q.group("Physics").open, true);
	assert.equal(q.rows("Physics"), 3);
	assert.equal(q.group("Chemistry").hidden, true);
	assert.equal(q.rows("Chemistry"), 0);
	assert.equal(
		h.doc.activeElement,
		q.group("Physics").find(el => el.tagName === "summary"),
	);
	assert.equal(q.shown("All subjects"), true);
	assert.equal(q.shown("Show list"), false);

	// A live refresh keeps the subject open.
	h.emitChanged();
	await h.flush();
	assert.equal(q.group("Physics").hidden, false);
	assert.equal(q.boxes().hidden, true);

	// Back to the boxes: the table unmounts, focus returns to its box, and no fold choice is stored.
	const physicsSignals = h.counts.markdownMounts.map(m => m.signal);
	q.button("All subjects").click();
	assert.equal(q.boxes().hidden, false);
	assert.equal(q.group("Physics").hidden, true);
	assert.equal(q.rows("Physics"), 0);
	assert.equal(
		physicsSignals.every(s => s.aborted),
		true,
	);
	assert.equal(h.doc.activeElement, q.box("Physics"));
	assert.equal(h.doc.storage.has(CLOSED_SUBJECTS_KEY), false);

	h.cleanup();
});

test("search from the boxes lists matches in every subject, and clearing it returns to the boxes", async () => {
	const { h, q } = boxesHarness();
	await h.flush();

	const search = h.rootContainer.find(el => el.classList.contains("mt-search"))!;
	search.value = "concept 2";
	search.dispatch("input");
	assert.equal(q.boxes().hidden, true);
	for (const subject of ["Physics", "Chemistry", "Maths"]) {
		assert.equal(q.group(subject).hidden, false);
		assert.equal(
			q
				.group(subject)
				.find(el => el.tagName === "tbody")!
				.children.filter(row => !row.hidden).length,
			1,
		);
	}
	assert.equal(q.shown("Show list"), false);

	search.dispatch("keydown", { key: "Escape" });
	assert.equal(q.boxes().hidden, false);
	assert.equal(q.group("Physics").hidden, true);
	assert.equal(q.rows("Physics"), 0);

	h.cleanup();
});

test("the list view is remembered, and Expand all and Collapse all fold every subject", async () => {
	const { h, q } = boxesHarness();
	await h.flush();

	q.button("Show list").click();
	assert.equal(h.doc.storage.get(LIBRARY_VIEW_KEY), "list");
	assert.equal(q.boxes().hidden, true);
	assert.equal(q.group("Physics").hidden, false);
	assert.equal(q.rows("Physics"), 3);
	assert.equal(q.shown("Show boxes"), true);
	assert.equal(q.shown("Expand all"), true);

	q.button("Collapse all").click();
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!).sort(), ["Chemistry", "Maths", "Physics"]);
	assert.equal(q.group("Physics").open, false);
	assert.equal(q.rows("Physics"), 0);

	q.button("Expand all").click();
	assert.deepEqual(JSON.parse(h.doc.storage.get(CLOSED_SUBJECTS_KEY)!), []);
	assert.equal(q.group("Maths").open, true);
	assert.equal(q.rows("Maths"), 3);

	q.button("Show boxes").click();
	assert.equal(h.doc.storage.get(LIBRARY_VIEW_KEY), "boxes");
	assert.equal(q.boxes().hidden, false);
	h.cleanup();

	// A new view starts on the list the learner chose last.
	const second = boxesHarness({ stored: "list" });
	await second.h.flush();
	assert.equal(second.q.boxes().hidden, true);
	assert.equal(second.q.group("Chemistry").hidden, false);
	second.h.cleanup();
});

test("a small library skips the boxes and shows its tables", async () => {
	const entries = [makeEntry({ id: "p1", subject: "Physics" }), makeEntry({ id: "c1", subject: "Chemistry" }), makeEntry({ id: "c2", subject: "Chemistry" })];
	const h = createHarness({ entries });
	await h.flush();
	const boxes = h.rootContainer.find(el => el.classList.contains("mt-subject-boxes"))!;
	assert.equal(boxes.hidden, true);
	const toolbar = h.rootContainer.find(el => el.classList.contains("mt-library-toolbar"))!;
	const showBoxes = h.rootContainer.findAll(el => el.tagName === "button").find(b => b.textContent === "Show boxes")!;
	assert.equal(showBoxes.parentNode!.parentNode!.hidden, true);
	assert.equal(toolbar.hidden, false, "Expand all and Collapse all stay for two subjects");
	h.cleanup();
});

test("Edit subject saves a chosen picture, colour or emoji, renames, and repaints the subject's mark", async () => {
	const calls: { name: string; input: any }[] = [];
	const entries = [makeEntry({ id: "n1", subject: "Neuro" }), makeEntry({ id: "p1", subject: "Psychology" })];
	const h = createHarness({
		entries,
		onCall: (name, input) => {
			if (name === "set-subject-look" || name === "rename-subject") calls.push({ name, input });
			return undefined;
		},
	});
	await h.flush();
	let dialog: { body: FakeElement; disposed: boolean; controller: AbortController } | undefined;
	(h.ctx.ui as any).openDialog = (props: { content: (body: FakeElement, signal: AbortSignal) => void }) => {
		const body = h.doc.createElement("div");
		h.doc.body.append(body);
		const opened = { body, disposed: false, controller: new AbortController() };
		props.content(body, opened.controller.signal);
		dialog = opened;
		return {
			update() {},
			dispose() {
				opened.disposed = true;
				opened.controller.abort();
				body.remove();
			},
		};
	};
	const group = (subject: string) =>
		h.rootContainer.findAll(el => el.classList.contains("mt-group")).find(g => g.find(el => el.classList.contains("mt-group-name"))?.textContent === subject)!;
	const editButton = (subject: string) =>
		group(subject)
			.findAll(el => el.tagName === "button")
			.find(b => b.textContent === "Edit subject")!;
	const inDialog = (predicate: (el: FakeElement) => boolean) => dialog!.body.find(predicate)!;
	const pick = (label: string) => inDialog(el => el.classList.contains("mt-pick") && el.getAttribute("aria-label") === label);
	const save = async () => {
		dialog!.body
			.findAll(el => el.tagName === "button")
			.find(b => b.textContent === "Save")!
			.click();
		await h.flush();
		await h.flush();
	};

	// Pick a picture and a colour: only the look is saved.
	editButton("Neuro").click();
	assert.equal(pick("First letter of the name").getAttribute("aria-pressed"), "true");
	pick("Brain").click();
	assert.equal(pick("Brain").getAttribute("aria-pressed"), "true");
	pick("Pink").click();
	await save();
	assert.deepEqual(calls, [{ name: "set-subject-look", input: { subject: "Neuro", look: { icon: "brain", color: "pink" } } }]);
	assert.equal(dialog!.disposed, true);
	const neuroMark = group("Neuro").find(el => el.classList.contains("mt-group-icon"))!;
	assert.equal((neuroMark as any).innerHTML, ICONS.brain);
	assert.equal(neuroMark.getAttribute("style"), "--mt-subject-hue: #f472b6");

	// An emoji and a new name: rename first, then the look on the new name.
	calls.length = 0;
	editButton("Psychology").click();
	const emoji = inDialog(el => el.classList.contains("mt-emoji-input"));
	emoji.value = "🧠";
	emoji.dispatch("input");
	assert.equal(pick("First letter of the name").getAttribute("aria-pressed"), "false");
	const name = inDialog(el => el.tagName === "input" && !el.classList.contains("mt-emoji-input"));
	name.value = "Psych";
	name.dispatch("input");
	assert.equal(inDialog(el => el.classList.contains("mt-subject-preview")).find(el => el.classList.contains("mt-subject-box-name"))!.textContent, "Psych");
	await save();
	assert.deepEqual(calls, [
		{ name: "rename-subject", input: { from: "Psychology", to: "Psych" } },
		{ name: "set-subject-look", input: { subject: "Psych", look: { emoji: "🧠" } } },
	]);
	const psychMark = group("Psych").find(el => el.classList.contains("mt-group-icon"))!;
	assert.equal(psychMark.textContent, "🧠");
	assert.equal(psychMark.classList.contains("mt-subject-emoji"), true);

	// A rename alone leaves the look to the server.
	calls.length = 0;
	editButton("Neuro").click();
	assert.equal(pick("Brain").getAttribute("aria-pressed"), "true", "the dialog opens on the saved look");
	const rename = inDialog(el => el.tagName === "input" && !el.classList.contains("mt-emoji-input"));
	rename.value = "Neuroscience";
	rename.dispatch("input");
	await save();
	assert.deepEqual(calls, [{ name: "rename-subject", input: { from: "Neuro", to: "Neuroscience" } }]);
	assert.equal((group("Neuroscience").find(el => el.classList.contains("mt-group-icon")) as any).innerHTML, ICONS.brain);

	h.cleanup();
});

test("Enter exits row edit mode when finishing a field or on neutral space, while Escape steps out layer by layer", async () => {
	const calls: { name: OperationName; input: unknown }[] = [];
	const h = createHarness({
		entries: [makeEntry({ id: "e1", subject: "Math", concept: "Sign flip", whyHappened: "Rushed step", howToAvoid: "Slow down" })],
		onCall: (name, input) => {
			if (name !== "list-entries" && name !== "get-job") calls.push({ name, input });
			return undefined;
		},
	});
	await h.flush();

	const findRow = () => h.rootContainer.find(el => el.tagName === "tr" && el.classList.contains("mt-row"))!;
	const rowEditBtn = () =>
		findRow()
			.findAll(el => el.tagName === "button")
			.find(b => b.textContent === "Edit")!;
	const conceptField = () => findRow().find(el => el.classList.contains("mt-live-view") && el.classList.contains("mt-concept"))!.parentNode!;
	const whyField = () => findRow().findAll(el => el.classList.contains("mt-live-view") && el.classList.contains("mt-text"))[0]!.parentNode!;

	// Turning on the row pencil lets fields open cleanly.
	rowEditBtn().click();
	await h.flush();
	assert.equal(findRow().classList.contains("mt-row-editing"), true);

	// First Escape inside an open field closes only that field; row edit mode stays on.
	const whyFirst = whyField();
	whyFirst.find(el => el.classList.contains("mt-live-view"))!.click();
	assert.equal(whyFirst.classList.contains("mt-live-editing"), true);
	whyFirst.find(el => el.classList.contains("mt-live-source"))!.dispatch("keydown", { key: "Escape" });
	assert.equal(whyFirst.classList.contains("mt-live-editing"), false);
	assert.equal(findRow().classList.contains("mt-row-editing"), true);

	// Second Escape (now with no field open) exits row edit mode.
	h.doc.dispatch("keydown", { key: "Escape", target: findRow() });
	assert.equal(findRow().classList.contains("mt-row-editing"), false);

	// Re-open the pencil: Enter on a button inside the row does not hijack the button,
	// whereas Enter on neutral space exits row edit mode.
	rowEditBtn().click();
	await h.flush();
	assert.equal(findRow().classList.contains("mt-row-editing"), true);
	const onButton = h.doc.dispatch("keydown", { key: "Enter", target: rowEditBtn() });
	assert.equal(onButton.defaultPrevented, false);
	assert.equal(findRow().classList.contains("mt-row-editing"), true);

	const onNeutral = h.doc.dispatch("keydown", { key: "Enter", target: findRow() });
	assert.equal(onNeutral.defaultPrevented, true);
	assert.equal(findRow().classList.contains("mt-row-editing"), false);

	// Enter inside an unchanged field also exits row edit mode without making a backend call.
	rowEditBtn().click();
	await h.flush();
	const rowBeforeSave = findRow();
	const concept = conceptField();
	concept.find(el => el.classList.contains("mt-live-view"))!.click();
	concept.find(el => el.classList.contains("mt-live-source"))!.dispatch("keydown", { key: "Enter" });
	assert.equal(concept.classList.contains("mt-live-editing"), false);
	assert.equal(rowBeforeSave.classList.contains("mt-row-editing"), false);
	assert.deepEqual(calls, []);

	// Ctrl+Enter inserts a newline and keeps both the field and row open; plain Enter saves and exits row mode.
	rowEditBtn().click();
	await h.flush();
	const rowDuringMultiline = findRow();
	const whyEditField = whyField();
	whyEditField.find(el => el.classList.contains("mt-live-view"))!.click();
	const whySource = whyEditField.find(el => el.classList.contains("mt-live-source"))!;
	whySource.value = "First line";
	whySource.setSelectionRange(whySource.value.length, whySource.value.length);
	whySource.dispatch("keydown", { key: "Enter", ctrlKey: true });
	assert.equal(whySource.value, "First line\n");
	assert.equal(whyEditField.classList.contains("mt-live-editing"), true);
	assert.equal(rowDuringMultiline.classList.contains("mt-row-editing"), true);

	whySource.value += "Second line";
	whySource.dispatch("keydown", { key: "Enter" });
	assert.equal(whyEditField.classList.contains("mt-live-editing"), false);
	assert.equal(rowDuringMultiline.classList.contains("mt-row-editing"), false);
	await h.flush();
	assert.deepEqual(calls, [{ name: "update-entry", input: { id: "e1", edits: { whyHappened: "First line\nSecond line" } } }]);
	assert.equal(findRow().classList.contains("mt-row-editing"), false);

	h.cleanup();
});
