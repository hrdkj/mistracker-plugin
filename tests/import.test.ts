import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DRAFT_WORKER, REWRITE_WORKER, checkRewrite } from "../src/drafting.ts";
import { STORE_FILE, styleKey } from "../src/store.ts";
import { fields, setup, tempDir, type FakeSession } from "./helpers.ts";

const pose = (id: string, statement: string) => [
	{ role: "assistant", content: [{ type: "toolCall", id, name: "problem", arguments: { statement, modelSolution: `Reference for ${id}` } }] },
	{ role: "toolResult", toolCallId: id, toolName: "problem", isError: false, content: [] },
];
const thinking = (text: string) => ({ role: "custom", customType: "practice-thinking", content: `Your thinking:\n${text}`, display: true });
const tutor = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const conclude = (id: string, args: Record<string, unknown>, timestamp?: number) => [
	{
		role: "assistant",
		timestamp,
		content: [
			{ type: "thinking", thinking: "hidden reasoning" },
			{ type: "toolCall", id, name: "conclude", arguments: { verdict: `Verdict ${id}`, rung: null, retest: false, ...args } },
		],
	},
	{ role: "toolResult", toolCallId: id, toolName: "conclude", isError: false, content: [] },
];
const propose = (id: string) => [
	{ role: "assistant", content: [{ type: "toolCall", id, name: "propose_mistake", arguments: {} }] },
	{ role: "toolResult", toolCallId: id, toolName: "propose_mistake", isError: false, content: [], details: { proposalId: "x" } },
];

const MARCH = Date.parse("2026-03-01T10:00:00.000Z");

const practice: FakeSession = {
	id: "s1",
	title: "Bayes drills",
	kind: "practice",
	messages: [
		{ role: "user", content: "Practice Bayes." },
		...pose("q1", "Q1: P(D | +)?"),
		thinking("P(D|+) = P(+|D) = 0.9"),
		tutor("Not quite."),
		...conclude("c1", { outcome: "solvedWithHints", missClass: "structural" }, MARCH),
		tutor("You swapped the conditional."),
		...pose("q2", "Q2"),
		thinking("typo"),
		...conclude("c2", { outcome: "solved", missClass: "careless" }),
		...pose("q3", "Q3"),
		...conclude("c3", { outcome: "movedOn", missClass: "cue" }),
		...propose("m3"),
		...pose("q4", "Q4"),
		...conclude("c4", { outcome: "dismissed", missClass: null }),
		...pose("q5", "Q5"),
		...conclude("c5", { outcome: "solved", missClass: null }),
		...pose("q6", "Q6: base rates"),
		thinking("ignore the base rate"),
		...conclude("c6", { outcome: "surrendered", missClass: "discrimination" }),
	],
};
const busy: FakeSession = {
	id: "s2",
	title: "Live",
	kind: "practice",
	busy: true,
	messages: [...pose("b1", "B1"), ...conclude("bc1", { outcome: "movedOn", missClass: "structural" })],
};
const teach: FakeSession = {
	id: "s3",
	title: "Teach",
	kind: "teach",
	messages: [...pose("t1", "T1"), ...conclude("tc1", { outcome: "movedOn", missClass: "structural" })],
};

const drafted = {
	subject: "Probability",
	concept: "$P(A\\mid B) \\ne P(B\\mid A)$",
	cause: "Misconception",
	whyHappened: "I read P(D|+) as P(+|D).",
	howToAvoid: "When a test result is given, write which event is conditioned on first.",
};

function host(options: Parameters<typeof setup>[1] = {}) {
	return setup(undefined, {
		sessions: [practice, busy, teach],
		respond: (definition, task) => {
			if (definition === DRAFT_WORKER) return task.input.key === "s1:c1" ? { entry: drafted } : { entry: null };
			return { concept: "Rewritten concept", whyHappened: "I did X because I assumed Y.", howToAvoid: "When Z, do W." };
		},
		...options,
	});
}

