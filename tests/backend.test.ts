import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { STORE_FILE, V1_BACKUP_FILE, openStore } from "../src/store.ts";
import { latestProblemStatement } from "../src/session.ts";
import { fields, setup, tempDir } from "./helpers.ts";

test("registers practice-only instructions and tools", () => {
	const { registrations, tools } = setup();
	assert.deepEqual((registrations.instructions[0] as { agents: string[] }).agents, ["practice"]);
	assert.deepEqual(registrations.tools[0]!.agents, ["practice"]);
	assert.deepEqual(
		tools().map(t => t.name),
		["propose_mistake", "list_mistakes"],
	);
});

test("proposal is pending, captures the latest clean problem, and saves with edits", async () => {
	const { call, tool, emitted, dataDirectory } = setup();
	const result = await tool().execute("call-1", fields);
	const id = result.details.proposalId;
	const { entry } = await call("get-proposal", { id });
	assert.equal(entry.status, "pending");
	assert.equal(entry.problemStatement, "Compute P(disease | positive).");
	assert.equal(entry.sessionTitle, "Bayes practice");
	assert.equal(entry.toolCallId, "call-1");
	assert.equal((await call("list-entries")).entries.length, 0, "pending entries are not in the library");

	const saved = await call("save-proposal", { id, edits: { subject: "Probability" } });
	assert.equal(saved.entry.status, "saved");
	assert.equal(saved.entry.subject, "Probability");
	const list = await call("list-entries");
	assert.equal(list.entries.length, 1);
	assert.deepEqual(list.subjects, ["Probability"]);
	await assert.rejects(async () => call("save-proposal", { id }), /already saved/);
	assert.ok(emitted.length >= 2);
	assert.ok(fs.existsSync(path.join(dataDirectory, STORE_FILE)));
});

test("existing subjects are offered in the tool description", async () => {
	const { call, tool } = setup();
	const { details } = await tool().execute("c", fields);
	await call("save-proposal", { id: details.proposalId });
	assert.match(tool().description, /"Statistics"/);
});

test("dismiss, update and delete", async () => {
	const { call, tool } = setup();
	const a = (await tool().execute("a", fields)).details.proposalId;
	const b = (await tool().execute("b", fields)).details.proposalId;
	assert.equal((await call("dismiss-proposal", { id: a })).entry.status, "dismissed");
	await call("save-proposal", { id: b });
	const updated = await call("update-entry", { id: b, edits: { howToAvoid: "New rule." } });
	assert.equal(updated.entry.howToAvoid, "New rule.");
	await assert.rejects(async () => call("update-entry", { id: a, edits: {} }), /already dismissed/);
	await call("delete-entry", { id: b });
	assert.equal((await call("get-proposal", { id: b })).entry.status, "deleted", "delete is a soft delete");
	assert.equal((await call("list-entries")).entries.length, 0);
	assert.deepEqual((await call("list-entries")).subjects, [], "deleted entries do not count as subjects");
});

test("a proposal can be edited before it is saved, and stays pending", async () => {
	const { call, tool } = setup();
	const id = (await tool().execute("a", fields)).details.proposalId;
	const edited = await call("update-entry", { id, edits: { concept: "Edited in place" } });
	assert.equal(edited.entry.status, "pending");
	assert.equal(edited.entry.concept, "Edited in place");
	assert.equal((await call("list-entries")).entries.length, 0, "an edited proposal is still not in the library");
	const saved = await call("save-proposal", { id });
	assert.equal(saved.entry.concept, "Edited in place");
	await assert.rejects(async () => call("update-entry", { id, edits: { concept: "" } }), /Concept is required/);
});

