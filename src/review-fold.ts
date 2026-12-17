/** Open/closed state of the library's To review section and subject groups, and whether it starts
 * on the subject boxes or the full list. Kept per browser
 * in localStorage rather than the data file: these are view preferences, not learner data. */

export const REVIEW_OPEN_KEY = "mistracker:review-open";
export const CLOSED_SUBJECTS_KEY = "mistracker:closed-subjects";
export const LIBRARY_VIEW_KEY = "mistracker:library-view";

/** `boxes` shows one box per subject; `list` shows every subject's table. */
export type LibraryView = "boxes" | "list";

/** The part of Storage this needs, so tests can pass a fake. */
export type FoldStorage = Pick<Storage, "getItem" | "setItem">;

/** Collapsed unless the learner opened it before. Storage can be missing or throw (privacy modes). */
export function readReviewOpen(storage: FoldStorage | undefined): boolean {
	try {
		return storage?.getItem(REVIEW_OPEN_KEY) === "1";
	} catch {
		return false;
	}
}

export function writeReviewOpen(storage: FoldStorage | undefined, open: boolean): void {
	try {
		storage?.setItem(REVIEW_OPEN_KEY, open ? "1" : "0");
	} catch {
		/* The choice then lasts only this view. */
	}
}

/** Subjects stay open until collapsed; missing, corrupt or failing storage falls back to all open. */
export function readClosedSubjects(storage: FoldStorage | undefined): Set<string> {
	try {
		const raw = storage?.getItem(CLOSED_SUBJECTS_KEY);
		if (!raw) return new Set();
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return new Set();
		return new Set(parsed.filter((item): item is string => typeof item === "string"));
	} catch {
		return new Set();
	}
}

export function writeClosedSubjects(storage: FoldStorage | undefined, closed: ReadonlySet<string>): void {
	try {
		storage?.setItem(CLOSED_SUBJECTS_KEY, JSON.stringify([...closed]));
	} catch {
		/* The choice then lasts only this view. */
	}
}

/** Subject boxes unless the learner last chose the full list. */
export function readLibraryView(storage: FoldStorage | undefined): LibraryView {
	try {
		return storage?.getItem(LIBRARY_VIEW_KEY) === "list" ? "list" : "boxes";
	} catch {
		return "boxes";
	}
}

export function writeLibraryView(storage: FoldStorage | undefined, view: LibraryView): void {
	try {
		storage?.setItem(LIBRARY_VIEW_KEY, view);
	} catch {
		/* The choice then lasts only this view. */
	}
}

/** True when the review list holds an item that was not there when the job started. */
export function hasNewReviewItems(before: ReadonlySet<string>, review: readonly { id: string }[]): boolean {
	return review.some(item => !before.has(item.id));
}
