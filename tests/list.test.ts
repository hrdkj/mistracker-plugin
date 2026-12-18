import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Entry } from "../src/contract.ts";
import { STORE_FILE } from "../src/store.ts";
import type { ListMistakesDetails } from "../src/tool.ts";
import { setup } from "./helpers.ts";

function makeEntry(overrides: Partial<Entry> & { id: string }): Entry {
	return {
		subject: "Calculus",
		concept: "Chain rule inner derivative",
		cause: "Forgot",
		whyHappened: "I differentiated the outer function and dropped the derivative of the inner term.",
		howToAvoid: "When differentiating a composite function, mark the inner expression before computing.",
		status: "saved",
		chatId: "chat1",
		sessionTitle: "Derivatives practice",
		problemStatement: "Differentiate sin(3x^2).",
		toolCallId: `call-${overrides.id}`,
		createdAt: "2026-03-01T10:00:00.000Z",
		updatedAt: "2026-03-01T10:00:00.000Z",
		...overrides,
	};
}

function setupWithEntries(entries: Entry[]) {
	const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mistracker-list-"));
	const map = Object.fromEntries(entries.map(entry => [entry.id, entry]));
	fs.writeFileSync(path.join(dataDirectory, STORE_FILE), JSON.stringify({ version: 2, revision: 1, entries: map }));
	return setup(dataDirectory);
}

test("list_mistakes handles an empty store cleanly", async () => {
	const { listTool, emitted } = setup();
	const result = await listTool().execute("c1", {});
	assert.equal(result.content[0].text, "No saved mistakes yet.");
	assert.deepEqual(result.details, { totalSaved: 0, matched: 0, returned: 0, truncated: false, offset: 0, nextOffset: null });
	assert.equal(emitted.length, 0);
});