test("undo restores dismissed proposals to pending and deleted entries to saved", async () => {
	const { call, tool } = setup();
	const a = (await tool().execute("a", fields)).details.proposalId;
	const b = (await tool().execute("b", fields)).details.proposalId;
	await call("dismiss-proposal", { id: a });
	assert.equal((await call("restore-entry", { id: a })).entry.status, "pending");
	await call("save-proposal", { id: b });
	await call("delete-entry", { id: b });
	assert.equal((await call("restore-entry", { id: b })).entry.status, "saved");
	assert.equal((await call("list-entries")).entries.length, 1);
	await assert.rejects(async () => call("restore-entry", { id: a }), /pending and cannot be restored/);
	await assert.rejects(async () => call("restore-entry", { id: b }), /saved and cannot be restored/);
	await assert.rejects(async () => call("restore-entry", { id: "nope" }), /no longer exists/);
});

test("startup prunes pending, dismissed and deleted entries older than 7 days", () => {
	const dataDirectory = tempDir();
	const file = path.join(dataDirectory, STORE_FILE);
	const day = 24 * 60 * 60 * 1000;
	const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
	const entry = (id: string, status: string, updatedAt: string) => ({
		...fields,
		id,
		status,
		chatId: "chat1",
		sessionTitle: "",
		problemStatement: "",
		toolCallId: id,
		createdAt: ago(30),
		updatedAt,
	});
	const entries = {
		oldDismissed: entry("oldDismissed", "dismissed", ago(8)),
		oldDeleted: entry("oldDeleted", "deleted", ago(8)),
		freshDismissed: entry("freshDismissed", "dismissed", ago(6)),
		freshDeleted: entry("freshDeleted", "deleted", ago(6)),
		oldSaved: entry("oldSaved", "saved", ago(60)),
		oldPending: entry("oldPending", "pending", ago(8)),
		freshPending: entry("freshPending", "pending", ago(6)),
	};
	fs.writeFileSync(file, JSON.stringify({ version: 2, revision: 5, entries }));
	const ctx = {
		dataDirectory,
		signal: new AbortController().signal,
		cleanup: () => {},
		workers: { register: () => () => {} },
		registerInstructions: () => {},
		registerTools: () => {},
		handle: () => {},
		events: { emit: () => {} },
	} as unknown as PluginBackendContext;
	activate(ctx);
	const stored = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(Object.keys(stored.entries).sort(), ["freshDeleted", "freshDismissed", "freshPending", "oldSaved"]);
	assert.equal(stored.revision, 6);

	activate(ctx);
	assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).revision, 6, "nothing expired, so nothing is written");
});

test("rejects invalid fields", async () => {
	const { call, tool } = setup();
	await assert.rejects(tool().execute("x", { ...fields, cause: "careless" }), /^Error: Cause must be one of: Misconception, /);
	await assert.rejects(tool().execute("x", { ...fields, concept: "  " }), { message: "Concept is required." });
	const id = (await tool().execute("y", fields)).details.proposalId;
	await assert.rejects(async () => call("save-proposal", { id, edits: { bogus: 1 } }), /Unknown field/);
	await assert.rejects(async () => call("save-proposal", { id, edits: { subject: "x".repeat(81) } }), { message: "Subject must be at most 80 characters." });
	await assert.rejects(async () => call("save-proposal", { id, edits: { whyHappened: "" } }), { message: "Why it happened is required." });
	await assert.rejects(async () => call("save-proposal", { id, edits: { howToAvoid: "x".repeat(2001) } }), {
		message: "How to avoid must be at most 2000 characters.",
	});
});

test("unknown session still records the proposal", async () => {
	const { call, tool } = setup();
	const id = (await tool("missing").execute("z", fields)).details.proposalId;
	const { entry } = await call("get-proposal", { id });
	assert.equal(entry.problemStatement, "");
	assert.equal(entry.chatId, "missing");
});

test("store refuses unsupported data without changing it", () => {
	const dataDirectory = tempDir();
	const file = path.join(dataDirectory, STORE_FILE);
	fs.writeFileSync(file, JSON.stringify({ version: 3, revision: 0, entries: {} }));
	const ctx = { dataDirectory, signal: new AbortController().signal } as unknown as PluginBackendContext;
	assert.throws(() => activate(ctx), /Unsupported or invalid/);
	assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 3);
});