test("scan finds real misses the agent did not propose, skipping busy and teaching sessions", async () => {
	const { call } = host();
	assert.deepEqual(await call("scan-sessions"), { sessions: 2, busy: 1, problems: 2, model: "Acme Strong", modelError: undefined });
});

test("import drafts pending entries for review, records every decision, and never drafts a problem twice", async () => {
	const { call, started, jobDone, emitted } = host();
	await call("start-import");
	const job = await jobDone();
	assert.deepEqual(
		{ total: job.total, written: job.written, empty: job.empty, failed: job.failed, kind: job.kind, model: job.model },
		{ total: 2, written: 1, empty: 1, failed: 0, kind: "import", model: "Acme Strong" },
	);
	assert.ok(emitted.includes("job") && emitted.includes("changed"));

	const draft = started.find(task => task.options.input.key === "s1:c1")!.options;
	assert.deepEqual(draft.model, { provider: "acme", id: "strong", thinkingLevel: "high" });
	assert.equal(draft.purpose, "user");
	assert.match(draft.prompt, /Allowed causes: "Misconception"\./);
	assert.match(draft.prompt, /Learner: Your thinking:\nP\(D\|\+\) = P\(\+\|D\) = 0\.9/);
	assert.match(draft.prompt, /Tutor concluded the problem \(outcome: solvedWithHints; miss class: structural\)\. Verdict: Verdict c1/);
	assert.match(draft.prompt, /Tutor: You swapped the conditional\./, "the tutor's closing words are included");
	assert.doesNotMatch(draft.prompt, /hidden reasoning|Q2/, "no hidden thinking and no other problems");

	const list = await call("list-entries");
	assert.equal(list.entries.length, 0, "drafts are not saved");
	assert.equal(list.review.length, 1);
	const [entry] = list.review;
	assert.deepEqual(
		{
			status: entry.status,
			origin: entry.origin,
			chatId: entry.chatId,
			toolCallId: entry.toolCallId,
			problemStatement: entry.problemStatement,
			createdAt: entry.createdAt,
			style: entry.style,
			cause: entry.cause,
		},
		{
			status: "pending",
			origin: "import",
			chatId: "s1",
			toolCallId: "c1",
			problemStatement: "Q1: P(D | +)?",
			createdAt: new Date(MARCH).toISOString(),
			style: styleKey(""),
			cause: "Misconception",
		},
	);

	assert.equal((await call("scan-sessions")).problems, 0, "drafted and empty problems are both remembered");
	await call("save-proposal", { id: entry.id });
	const after = await call("list-entries");
	assert.deepEqual([after.entries.length, after.review.length], [1, 0]);
});

test("a failed draft is not recorded, so the next import retries it", async () => {
	const { call, jobDone } = host({
		respond: (_definition, task) => (task.input.key === "s1:c1" ? { entry: { ...drafted, cause: "Mix-up" } } : { entry: null }),
	});
	await call("start-import");
	const job = await jobDone();
	assert.equal(job.failed, 1);
	assert.match(job.error, /Cause must be "Misconception"/);
	assert.equal((await call("scan-sessions")).problems, 1);
});

test("imported drafts waiting for review survive the 7-day pruning", () => {
	const dataDirectory = tempDir();
	const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
	const entry = (id: string, extra: object) => ({
		...fields,
		id,
		status: "pending",
		chatId: "s1",
		sessionTitle: "",
		problemStatement: "",
		toolCallId: id,
		createdAt: old,
		updatedAt: old,
		...extra,
	});
	fs.writeFileSync(
		path.join(dataDirectory, STORE_FILE),
		JSON.stringify({
			version: 2,
			revision: 1,
			entries: { imported: entry("imported", { origin: "import" }), agent: entry("agent", {}), gone: entry("gone", { origin: "import", status: "dismissed" }) },
		}),
	);
	setup(dataDirectory);
	assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDirectory, STORE_FILE), "utf8")).entries), ["imported"]);
});

