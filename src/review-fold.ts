/** Open/closed state of the library's To review section. Kept per browser in localStorage
 * rather than the data file: it is a view preference, not learner data. */

export const REVIEW_OPEN_KEY = "mistracker:review-open";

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

/** True when the review list holds an item that was not there when the job started. */
export function hasNewReviewItems(before: ReadonlySet<string>, review: readonly { id: string }[]): boolean {
	return review.some(item => !before.has(item.id));
}