function v1Directory(pairs: Record<string, [string, string]>) {
	const dataDirectory = tempDir();
	const now = new Date().toISOString();
	const entries = Object.fromEntries(
		Object.entries(pairs).map(([id, [missClass, mistakeType]]) => {
			const { cause: _, ...rest } = fields;
			return [
				id,
				{
					...rest,
					missClass,
					mistakeType,
					id,
					status: "saved",
					chatId: "chat1",
					sessionTitle: "",
					problemStatement: "",
					toolCallId: id,
					createdAt: now,
					updatedAt: now,
				},
			];
		}),
	);
	const original = JSON.stringify({ version: 1, revision: 4, entries });
	fs.writeFileSync(path.join(dataDirectory, STORE_FILE), original);
	return { dataDirectory, original };
}

test("version 1 data migrates to one cause per entry and keeps a backup", async () => {
	const { dataDirectory, original } = v1Directory({
		a: ["structural", "Conceptual"],
		b: ["discrimination", "Conceptual"],
		c: ["cue", "New info/detail"],
		d: ["cue", "Memory/Formula"],
		e: ["cue", "Conceptual"],
		f: ["cue", "Calculation"],
		g: ["execution", "Calculation"],
		h: ["execution", "Conceptual"],
		i: ["careless", "Calculation"],
	});
	const { call } = setup(dataDirectory);
	const { entries } = await call("list-entries");
	const causes = Object.fromEntries(entries.map((entry: { id: string; cause: string }) => [entry.id, entry.cause]));
	assert.deepEqual(causes, {
		a: "Misconception",
		b: "Mix-up",
		c: "Never learned",
		d: "Forgot",
		e: "Didn't apply",
		f: "Didn't apply",
		g: "Wrong steps",
		h: "Wrong steps",
		i: "Wrong steps",
	});
	const stored = JSON.parse(fs.readFileSync(path.join(dataDirectory, STORE_FILE), "utf8"));
	assert.equal(stored.version, 2);
	assert.equal(stored.revision, 5);
	assert.ok(!("missClass" in stored.entries.a) && !("mistakeType" in stored.entries.a), "old fields are dropped");
	assert.equal(fs.readFileSync(path.join(dataDirectory, V1_BACKUP_FILE), "utf8"), original, "backup is the untouched version 1 file");
});

test("version 1 data with an unknown miss class is refused without changes", () => {
	const { dataDirectory, original } = v1Directory({ a: ["structural", "Conceptual"], b: ["nope", "Conceptual"] });
	const ctx = { dataDirectory, signal: new AbortController().signal } as unknown as PluginBackendContext;
	assert.throws(() => activate(ctx), /Unsupported or invalid/);
	assert.equal(fs.readFileSync(path.join(dataDirectory, STORE_FILE), "utf8"), original);
	assert.ok(!fs.existsSync(path.join(dataDirectory, V1_BACKUP_FILE)));
});

test("edit form switches the stored cause", async () => {
	const { call, tool } = setup();
	const id = (await tool().execute("c", fields)).details.proposalId;
	const saved = await call("save-proposal", { id, edits: { cause: "Forgot" } });
	assert.equal(saved.entry.cause, "Forgot");
});

test("plugin problem poses are recognized through their snapshot", () => {
	const statement = latestProblemStatement([
		{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "coding_problem", arguments: {} }] },
		{
			role: "toolResult",
			toolCallId: "c1",
			toolName: "coding_problem",
			isError: false,
			details: { pluginProblem: { input: { statement: "Reverse a list." } } },
		},
	]);
	assert.equal(statement, "Reverse a list.");
	assert.equal(latestProblemStatement([]), undefined);
});