test("a custom writing style reaches the practice agent, new proposals and drafts", async () => {
	const { call, registrations, tool, started, jobDone } = host();
	const style = "Write in German. Keep each sentence under 15 words.";
	const saved = await call("save-settings", { customStyle: `  ${style}\n` });
	assert.equal(saved.settings.customStyle, style);
	assert.equal(registrations.instructions.length, 1, "the old instructions are replaced, not added to");
	assert.match(registrations.instructions[0]!.text, /### The learner's writing preferences[\s\S]*Write in German\./);
	await assert.rejects(async () => call("save-settings", { customStyle: "x".repeat(2001) }), /at most 2000/);

	const id = (await tool("s1").execute("live", fields)).details.proposalId;
	assert.equal((await call("get-proposal", { id })).entry.style, styleKey(style));

	await call("start-import");
	await jobDone();
	assert.match(started[0]!.options.prompt, /Write in German\./);

	await call("save-settings", { customStyle: "" });
	assert.doesNotMatch(registrations.instructions[0]!.text, /writing preferences/);
});

test("entries from older writing rules get rewrites to review; accepting applies them", async () => {
	const { call, tool, started, jobDone } = host();
	const current = (await tool("s1").execute("live", fields)).details.proposalId;
	await call("save-proposal", { id: current });
	const legacy = { ...fields, id: randomUUID(), chatId: "s1", toolCallId: "m3", problemStatement: "Q3", createdAt: "2026-01-01T00:00:00.000Z" };
	const legacy2 = { ...legacy, id: randomUUID(), toolCallId: "nowhere" };
	await call("import-json", { text: JSON.stringify({ format: "mistracker-export", version: 1, entries: [legacy, legacy2] }) });
	assert.equal((await call("list-entries")).outdated, 2, "entries without a style predate this format; the agent's new one is current");

	await call("start-rewrite");
	const job = await jobDone();
	assert.deepEqual([job.kind, job.total, job.written], ["rewrite", 2, 2]);
	const prompts = Object.fromEntries(started.map(task => [task.options.input.entryId, task.options.prompt]));
	assert.match(
		prompts[legacy.id]!,
		/## Entry to rewrite[\s\S]*Concept: Conditional probability direction[\s\S]*## Transcript of the problem[\s\S]*Tutor posed the problem:\nQ3/,
		"a proposal's transcript is found through its propose_mistake call",
	);
	assert.match(prompts[legacy2.id]!, /## Problem\nQ3/, "without a transcript the stored problem is used");
	assert.ok(started.every(task => task.definitionId === REWRITE_WORKER));

	let list = await call("list-entries");
	assert.equal(list.outdated, 0);
	assert.equal(list.review.length, 2);
	const restored = host();
	await restored.call("import-json", { text: (await call("export-json")).content });
	assert.equal((await restored.call("list-entries")).review.length, 2, "suggested rewrites, which cost a request each, are in the backup");

	const accepted = await call("accept-rewrite", { id: legacy.id, edits: { howToAvoid: "My own fix." } });
	assert.deepEqual(
		[accepted.entry.concept, accepted.entry.howToAvoid, accepted.entry.style, accepted.entry.rewrite],
		["Rewritten concept", "My own fix.", styleKey(""), undefined],
	);
	const kept = await call("dismiss-rewrite", { id: legacy2.id });
	assert.deepEqual([kept.entry.concept, kept.entry.style, kept.entry.rewrite], [fields.concept, styleKey(""), undefined]);
	list = await call("list-entries");
	assert.deepEqual([list.outdated, list.review.length], [0, 0]);
	await assert.rejects(async () => call("accept-rewrite", { id: legacy.id }), /no suggested rewrite/);
});

test("drafting needs an available model and never falls back silently", async () => {
	const none = host({ catalog: { models: [], defaults: null, slots: { strong: null, cheap: null, vision: null } } });
	assert.match((await none.call("scan-sessions")).modelError, /No model is configured/);
	await assert.rejects(async () => none.call("start-import"), /No model is configured/);

	const chosen = host();
	await chosen.call("save-settings", { model: { provider: "acme", id: "gone" } });
	await assert.rejects(async () => chosen.call("start-import"), /chosen in Mistracker's settings is not available/);
	await chosen.call("save-settings", { model: { provider: "acme", id: "cheap" } });
	await chosen.call("start-import");
	await chosen.jobDone();
	assert.deepEqual(chosen.started[0]!.options.model, { provider: "acme", id: "cheap" });
	assert.deepEqual((await chosen.call("save-settings", { model: null })).settings, { customStyle: "" });
	await assert.rejects(async () => chosen.call("save-settings", { model: { provider: "" } }), /Choose a model/);
});

test("only one job runs at a time", async () => {
	const { call, jobDone } = host({ respond: () => new Promise(resolve => setTimeout(() => resolve({ entry: null }), 5)) });
	await call("start-import");
	await assert.rejects(async () => call("start-rewrite"), /already running/);
	await jobDone();
});

test("drafts from one session run in order and see the subjects chosen before them", async () => {
	const { call, started, jobDone } = host({
		respond: (_definition, task) => {
			if (task.input.key === "s1:c1") return { entry: { ...drafted, subject: "Statistics" } };
			if (task.input.key === "s1:c6") return { entry: { ...drafted, cause: "Mix-up", subject: "Statistics" } };
			return { entry: null };
		},
	});
	await call("start-import");
	await jobDone();
	const prompt = (key: string) => started.find(task => task.options.input.key === key)!.options.prompt as string;
	assert.doesNotMatch(prompt("s1:c1"), /Subjects already used/);
	assert.match(prompt("s1:c6"), /Subjects already used for this session: "Statistics"\./);
	assert.match(
		prompt("s1:c6"),
		/Existing subjects \(reuse one only if this problem belongs to that course\): "Statistics"\./,
		"drafts waiting for review count as existing subjects",
	);
});

test("settings show the writing style, the default rules and the model in use", async () => {
	const { call } = host();
	const view = await call("get-settings");
	assert.deepEqual(view.settings, { customStyle: "" });
	assert.match(view.defaultRules, /### Writing the entry/);
	assert.equal(view.model, "Acme Strong");
	assert.equal(view.modelError, undefined);
	await call("save-settings", { model: { provider: "acme", id: "cheap" } });
	assert.equal((await call("get-settings")).model, "Acme Cheap");

	const none = host({ catalog: { models: [], defaults: null, slots: { strong: null, cheap: null, vision: null } } });
	const empty = await none.call("get-settings");
	assert.equal(empty.model, null);
	assert.match(empty.modelError, /No model is configured/);
});

test("cancel stops the running task and starts no more", async () => {
	const { call, started, cancelled, jobDone } = host({ respond: () => new Promise(resolve => setTimeout(() => resolve({ entry: null }), 20)) });
	assert.equal((await call("start-import")).job.total, 2);
	const { job } = await call("cancel-job");
	assert.equal(job.cancelled, true);
	assert.deepEqual(cancelled, ["task-1"]);
	const done = await jobDone();
	assert.equal(done.running, false);
	assert.equal(done.cancelled, true);
	assert.equal(started.length, 1, "the second problem of the session never starts");
	assert.deepEqual(await call("cancel-job"), { job: done }, "cancelling a finished job changes nothing");
});

/** A session with `count` missed problems, c0 to c<count-1>. */
const missed = (id: string, count: number): FakeSession => ({
	id,
	title: id,
	kind: "practice",
	messages: Array.from({ length: count }, (_, n) => [...pose(`q${n}`, `Q${n}`), ...conclude(`c${n}`, { outcome: "movedOn", missClass: "structural" })]).flat(),
});

test("a job stops when three requests in a row fail, and the rest can be drafted later", async () => {
	let broken = true;
	const { call, started, jobDone } = host({
		sessions: [missed("s1", 10)],
		respond: () => {
			if (broken) throw new Error("401 invalid key");
			return { entry: null };
		},
	});
	await call("start-import");
	const job = await jobDone();
	assert.deepEqual([started.length, job.total, job.done, job.failed, job.stopped, job.error], [3, 10, 3, 3, true, "401 invalid key"]);
	assert.equal((await call("scan-sessions")).problems, 10, "nothing was recorded as handled");

	broken = false;
	await call("start-import");
	const again = await jobDone();
	assert.deepEqual([again.done, again.empty, again.failed, again.stopped], [10, 10, 0, false]);
});

test("a dead connection stops parallel sessions too, after at most the requests already on their way", async () => {
	const { call, started, jobDone } = host({
		sessions: Array.from({ length: 8 }, (_, n) => missed(`p${n}`, 5)),
		respond: () => {
			throw new Error("401 invalid key");
		},
	});
	await call("start-import");
	assert.equal((await jobDone()).stopped, true);
	assert.ok(started.length <= 5, `${started.length} requests were sent`);
});

test("scattered failures, and answers without a usable entry, don't stop a job", async () => {
	let n = 0;
	const flaky = host({
		sessions: [missed("s1", 9)],
		respond: () => {
			if (n++ % 3 !== 2) throw new Error("Overloaded");
			return { entry: null };
		},
	});
	await flaky.call("start-import");
	const job = await flaky.jobDone();
	assert.deepEqual([job.done, job.failed, job.stopped], [9, 6, false]);

	const confused = host({
		sessions: [missed("s1", 6)],
		respond: () => {
			throw Object.assign(new Error("Worker finished without submitting a result"), { code: "no_result" });
		},
	});
	await confused.call("start-import");
	const answered = await confused.jobDone();
	assert.deepEqual([answered.done, answered.failed, answered.stopped], [6, 6, false], "the model is reachable, so later problems still get their turn");
});

test("a rewrite is checked field by field, without a subject or cause", () => {
	const rewrite = { concept: " Concept ", whyHappened: "Why.", howToAvoid: "How." };
	assert.deepEqual(checkRewrite(rewrite), { concept: "Concept", whyHappened: "Why.", howToAvoid: "How." });
	assert.throws(() => checkRewrite({ ...rewrite, whyHappened: " " }), { message: "Why it happened is required." });
	assert.throws(() => checkRewrite(null), { message: "Concept is required." });
});

test("restoring a JSON backup on a fresh data folder does not pay to check its problems again", async () => {
	const source = host();
	await source.call("start-import");
	await source.jobDone();
	const [draft] = (await source.call("list-entries")).review;
	await source.call("save-proposal", { id: draft.id });
	const backup = (await source.call("export-json")).content;

	const target = host();
	assert.equal((await target.call("scan-sessions")).problems, 2);
	await target.call("import-json", { text: backup });
	assert.equal((await target.call("scan-sessions")).problems, 0, "neither the drafted problem nor the one with nothing worth an entry is offered");
	const stored = JSON.parse(fs.readFileSync(path.join(target.dataDirectory, STORE_FILE), "utf8"));
	assert.equal(stored.imports["s1:c1"].entryId, draft.id);
});

test("scan skips a problem that already has an entry, even with no import record", async () => {
	const dataDirectory = tempDir();
	const now = new Date().toISOString();
	const entry = {
		...fields,
		id: "restored",
		status: "saved",
		origin: "import",
		chatId: "s1",
		sessionTitle: "",
		problemStatement: "",
		toolCallId: "c1",
		createdAt: now,
		updatedAt: now,
	};
	fs.writeFileSync(path.join(dataDirectory, STORE_FILE), JSON.stringify({ version: 2, revision: 1, entries: { restored: entry } }));
	const { call } = host({ sessions: [practice] });
	const restored = setup(dataDirectory, { sessions: [practice] });
	assert.equal((await call("scan-sessions")).problems, 2);
	assert.equal((await restored.call("scan-sessions")).problems, 1);
});

const legacyEntry = (extra: object = {}) => ({
	...fields,
	id: randomUUID(),
	chatId: "s1",
	toolCallId: "nowhere",
	problemStatement: "Q",
	createdAt: "2026-01-01T00:00:00.000Z",
	...extra,
});
const backup = (...entries: object[]) => JSON.stringify({ format: "mistracker-export", version: 1, entries });

test("a rewrite is dropped when the learner edits the entry while the model writes it", async () => {
	const entry = legacyEntry();
	const target = host({
		respond: async () => {
			await target.call("update-entry", { id: entry.id, edits: { howToAvoid: "My later fix." } });
			return { concept: "Rewritten concept", whyHappened: "I did X because I assumed Y.", howToAvoid: "When Z, do W." };
		},
	});
	await target.call("import-json", { text: backup(entry) });
	await target.call("start-rewrite");
	const job = await target.jobDone();
	assert.deepEqual([job.total, job.written, job.failed], [1, 0, 0]);
	const list = await target.call("list-entries");
	assert.deepEqual(
		[list.entries[0].howToAvoid, list.entries[0].rewrite, list.outdated],
		["My later fix.", undefined, 1],
		"the edit stays and the entry is offered again",
	);
});

test("a rewrite prompt shows the entry as it is when its task starts", async () => {
	const entries = [0, 1, 2, 3].map(index => legacyEntry({ concept: `Concept ${index}` }));
	const target = host({
		respond: (_definition, task) => {
			if (task.input.entryId === entries[0]!.id) void target.call("update-entry", { id: entries[3]!.id, edits: { concept: "Edited before its turn" } });
			return { concept: "Rewritten concept", whyHappened: "I did X because I assumed Y.", howToAvoid: "When Z, do W." };
		},
	});
	await target.call("import-json", { text: backup(...entries) });
	await target.call("start-rewrite");
	assert.equal((await target.jobDone()).written, 4);
	const prompt = target.started.find(task => task.options.input.entryId === entries[3]!.id)!.options.prompt as string;
	assert.match(prompt, /Concept: Edited before its turn/);
});

test("editing an entry's text drops its waiting rewrite; other edits keep it", async () => {
	const entry = legacyEntry();
	const { call, jobDone } = host();
	await call("import-json", { text: backup(entry) });
	await call("start-rewrite");
	await jobDone();
	const renamed = await call("update-entry", { id: entry.id, edits: { subject: "Probability", concept: fields.concept } });
	assert.equal(renamed.entry.rewrite?.concept, "Rewritten concept", "a new subject, or unchanged text, keeps the suggestion");
	const edited = await call("update-entry", { id: entry.id, edits: { whyHappened: "My own words." } });
	assert.equal(edited.entry.rewrite, undefined);
	await assert.rejects(async () => call("accept-rewrite", { id: entry.id }), /no suggested rewrite/);
	assert.equal((await call("list-entries")).outdated, 1);
});

test("a scan reads only sessions that changed since the last scan", async () => {
	const session: FakeSession = { ...practice, messages: [...practice.messages] };
	const other: FakeSession = { ...practice, id: "s4", title: "Other", updatedAt: "2026-02-01T00:00:00.000Z" };
	const { call, reads, jobDone } = host({ sessions: [session, other] });
	assert.equal((await call("scan-sessions")).problems, 4);
	assert.deepEqual(reads, ["s1", "s4"]);

	reads.length = 0;
	assert.equal((await call("scan-sessions")).problems, 4);
	assert.deepEqual(reads, [], "unchanged sessions are not read again");

	session.messages.push(...pose("q7", "Q7"), ...conclude("c7", { outcome: "movedOn", missClass: "execution" }));
	other.updatedAt = "2026-03-01T00:00:00.000Z";
	assert.equal((await call("scan-sessions")).problems, 5);
	assert.deepEqual(reads.sort(), ["s1", "s4"], "a new message count or updatedAt reads the session again");

	reads.length = 0;
	await call("start-import");
	await jobDone();
	assert.deepEqual(reads, [], "an import reuses the scan");
});

test("a scan of many sessions finds every problem", async () => {
	const many = Array.from({ length: 25 }, (_, index) => ({ ...practice, id: `m${index}` }));
	const { call, reads } = host({ sessions: many });
	assert.equal((await call("scan-sessions")).problems, 50);
	assert.equal(reads.length, 25);
});
