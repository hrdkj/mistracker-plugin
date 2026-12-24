import { test } from "node:test";
import assert from "node:assert/strict";
import type { JobStatus } from "../src/contract.ts";
import { jobText } from "../src/job-line.ts";
import { outdatedText } from "../src/review.ts";
import { importText, modelText } from "../src/settings.ts";

const job = (fields: Partial<JobStatus>): JobStatus => ({
	kind: "import",
	model: "Model A",
	total: 0,
	done: 0,
	written: 0,
	empty: 0,
	failed: 0,
	running: false,
	cancelled: false,
	stopped: false,
	...fields,
});

test("a running job shows its progress and model", () => {
	assert.equal(jobText(job({ running: true, total: 3, done: 1 })), "Drafting entries with Model A: 1 of 3 done.");
	assert.equal(jobText(job({ kind: "rewrite", running: true, total: 2, done: 0 })), "Suggesting rewrites with Model A: 0 of 2 done.");
	assert.equal(jobText(job({ running: true, cancelled: true, total: 3, done: 2 })), "Cancelling with Model A: 2 of 3 done.");
});

test("failures are counted, with the latest message when there is one", () => {
	assert.equal(jobText(job({ running: true, total: 3, done: 2, failed: 1 })), "Drafting entries with Model A: 2 of 3 done. 1 request failed.");
	assert.equal(
		jobText(job({ total: 4, done: 4, written: 2, failed: 2, error: "Rate limited." })),
		"Drafted 2 entries for review. 2 requests failed: Rate limited.",
	);
});

test("a finished import counts drafts and problems with nothing worth an entry", () => {
	assert.equal(jobText(job({ total: 1, done: 1, written: 1 })), "Drafted 1 entry for review.");
	assert.equal(jobText(job({ total: 3, done: 3, written: 0, empty: 3 })), "Drafted 0 entries for review; 3 problems had nothing worth an entry.");
	assert.equal(jobText(job({ total: 2, done: 2, written: 1, empty: 1 })), "Drafted 1 entry for review; 1 problem had nothing worth an entry.");
});

test("a finished rewrite counts suggestions", () => {
	assert.equal(jobText(job({ kind: "rewrite", total: 1, done: 1, written: 1 })), "Suggested 1 rewrite for review.");
	assert.equal(jobText(job({ kind: "rewrite", total: 5, done: 5, written: 5 })), "Suggested 5 rewrites for review.");
});

test("a cancelled job says so before what it finished", () => {
	assert.equal(jobText(job({ cancelled: true, total: 5, done: 2, written: 2 })), "Cancelled. Drafted 2 entries for review.");
	assert.equal(
		jobText(job({ kind: "rewrite", cancelled: true, total: 5, done: 1, written: 0, failed: 1 })),
		"Cancelled. Suggested 0 rewrites for review. 1 request failed.",
	);
});

test("a job stopped by failures says what was not sent", () => {
	assert.equal(jobText(job({ running: true, stopped: true, total: 40, done: 3, failed: 3 })), "Stopping with Model A: 3 of 40 done. 3 requests failed.");
	assert.equal(
		jobText(job({ stopped: true, total: 40, done: 5, failed: 5, error: "Invalid key." })),
		"Stopped because 3 requests in a row failed; 35 requests were not sent. Drafted 0 entries for review. 5 requests failed: Invalid key.",
	);
	assert.equal(
		jobText(job({ kind: "rewrite", stopped: true, total: 6, done: 5, written: 2, failed: 3 })),
		"Stopped because 3 requests in a row failed; 1 request was not sent. Suggested 2 rewrites for review. 3 requests failed.",
	);
});

test("an import says what it added, filled in and left alone", () => {
	const none = { added: 0, updated: 0, skipped: 0, drafts: 0, looks: 0 };
	assert.equal(importText({ ...none, added: 1 }), "Imported 1 new entry.");
	assert.equal(
		importText({ added: 3, updated: 1, skipped: 2, drafts: 4, looks: 1, style: "restored", model: "restored" }),
		"Imported 3 new entries; updated 1 with newer edits; skipped 2 you already had; added 4 still waiting for you to save or dismiss. Restored your writing style, your drafting model, and the look of 1 subject.",
	);
	assert.equal(importText({ ...none, style: "restored", looks: 2 }), "Imported 0 new entries. Restored your writing style and the look of 2 subjects.");
	assert.equal(importText({ ...none, style: "kept" }), "Imported 0 new entries. Kept the writing style you have here, not the one in the file.");
	assert.equal(
		importText({ ...none, style: "kept", model: "kept" }),
		"Imported 0 new entries. Kept the writing style and drafting model you have here, not the ones in the file.",
	);
});

test("a job with nothing to do says there was nothing", () => {
	assert.equal(jobText(job({})), "No new problems to import.");
	assert.equal(jobText(job({ kind: "rewrite" })), "Every entry already uses the current writing style.");
});

test("the outdated notice counts entries", () => {
	assert.match(outdatedText(1), /^1 saved entry was written with older writing rules/);
	assert.match(outdatedText(2), /^2 saved entries were written with older writing rules/);
	assert.match(outdatedText(0), /^0 saved entries were /);
	assert.match(outdatedText(1), /one model request per entry; you review every change before it applies\.$/);
});

test("the model row names the model that will be used", () => {
	assert.equal(modelText({ model: "Model A" }, true), "Using Model A.");
	assert.equal(modelText({ model: "Model B" }, false), "No model chosen. Imports and rewrites use Model B, from your LearnHarness settings.");
	assert.throws(() => modelText({ model: null, modelError: "No model is configured." }, false), { message: "No model is configured." });
	assert.throws(() => modelText({ model: null }, true), { message: "No model is available." });
});