test("instructions ask for short human notes with LaTeX and code formatting", () => {
	const { registrations, tool } = setup();
	const text = (registrations.instructions[0] as { text: string }).text;
	assert.match(text, /first person/);
	assert.match(text, /Do not write "the learner"/);
	assert.match(text, /LaTeX: `\$\.\.\.\$` inline/);
	assert.match(text, /fenced code blocks with a language tag/);
	assert.match(text, /`careless`, do not propose/);
	assert.match(text, /exact step I took and the wrong assumption/);
	assert.match(text, /no bullets/);
	assert.match(text, /cause Better method/);
	assert.match(text, /one idea in each sentence/);
	assert.match(text, /at most 25 words each/);
	assert.match(text, /at most 20 words each/);
	assert.match(text, /write the action to take as a command/);
	assert.match(text, /LaTeX or code span counts as one word/);
	assert.match(text, /does not count toward the word limit/);
	assert.match(text, /An entry covers exactly one gap/);
	assert.match(text, /Propose a second entry, in its own call, only when/);
	assert.match(text, /Never propose more than two/);
	assert.match(text, /`list_mistakes`/);
	assert.doesNotMatch(text, /Mermaid|Next time/);
	assert.doesNotMatch(JSON.stringify(tool().parameters), /words each/, "length rules live only in the instructions");
	assert.doesNotMatch(text, /encode line breaks/, "escaped line breaks made the agent write a literal \\n");
});

test("the agent can propose a Better method entry", async () => {
	const { call, tool } = setup();
	const id = (await tool().execute("b", { ...fields, cause: "Better method" })).details.proposalId;
	assert.equal((await call("get-proposal", { id })).entry.cause, "Better method");
	assert.match(JSON.stringify(tool().parameters), /Better method/);
});