test("list_mistakes returns only saved entries and never mutates the store", async () => {
	const { listTool, dataDirectory, emitted } = setupWithEntries([
		makeEntry({ id: "e-saved", status: "saved", concept: "Integration by parts" }),
		makeEntry({ id: "e-pending", status: "pending", concept: "Pending gap" }),
		makeEntry({ id: "e-dismissed", status: "dismissed", concept: "Dismissed gap" }),
		makeEntry({ id: "e-deleted", status: "deleted", concept: "Deleted gap" }),
	]);
	const before = fs.readFileSync(path.join(dataDirectory, STORE_FILE), "utf8");
	const result = await listTool().execute("c1", {});
	const text = result.content[0].text as string;
	assert.match(text, /Integration by parts/);
	assert.doesNotMatch(text, /Pending gap|Dismissed gap|Deleted gap/);
	assert.deepEqual(result.details, { totalSaved: 1, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.equal(fs.readFileSync(path.join(dataDirectory, STORE_FILE), "utf8"), before);
	assert.equal(emitted.length, 0);
});

test("list_mistakes sorts newest-first by timestamp, handling timezone offsets, malformed dates and id ties", async () => {
	const { listTool } = setupWithEntries([
		makeEntry({ id: "e-old", concept: "Older concept", createdAt: "2026-01-01T00:00:00.000Z" }),
		makeEntry({ id: "e-offset", concept: "Offset earlier UTC", createdAt: "2026-03-10T10:30:00+02:00" }),
		makeEntry({ id: "e-utc", concept: "UTC later instant", createdAt: "2026-03-10T09:00:00.000Z" }),
		makeEntry({ id: "e-tie-b", concept: "Tie B", createdAt: "2026-03-10T12:00:00.000Z" }),
		makeEntry({ id: "e-tie-a", concept: "Tie A", createdAt: "2026-03-10T12:00:00.000Z" }),
		makeEntry({ id: "e-new", concept: "Newest concept", createdAt: "2026-04-01T00:00:00.000Z" }),
		makeEntry({ id: "e-bad-date", concept: "Malformed date", createdAt: "not-a-date" }),
		makeEntry({ id: "e-missing-date", concept: "Missing date", createdAt: undefined as unknown as string }),
	]);
	const result = await listTool().execute("c1", {});
	const text = result.content[0].text as string;
	assert.match(text, /saved learner notes, newest first/);
	const order = ["Newest concept", "Tie A", "Tie B", "UTC later instant", "Offset earlier UTC", "Older concept", "Malformed date", "Missing date"].map(label =>
		text.indexOf(label),
	);
	for (let i = 0; i < order.length; i++) {
		assert.ok(order[i]! >= 0, `missing item at index ${i}`);
		if (i > 0) assert.ok(order[i - 1]! < order[i]!, `expected index ${i - 1} before ${i}`);
	}
});

test("list_mistakes filters by subject, query across fields, and combined subject + query", async () => {
	const { listTool } = setupWithEntries([
		makeEntry({
			id: "e1",
			subject: "Linear Algebra",
			concept: "Eigenvalue multiplicity",
			whyHappened: "I assumed geometric multiplicity always equals algebraic multiplicity.",
			howToAvoid: "When diagonalizing a matrix, compute the nullspace dimension for repeated roots.",
		}),
		makeEntry({
			id: "e2",
			subject: "Linear Algebra",
			concept: "Matrix rank",
			whyHappened: "I counted non-zero rows before reducing to row echelon form.",
			howToAvoid: "Row-reduce completely before counting pivots.",
		}),
		makeEntry({
			id: "e3",
			subject: "Organic Chemistry",
			concept: "SN1 vs SN2 solvent",
			whyHappened: "I picked a protic solvent for a secondary substrate undergoing inversion.",
			howToAvoid: "When inversion is required, choose a polar aprotic solvent.",
		}),
	]);

	const bySubject = await listTool().execute("c1", { subject: "  linear  " });
	assert.deepEqual(bySubject.details, { totalSaved: 3, matched: 2, returned: 2, truncated: false, offset: 0, nextOffset: null });
	assert.match(bySubject.content[0].text, /Eigenvalue multiplicity/);
	assert.match(bySubject.content[0].text, /Matrix rank/);
	assert.doesNotMatch(bySubject.content[0].text, /Organic Chemistry/);

	const byQuerySubject = await listTool().execute("c1b", { query: "organic" });
	assert.deepEqual(byQuerySubject.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(byQuerySubject.content[0].text, /Organic Chemistry/);

	const byQueryConcept = await listTool().execute("c2", { query: "SOLVENT" });
	assert.deepEqual(byQueryConcept.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(byQueryConcept.content[0].text, /SN1 vs SN2 solvent/);

	const byQueryWhy = await listTool().execute("c3", { query: "echelon" });
	assert.deepEqual(byQueryWhy.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(byQueryWhy.content[0].text, /Matrix rank/);

	const byQueryAvoid = await listTool().execute("c4", { query: "nullspace" });
	assert.deepEqual(byQueryAvoid.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(byQueryAvoid.content[0].text, /Eigenvalue multiplicity/);

	const combined = await listTool().execute("c5", { subject: "linear algebra", query: "pivots" });
	assert.deepEqual(combined.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(combined.content[0].text, /Matrix rank/);
	assert.doesNotMatch(combined.content[0].text, /Eigenvalue multiplicity/);

	const multiWordCrossField = await listTool().execute("c5b", { query: "pivots algebra" });
	assert.deepEqual(multiWordCrossField.details, { totalSaved: 3, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(multiWordCrossField.content[0].text, /Matrix rank/);

	const nonStringFilters = await listTool().execute("c5c", { subject: 123, query: ["bad"] });
	assert.deepEqual(nonStringFilters.details, { totalSaved: 3, matched: 3, returned: 3, truncated: false, offset: 0, nextOffset: null });

	const noMatch = await listTool().execute("c6", { subject: "Physics" });
	assert.deepEqual(noMatch.details, { totalSaved: 3, matched: 0, returned: 0, truncated: false, offset: 0, nextOffset: null });
	assert.equal(noMatch.content[0].text, "No saved mistakes matched the filter (3 saved total). Saved subjects: Linear Algebra (2), Organic Chemistry (1).");
});

test("list_mistakes clamps limit safely (default 8, min 1, max 15, non-integer/invalid)", async () => {
	const entries = Array.from({ length: 20 }, (_, i) =>
		makeEntry({
			id: `e-${String(i).padStart(2, "0")}`,
			subject: "Calculus",
			concept: `Concept ${i}`,
			whyHappened: `Why ${i}.`,
			howToAvoid: `Avoid ${i}.`,
			createdAt: `2026-03-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
		}),
	);
	const { listTool } = setupWithEntries(entries);

	const def = await listTool().execute("c1", {});
	assert.deepEqual(def.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });

	const zero = await listTool().execute("c2", { limit: 0 });
	assert.deepEqual(zero.details, { totalSaved: 20, matched: 20, returned: 1, truncated: true, offset: 0, nextOffset: 1 });

	const negative = await listTool().execute("c3", { limit: -5 });
	assert.deepEqual(negative.details, { totalSaved: 20, matched: 20, returned: 1, truncated: true, offset: 0, nextOffset: 1 });

	const fraction = await listTool().execute("c4", { limit: 3.9 });
	assert.deepEqual(fraction.details, { totalSaved: 20, matched: 20, returned: 3, truncated: true, offset: 0, nextOffset: 3 });

	const huge = await listTool().execute("c5", { limit: 50 });
	assert.equal(huge.details.returned, 15);
	assert.equal(huge.details.truncated, true);

	const invalid = await listTool().execute("c6", { limit: Number.NaN });
	assert.deepEqual(invalid.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });

	const infinityLimit = await listTool().execute("c6b", { limit: Number.POSITIVE_INFINITY });
	assert.deepEqual(infinityLimit.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });

	const stringLimit = await listTool().execute("c6c", { limit: "5" });
	assert.deepEqual(stringLimit.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });

	const nullLimit = await listTool().execute("c6d", { limit: null });
	assert.deepEqual(nullLimit.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });

	const omittedParams = await listTool().execute("c7", undefined);
	assert.deepEqual(omittedParams.details, { totalSaved: 20, matched: 20, returned: 8, truncated: true, offset: 0, nextOffset: 8 });
	assert.match(omittedParams.content[0].text, /^Showing entries 1-8 of 20 saved mistakes/);
	assert.match(omittedParams.content[0].text, /12 more matching entries\. Call again with offset 8 for the next ones/);
});

test("list_mistakes enforces 2500-char hard budget and sanitizes long or control-char fields", async () => {
	const longWhy = "I missed the sign change when moving terms across the boundary. ".repeat(32).slice(0, 2000);
	const longAvoid = "Check every sign after expanding the brackets and verify at zero. ".repeat(32).slice(0, 2000);
	const entries = Array.from({ length: 8 }, (_, i) =>
		makeEntry({
			id: `long-${i}`,
			subject: `Organic\tChemistry\n${i}`,
			concept: `Mechanism\r\nstep\u0000 ${i} ${"x".repeat(180)}`,
			whyHappened: longWhy,
			howToAvoid: longAvoid,
			createdAt: `2026-04-${String(i + 10).padStart(2, "0")}T00:00:00.000Z`,
		}),
	);
	const { listTool } = setupWithEntries(entries);

	const result = await listTool().execute("c1", { limit: 8 });
	const text = result.content[0].text as string;
	assert.ok(text.length <= 2500, `expected <= 2500 chars, got ${text.length}`);
	assert.ok(result.details.returned >= 1 && result.details.returned < 8);
	assert.equal(result.details.totalSaved, 8);
	assert.equal(result.details.matched, 8);
	assert.equal(result.details.truncated, true);
	// biome-ignore lint/suspicious/noControlCharactersInRegex: checks that control characters were stripped.
	assert.doesNotMatch(text, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/);
	assert.match(text, /Organic Chemistry 7/);
	assert.match(text, new RegExp(`Call again with offset ${result.details.returned} for the next ones`));
	assert.equal(result.details.nextOffset, result.details.returned);

	const singleLong = setupWithEntries([makeEntry({ id: "single-long", whyHappened: longWhy, howToAvoid: longAvoid })]);
	const singleResult = await singleLong.listTool().execute("c2", {});
	assert.ok(singleResult.content[0].text.length <= 2500);
	assert.deepEqual(singleResult.details, { totalSaved: 1, matched: 1, returned: 1, truncated: true, offset: 0, nextOffset: null });

	const surrogateBoundary = `${"a".repeat(218)}\u{1D465} trailing text`;
	const surrogateSetup = setupWithEntries([makeEntry({ id: "surrogate-1", whyHappened: surrogateBoundary })]);
	const surrogateResult = await surrogateSetup.listTool().execute("c3", {});
	const surrogateText = surrogateResult.content[0].text as string & { isWellFormed(): boolean };
	assert.equal(surrogateText.isWellFormed(), true);
	assert.doesNotMatch(surrogateText, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
	assert.deepEqual(surrogateResult.details, { totalSaved: 1, matched: 1, returned: 1, truncated: true, offset: 0, nextOffset: null });
});

test("list_mistakes pages through matches with offset", async () => {
	const entries = Array.from({ length: 20 }, (_, i) =>
		makeEntry({
			id: `e-${String(i).padStart(2, "0")}`,
			subject: i % 2 ? "Linear Algebra" : "Calculus",
			concept: `Concept ${i}`,
			whyHappened: `Why ${i}.`,
			howToAvoid: `Avoid ${i}.`,
			createdAt: `2026-03-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
		}),
	);
	const { listTool } = setupWithEntries(entries);

	const pages: string[] = [];
	let offset: number | null = 0;
	while (offset !== null) {
		const page: { content: { text?: string }[]; details: ListMistakesDetails } = await listTool().execute(`p${offset}`, {
			subject: "linear",
			limit: 4,
			offset,
		});
		assert.equal(page.details.offset, offset);
		assert.equal(page.details.matched, 10);
		pages.push(page.content[0]?.text ?? "");
		offset = page.details.nextOffset;
	}
	assert.equal(pages.length, 3);
	assert.match(pages[0]!, /^Showing entries 1-4 of 10 matching saved mistakes \(20 saved total/);
	assert.match(pages[0]!, /6 more matching entries\. Call again with offset 4/);
	assert.match(pages[2]!, /^Showing entries 9-10 of 10 matching/);
	assert.doesNotMatch(pages[2]!, /Call again/);
	const concepts = pages.join("\n").match(/Concept \d+/g);
	assert.deepEqual(concepts, [
		"Concept 19",
		"Concept 17",
		"Concept 15",
		"Concept 13",
		"Concept 11",
		"Concept 9",
		"Concept 7",
		"Concept 5",
		"Concept 3",
		"Concept 1",
	]);
	assert.match(pages[1]!, /^5\. \[Linear Algebra\] Concept 11/m, "numbering continues across pages");

	const last = await listTool().execute("last", { subject: "linear", limit: 4, offset: 8 });
	assert.deepEqual(last.details, { totalSaved: 20, matched: 10, returned: 2, truncated: false, offset: 8, nextOffset: null });

	const past = await listTool().execute("past", { subject: "linear", offset: 10 });
	assert.deepEqual(past.details, { totalSaved: 20, matched: 10, returned: 0, truncated: false, offset: 10, nextOffset: null });
	assert.match(past.content[0].text, /No more saved mistakes: offset 10 is past the last of 10 matches\./);

	for (const bad of [-3, Number.NaN, "4", null]) {
		const result = await listTool().execute("bad", { subject: "linear", limit: 4, offset: bad });
		assert.equal(result.details.offset, 0, `offset ${String(bad)} falls back to 0`);
	}
	const fraction = await listTool().execute("frac", { subject: "linear", limit: 4, offset: 4.7 });
	assert.equal(fraction.details.offset, 4);
});

test("list_mistakes summary fits a whole subject in one call, one line per entry", async () => {
	const longNote = "A long note that the summary must leave out. ".repeat(40);
	const entries = Array.from({ length: 34 }, (_, i) =>
		makeEntry({
			id: `${String(i).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`,
			subject: "Deep Learning",
			concept: `Concept ${i} about ${"tensor shapes ".repeat(5)}`.trim(),
			whyHappened: longNote,
			howToAvoid: longNote,
			createdAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
		}),
	);
	const { listTool } = setupWithEntries(entries);

	const result = await listTool().execute("s1", { subject: "deep", detail: "summary" });
	const text = result.content[0].text as string;
	assert.deepEqual(result.details, { totalSaved: 34, matched: 34, returned: 34, truncated: false, offset: 0, nextOffset: null });
	assert.ok(text.length <= 6000, `expected <= 6000 chars, got ${text.length}`);
	assert.match(text, /^Showing entries 1-34 of 34 saved mistakes \(one line each, newest first\):/);
	assert.match(text, /^1\. \[Deep Learning\] Concept 33 about tensor shapes .*\(Forgot, 2026-12-04\) id:00000033$/m);
	assert.match(text, /^34\. \[Deep Learning\] Concept 0 about .* id:00000000$/m);
	assert.doesNotMatch(text, /Why:|Avoid:|long note/);
	assert.match(text, /Fetch an entry's full notes with ids before you quiz on it\.\)$/);

	const paged = await listTool().execute("s2", { detail: "summary", limit: 10, offset: 30 });
	assert.deepEqual(paged.details, { totalSaved: 34, matched: 34, returned: 4, truncated: false, offset: 30, nextOffset: null });
	const capped = await listTool().execute("s3", { detail: "summary", limit: 500 });
	assert.equal(capped.details.returned, 34, "summary allows up to 60 per call");
	const fullStillCapped = await listTool().execute("s4", { detail: "full", limit: 60 });
	assert.ok(fullStillCapped.details.returned <= 15);
	const unknownDetail = await listTool().execute("s5", { detail: "everything" });
	assert.match(unknownDetail.content[0].text, /Why:/, "unknown detail falls back to full");
});

test("list_mistakes ids returns the requested entries with their full notes, in the order asked", async () => {
	const longWhy = `${"I mixed up the two rules again. ".repeat(20)}END-OF-WHY`;
	const { listTool } = setupWithEntries([
		makeEntry({ id: "11111111-aaaa-4bbb-8ccc-dddddddddddd", concept: "First concept", whyHappened: longWhy }),
		makeEntry({ id: "22222222-aaaa-4bbb-8ccc-dddddddddddd", concept: "Second concept" }),
		makeEntry({ id: "33333333-aaaa-4bbb-8ccc-dddddddddddd", concept: "Dismissed concept", status: "dismissed" }),
	]);

	const result = await listTool().execute("i1", {
		ids: ["22222222", " 11111111-AAAA-4bbb-8ccc-dddddddddddd ", "22222222", "33333333", "99999999", "abc"],
		subject: "Nope",
		offset: 5,
	});
	const text = result.content[0].text as string;
	assert.match(text, /^Showing 2 requested saved mistakes:/);
	assert.ok(text.indexOf("Second concept") < text.indexOf("First concept"), "keeps the requested order");
	assert.match(text, /END-OF-WHY/, "ids lookup keeps notes the full page would cut at 220 characters");
	assert.doesNotMatch(text, /Dismissed concept/);
	assert.match(text, /Not found \(deleted, dismissed or never saved\): 33333333, 99999999, abc\.$/);
	assert.deepEqual(result.details, {
		totalSaved: 2,
		matched: 2,
		returned: 2,
		truncated: false,
		offset: 0,
		nextOffset: null,
		missing: ["33333333", "99999999", "abc"],
	});

	const none = await listTool().execute("i2", { ids: ["99999999"] });
	assert.match(none.content[0].text, /^None of the requested ids match a saved mistake\./);
	assert.equal(none.details.returned, 0);

	const tooShort = await listTool().execute("i3", { ids: ["1", "22"] });
	assert.deepEqual(tooShort.details.missing, ["1", "22"], "a prefix shorter than 8 characters matches nothing");
	assert.equal(tooShort.details.returned, 0);
});

test("list_mistakes summary shows the whole id when the short one would be ambiguous", async () => {
	const { listTool } = setupWithEntries([
		makeEntry({ id: "seed-entry-one", concept: "Seed one", createdAt: "2026-03-03T00:00:00.000Z" }),
		makeEntry({ id: "seed-entry-two", concept: "Seed two", createdAt: "2026-03-02T00:00:00.000Z" }),
		makeEntry({ id: "demo", concept: "Short demo id", createdAt: "2026-03-01T00:00:00.000Z" }),
	]);
	const summary = await listTool().execute("a1", { detail: "summary" });
	const text = summary.content[0].text as string;
	assert.match(text, /Seed one .* id:seed-entry-one$/m);
	assert.match(text, /Seed two .* id:seed-entry-two$/m);
	assert.match(text, /Short demo id .* id:demo$/m);
	assert.match(text, /:\n\n1\. .*\n2\. .*\n3\. /, "summary lines are not separated by blank lines");

	const byIds = await listTool().execute("a2", { ids: ["seed-entry-two", "demo"] });
	assert.equal(byIds.details.returned, 2);
	assert.match(byIds.content[0].text, /^1\. \[Calculus\] Seed two/m);
	assert.match(byIds.content[0].text, /^2\. \[Calculus\] Short demo id/m);
	const ambiguous = await listTool().execute("a3", { ids: ["seed-ent"] });
	assert.equal(ambiguous.details.returned, 2, "an ambiguous prefix returns every entry it matches");
});

test("list_mistakes query skips a missing field instead of failing", async () => {
	const seeded = makeEntry({ id: "seeded", concept: "Inverted dropout keeps the expected sum" });
	delete (seeded as Partial<Entry>).sessionTitle;
	const { listTool } = setupWithEntries([seeded, makeEntry({ id: "normal", concept: "Chain rule" })]);
	const result = await listTool().execute("q1", { query: "dropout" });
	assert.deepEqual(result.details, { totalSaved: 2, matched: 1, returned: 1, truncated: false, offset: 0, nextOffset: null });
	assert.match(result.content[0].text, /Inverted dropout/);
});

test("list_mistakes rejects when cancelled via signal", async () => {
	const { listTool } = setup();
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(listTool().execute("c1", {}, controller.signal), /cancelled/);
});
