import { test } from "node:test";
import assert from "node:assert/strict";
import { REVIEW_OPEN_KEY, hasNewReviewItems, readReviewOpen, writeReviewOpen, type FoldStorage } from "../src/review-fold.ts";

const memory = (): FoldStorage & { data: Map<string, string> } => {
	const data = new Map<string, string>();
	return {
		data,
		getItem: key => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
	};
};
const broken: FoldStorage = {
	getItem: () => {
		throw new Error("denied");
	},
	setItem: () => {
		throw new Error("denied");
	},
};

test("the section is collapsed until opened, and the choice persists", () => {
	const storage = memory();
	assert.equal(readReviewOpen(storage), false);
	writeReviewOpen(storage, true);
	assert.equal(storage.data.get(REVIEW_OPEN_KEY), "1");
	assert.equal(readReviewOpen(storage), true);
	writeReviewOpen(storage, false);
	assert.equal(readReviewOpen(storage), false);
});

test("missing or failing storage falls back to collapsed without throwing", () => {
	assert.equal(readReviewOpen(undefined), false);
	assert.equal(readReviewOpen(broken), false);
	assert.doesNotThrow(() => writeReviewOpen(broken, true));
	assert.doesNotThrow(() => writeReviewOpen(undefined, true));
});

test("new review items are those missing from the snapshot", () => {
	const before = new Set(["a", "b"]);
	assert.equal(hasNewReviewItems(before, [{ id: "a" }]), false);
	assert.equal(hasNewReviewItems(before, [{ id: "a" }, { id: "c" }]), true);
	assert.equal(hasNewReviewItems(before, []), false);
});