test("exports saved entries and imports a JSON export, skipping entries already present", async () => {
	const source = setup();
	const a = (await source.tool().execute("a", fields)).details.proposalId;
	const b = (await source.tool().execute("b", { ...fields, subject: "Machine Learning", concept: "Bias term" })).details.proposalId;
	await source.tool().execute("c", fields);
	await source.call("save-proposal", { id: a });
	await source.call("save-proposal", { id: b });

	const markdown = await source.call("export-markdown");
	assert.match(markdown.filename, /^mistracker-\d{4}-\d{2}-\d{2}\.md$/);
	assert.match(markdown.content, /## Statistics[\s\S]*### Conditional probability direction/);
	assert.match(markdown.content, /## Machine Learning[\s\S]*### Bias term/);
	assert.match(markdown.content, /\*\*Problem:\*\*\n\nCompute P\(disease \| positive\)\./);
	assert.equal(markdown.content.match(/^### /gm)?.length, 2, "pending entries are not exported");

	const json = await source.call("export-json");
	const target = setup();
	const first = await target.call("import-json", { text: json.content });
	assert.deepEqual(first, { added: 2, updated: 0, skipped: 0, drafts: 1, looks: 0 }, "the pending proposal stays pending");
	assert.deepEqual((await target.call("list-entries")).entries.map((e: { id: string }) => e.id).sort(), [a, b].sort());
	assert.ok(target.emitted.length > 0);
	assert.deepEqual(await target.call("import-json", { text: json.content }), { added: 0, updated: 0, skipped: 2, drafts: 0, looks: 0 });

	await target.call("delete-entry", { id: a });
	assert.deepEqual(
		await target.call("import-json", { text: json.content }),
		{ added: 1, updated: 0, skipped: 1, drafts: 0, looks: 0 },
		"a deleted entry comes back from the backup",
	);
	assert.equal((await target.call("list-entries")).entries.length, 2);
});

test("a JSON export restores the writing style, model, subject looks and drafts on a fresh install", async () => {
	const source = setup();
	const saved = (await source.tool().execute("a", fields)).details.proposalId;
	const pending = (await source.tool().execute("b", { ...fields, concept: "Not decided yet" })).details.proposalId;
	const dismissed = (await source.tool().execute("c", fields)).details.proposalId;
	await source.call("save-proposal", { id: saved });
	await source.call("dismiss-proposal", { id: dismissed });
	await source.call("save-settings", { customStyle: "Write in Spanish.", model: { provider: "acme", id: "cheap" } });
	await source.call("set-subject-look", { subject: "Statistics", look: { icon: "sigma", color: "rose" } });
	const text = (await source.call("export-json")).content;

	const target = setup();
	assert.deepEqual(await target.call("import-json", { text }), { added: 1, updated: 0, skipped: 0, drafts: 1, looks: 1, style: "restored", model: "restored" });
	const view = await target.call("get-settings");
	assert.deepEqual(view.settings, { customStyle: "Write in Spanish.", model: { provider: "acme", id: "cheap" } });
	assert.match(target.registrations.instructions[0]!.text, /Write in Spanish\./, "the practice agent follows the restored style at once");
	assert.deepEqual((await target.call("list-entries")).looks, [{ subject: "Statistics", icon: "sigma", color: "rose" }]);
	assert.equal((await target.call("get-proposal", { id: pending })).entry.status, "pending", "its session card still offers Save and Dismiss");
	assert.equal((await target.call("get-proposal", { id: dismissed })).entry, null);

	const own = setup();
	await own.call("save-settings", { customStyle: "Keep it short.", model: { provider: "acme", id: "strong" } });
	const result = await own.call("import-json", { text });
	assert.deepEqual([result.style, result.model], ["kept", "kept"]);
	assert.deepEqual((await own.call("get-settings")).settings, { customStyle: "Keep it short.", model: { provider: "acme", id: "strong" } });
	assert.match(own.registrations.instructions[0]!.text, /Keep it short\./);
});

test("import refuses invalid files without changing anything", async () => {
	const { call } = setup();
	await assert.rejects(async () => call("import-json", { text: "not json" }), /not a Mistracker JSON export/);
	await assert.rejects(async () => call("import-json", { text: JSON.stringify({ format: "mistracker-export", version: 9, entries: [] }) }), /newer Mistracker/);
	const good = { ...fields, id: randomUUID(), createdAt: new Date().toISOString() };
	const bad = { ...fields, id: randomUUID(), cause: "careless" };
	await assert.rejects(
		async () => call("import-json", { text: JSON.stringify({ format: "mistracker-export", version: 1, entries: [good, bad] }) }),
		/Entry 2: Cause must be one of/,
	);
	assert.equal((await call("list-entries")).entries.length, 0);
});

test("renaming a subject moves its entries, and renaming onto another subject merges them", async () => {
	const { call, tool } = setup();
	const ids: string[] = [];
	for (const subject of ["ML", "ML", "Machine Learning"]) {
		const id = (await tool().execute(subject, { ...fields, subject })).details.proposalId;
		await call("save-proposal", { id });
		ids.push(id);
	}
	const pending = (await tool().execute("p", { ...fields, subject: "ML" })).details.proposalId;
	assert.deepEqual((await call("list-entries")).subjects, ["ML", "Machine Learning"]);

	assert.deepEqual(await call("rename-subject", { from: "ML", to: "  Machine Learning " }), { renamed: 2, subject: "Machine Learning" });
	const list = await call("list-entries");
	assert.deepEqual(list.subjects, ["Machine Learning"]);
	assert.equal(list.entries.length, 3);
	assert.equal((await call("get-proposal", { id: pending })).entry.subject, "Machine Learning", "pending proposals follow the rename");

	await assert.rejects(async () => call("rename-subject", { from: "ML", to: "X" }), /no longer exists/);
	await assert.rejects(async () => call("rename-subject", { from: "Machine Learning", to: " " }), /Subject is required/);
	await assert.rejects(async () => call("rename-subject", { from: "Machine Learning", to: "x".repeat(81) }), /at most 80/);
	assert.deepEqual(await call("rename-subject", { from: "Machine Learning", to: "Machine Learning" }), { renamed: 0, subject: "Machine Learning" });
});

test("a subject's chosen look is saved, validated, follows a rename and gives way on a merge", async () => {
	const { call, tool } = setup();
	for (const subject of ["Neuro", "Neuro", "Psychology"]) {
		const id = (await tool().execute(subject, { ...fields, subject })).details.proposalId;
		await call("save-proposal", { id });
	}
	assert.deepEqual((await call("list-entries")).looks, []);

	assert.deepEqual(await call("set-subject-look", { subject: "Neuro", look: { icon: "brain", color: "pink" } }), { look: { icon: "brain", color: "pink" } });
	assert.deepEqual(await call("set-subject-look", { subject: "Psychology", look: { emoji: " 🧠 " } }), { look: { emoji: "🧠" } });
	assert.deepEqual((await call("list-entries")).looks, [
		{ subject: "Neuro", icon: "brain", color: "pink" },
		{ subject: "Psychology", emoji: "🧠" },
	]);

	await assert.rejects(async () => call("set-subject-look", { subject: "Neuro", look: { icon: "unicorn" } }), /Choose one of the pictures shown/);
	await assert.rejects(async () => call("set-subject-look", { subject: "Neuro", look: { color: "toString" } }), /Choose one of the colours shown/);
	await assert.rejects(async () => call("set-subject-look", { subject: "Neuro", look: { icon: "brain", emoji: "🧠" } }), /not both/);
	await assert.rejects(async () => call("set-subject-look", { subject: "Neuro", look: { emoji: "abc" } }), /one or two characters/);
	await assert.rejects(async () => call("set-subject-look", { subject: "Neuro", look: { shape: "round" } }), /Unknown field: shape/);
	await assert.rejects(async () => call("set-subject-look", { subject: "Chemistry", look: {} }), /no longer exists/);
	assert.deepEqual(
		await call("set-subject-look", { subject: "Neuro", look: { emoji: "👩‍🔬" } }),
		{ look: { emoji: "👩‍🔬" } },
		"one emoji may span many code points",
	);

	// A rename carries the look; merging into a subject with its own look keeps the target's.
	await call("set-subject-look", { subject: "Neuro", look: { icon: "brain" } });
	await call("rename-subject", { from: "Neuro", to: "Neuroscience" });
	assert.deepEqual((await call("list-entries")).looks, [
		{ subject: "Psychology", emoji: "🧠" },
		{ subject: "Neuroscience", icon: "brain" },
	]);
	await call("rename-subject", { from: "Neuroscience", to: "Psychology" });
	assert.deepEqual((await call("list-entries")).looks, [{ subject: "Psychology", emoji: "🧠" }]);

	// An empty look goes back to the guess from the name.
	await call("set-subject-look", { subject: "Psychology", look: {} });
	assert.deepEqual((await call("list-entries")).looks, []);
});

test("a data file without subject looks loads with none, and they survive a reload", async () => {
	const dataDirectory = tempDir();
	fs.writeFileSync(path.join(dataDirectory, STORE_FILE), JSON.stringify({ version: 2, revision: 3, entries: {} }));
	const store = openStore(dataDirectory);
	assert.deepEqual(store.get().subjectLooks, []);
	store.change(state => {
		state.subjectLooks.push({ subject: "__proto__", icon: "atom" });
	});
	assert.deepEqual(openStore(dataDirectory).get().subjectLooks, [{ subject: "__proto__", icon: "atom" }]);
});

test("entry operations never read inherited properties as entries", async () => {
	const { call } = setup();
	for (const id of ["__proto__", "constructor", "toString"]) {
		assert.equal((await call("get-proposal", { id })).entry, null);
		await assert.rejects(async () => call("restore-entry", { id }), { message: "That entry no longer exists." });
		await assert.rejects(async () => call("update-entry", { id, edits: {} }), { message: "That entry no longer exists." });
	}
});

test("a failed save reports why, keeps the old state and leaves no temporary file", () => {
	const dataDirectory = tempDir();
	const store = openStore(dataDirectory);
	const file = path.join(dataDirectory, STORE_FILE);
	// A non-empty folder where the data file goes makes the final rename fail.
	fs.mkdirSync(path.join(file, "blocker"), { recursive: true });
	assert.throws(
		() =>
			store.change(state => {
				state.settings.customStyle = "Short.";
			}),
		(error: NodeJS.ErrnoException) => typeof error.code === "string" && error.code !== "ENOENT",
	);
	assert.equal(store.get().revision, 0);
	assert.deepEqual(fs.readdirSync(dataDirectory), [STORE_FILE]);
});
