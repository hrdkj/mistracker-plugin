import { test } from "node:test";
import assert from "node:assert/strict";
import {
	CLOSED_SUBJECTS_KEY,
	LIBRARY_VIEW_KEY,
	REVIEW_OPEN_KEY,
	hasNewReviewItems,
	readClosedSubjects,
	readLibraryView,
	readReviewOpen,
	writeClosedSubjects,
	writeLibraryView,
	writeReviewOpen,
	type FoldStorage,
} from "../src/review-fold.ts";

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

test("collapsed subjects persist and ignore corrupt or failing storage", () => {
	const storage = memory();
	assert.deepEqual([...readClosedSubjects(storage)], []);
	writeClosedSubjects(storage, new Set(["Algebra", "Optics"]));
	assert.deepEqual(JSON.parse(storage.data.get(CLOSED_SUBJECTS_KEY)!), ["Algebra", "Optics"]);
	assert.deepEqual([...readClosedSubjects(storage)], ["Algebra", "Optics"]);

	storage.setItem(CLOSED_SUBJECTS_KEY, "{not json");
	assert.deepEqual([...readClosedSubjects(storage)], []);
	storage.setItem(CLOSED_SUBJECTS_KEY, JSON.stringify({ not: "an array" }));
	assert.deepEqual([...readClosedSubjects(storage)], []);
	storage.setItem(CLOSED_SUBJECTS_KEY, JSON.stringify(["Math", 123, null]));
	assert.deepEqual([...readClosedSubjects(storage)], ["Math"]);

	assert.deepEqual([...readClosedSubjects(undefined)], []);
	assert.deepEqual([...readClosedSubjects(broken)], []);
	assert.doesNotThrow(() => writeClosedSubjects(broken, new Set(["Math"])));
	assert.doesNotThrow(() => writeClosedSubjects(undefined, new Set(["Math"])));
});

test("the library starts on the boxes unless the list was chosen", () => {
	const storage = memory();
	assert.equal(readLibraryView(storage), "boxes");
	writeLibraryView(storage, "list");
	assert.equal(storage.data.get(LIBRARY_VIEW_KEY), "list");
	assert.equal(readLibraryView(storage), "list");
	storage.setItem(LIBRARY_VIEW_KEY, "grid");
	assert.equal(readLibraryView(storage), "boxes");
	assert.equal(readLibraryView(broken), "boxes");
	assert.doesNotThrow(() => writeLibraryView(broken, "list"));
});

test("new review items are those missing from the snapshot", () => {
	const before = new Set(["a", "b"]);
	assert.equal(hasNewReviewItems(before, [{ id: "a" }]), false);
	assert.equal(hasNewReviewItems(before, [{ id: "a" }, { id: "c" }]), true);
	assert.equal(hasNewReviewItems(before, []), false);
});
