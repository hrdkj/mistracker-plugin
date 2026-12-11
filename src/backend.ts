import { randomUUID } from "node:crypto";
import type { PluginBackendContext, PluginModelSpec } from "learnharness-plugin-api";
import { CHANGED_TOPIC, JOB_TOPIC, mergeFields, pickFields, validateCustomStyle, validateSubject, type Entry, type JobStatus, type OperationName, type OperationOutput, type Settings } from "./contract.ts";
import { findMissedProblems, problemForEntry, type MissedProblem, type ProblemContext, type SessionRecord } from "./backfill.ts";
import { DRAFT_WORKER, REWRITE_WORKER, checkDraft, checkRewrite, draftPrompt, draftWorker, rewritePrompt, rewriteWorker, type DraftInput, type RewriteInput } from "./drafting.ts";
import { WRITING_RULES, practiceInstructions } from "./instructions.ts";
import { entryStyle, knownSubjects, openStore, outdatedEntries, pruneEntries, renameSubject, reviewEntries, savedSubjects, sessionSubjects, styleKey, type Store } from "./store.ts";
import { createListTool, createProposeTool } from "./tool.ts";
import { addImported, exportJson, exportMarkdown, parseJsonExport } from "./transfer.ts";
import { checkForUpdate, installUpdate, type UpdateInfo } from "./update.ts";

/** Model tasks run at once during an import or rewrite. */
const CONCURRENCY = 3;
const TASK_TIMEOUT_MS = 5 * 60_000;
const TASK_MAX_TURNS = 4;

function objectInput(input: unknown): Record<string, unknown> {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an object input.");
	return input as Record<string, unknown>;
}

function entryOf(store: Store, id: unknown, status?: Entry["status"]): Entry {
	if (typeof id !== "string") throw new Error("Entry id is required.");
	const entry = store.get().entries[id];
	if (!entry) throw new Error("That entry no longer exists.");
	if (status && entry.status !== status) throw new Error(`That entry is already ${entry.status}.`);
	return entry;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function modelInput(value: unknown): Settings["model"] {
	if (value === null) return undefined;
	const model = value as { provider?: unknown; id?: unknown } | undefined;
	if (!model || typeof model.provider !== "string" || !model.provider || typeof model.id !== "string" || !model.id) throw new Error("Choose a model.");
	return { provider: model.provider, id: model.id };
}

/** One model task of a job, with how to store its result. */
interface JobItem {
	definition: string;
	input: unknown;
	/** Built when the task starts, so it can see results of earlier tasks in its group. */
	prompt(): string;
	/** Items of one group run one after another (an import's problems from one session). */
	group?: string;
	apply(result: unknown): "written" | "empty" | "skipped";
}

export function activate(ctx: PluginBackendContext): void {
	const store = openStore(ctx.dataDirectory);
	// Prune expired unsaved entries; write only when something expired.
	const now = Date.now();
	if (pruneEntries(structuredClone(store.get()), now) > 0) store.change(state => pruneEntries(state, now));
	const notify = () => { if (!ctx.signal.aborted) ctx.events.emit(CHANGED_TOPIC); };
	const notifyJob = () => { if (!ctx.signal.aborted) ctx.events.emit(JOB_TOPIC); };
	const currentStyle = () => styleKey(store.get().settings.customStyle);

	// Re-registered when the learner changes their writing style; affects future turns.
	let unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	const applyInstructions = () => {
		unregisterInstructions();
		unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	};
	ctx.registerTools({ agents: ["practice"], create: context => [createProposeTool(ctx, store, context, notify), createListTool(ctx, store)] });
	ctx.cleanup(ctx.workers.register(draftWorker));
	ctx.cleanup(ctx.workers.register(rewriteWorker));

	const register = <K extends OperationName>(name: K, handler: (input: Record<string, unknown>) => OperationOutput<K> | Promise<OperationOutput<K>>) =>
		ctx.handle(name, input => {
			if (ctx.signal.aborted) throw new Error("Mistracker is not active.");
			return handler(objectInput(input));
		});

	register("get-proposal", input => {
		const entry = typeof input.id === "string" ? store.get().entries[input.id] : undefined;
		return { entry: entry ?? null, subjects: savedSubjects(store.get()) };
	});

	register("save-proposal", input => {
		const entry = entryOf(store, input.id, "pending");
		const fields = mergeFields(pickFields(entry), input.edits);
		const saved = store.change(state => {
			const next: Entry = { ...state.entries[entry.id]!, ...fields, status: "saved", updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: saved };
	});

	register("dismiss-proposal", input => {
		const entry = entryOf(store, input.id, "pending");
		const dismissed = store.change(state => {
			const next: Entry = { ...state.entries[entry.id]!, status: "dismissed", updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: dismissed };
	});

	register("list-entries", () => {
		const state = store.get();
		const entries = Object.values(state.entries)
			.filter(entry => entry.status === "saved")
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		return { entries, subjects: savedSubjects(state), review: reviewEntries(state), outdated: outdatedEntries(state, currentStyle()).length, job: job ?? null };
	});

	register("update-entry", input => {
		const entry = entryOf(store, input.id, "saved");
		const fields = mergeFields(pickFields(entry), input.edits);
		const updated = store.change(state => {
			const next: Entry = { ...state.entries[entry.id]!, ...fields, updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: updated };
	});

	register("delete-entry", input => {
		const entry = entryOf(store, input.id, "saved");
		const deleted = store.change(state => {
			const next: Entry = { ...state.entries[entry.id]!, status: "deleted", updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: deleted };
	});

	/** Rename a subject on every entry; renaming to an existing subject merges them. */
	register("rename-subject", input => {
		if (typeof input.from !== "string" || !input.from) throw new Error("Choose a subject to rename.");
		const from = input.from;
		const to = validateSubject(input.to);
		if (!savedSubjects(store.get()).includes(from)) throw new Error("That subject no longer exists.");
		if (to === from) return { renamed: 0, subject: to };
		const renamed = store.change(state => renameSubject(state, from, to, new Date().toISOString()));
		notify();
		return { renamed, subject: to };
	});

	const stamp = () => new Date().toISOString().slice(0, 10);
	register("export-markdown", () => ({ filename: `mistracker-${stamp()}.md`, content: exportMarkdown(store.get()) }));
	register("export-json", () => ({ filename: `mistracker-${stamp()}.json`, content: JSON.stringify(exportJson(store.get()), null, "\t") + "\n" }));

	register("import-json", input => {
		if (typeof input.text !== "string") throw new Error("Choose a Mistracker JSON export to import.");
		const entries = parseJsonExport(input.text);
		const result = store.change(state => addImported(state, entries));
		if (result.added > 0 || result.updated > 0) notify();
		return result;
	});

	// ─── Settings: writing style and drafting model ────────────────────────────

	/** The model that writes imports and rewrites: the learner's choice, else the host's
	 * conversation default, else its cheap slot. Never a silent fallback to another model. */
	const resolveModel = async (): Promise<{ spec: PluginModelSpec; name: string }> => {
		const catalog = await ctx.inference.catalog();
		if (ctx.signal.aborted) throw new Error("Mistracker is not active.");
		const chosen = store.get().settings.model;
		const pin: { model: { provider: string; id: string }; thinkingLevel?: PluginModelSpec["thinkingLevel"] } | null =
			chosen ? { model: chosen } : catalog.defaults ?? catalog.slots?.cheap ?? null;
		if (!pin) throw new Error("No model is configured. Choose one in Mistracker's settings, or set a default model in LearnHarness.");
		const entry = catalog.models.find(model => model.provider === pin.model.provider && model.id === pin.model.id);
		if (!entry) throw new Error(chosen ? "The model chosen in Mistracker's settings is not available. Choose another one." : "The default model is not available. Choose a model in Mistracker's settings.");
		const thinkingLevel = pin.thinkingLevel && entry.supportedLevels.includes(pin.thinkingLevel) ? pin.thinkingLevel : undefined;
		return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, name: entry.name };
	};

	register("get-settings", async () => {
		let model: string | null = null;
		let modelError: string | undefined;
		try { model = (await resolveModel()).name; } catch (error) { modelError = messageOf(error); }
		return { settings: store.get().settings, defaultRules: WRITING_RULES, model, modelError };
	});

	register("save-settings", input => {
		const patch: Partial<Settings> = {};
		if ("customStyle" in input) patch.customStyle = validateCustomStyle(input.customStyle);
		if ("model" in input) patch.model = modelInput(input.model);
		const before = store.get().settings.customStyle;
		const settings = store.change(state => {
			const next: Settings = { ...state.settings, ...patch };
			if (!next.model) delete next.model;
			state.settings = next;
			return next;
		});
		if (settings.customStyle !== before) {
			applyInstructions();
			notify();
		}
		return { settings, outdated: outdatedEntries(store.get(), currentStyle()).length };
	});

	// ─── Import from practice sessions, and rewrites in the current style ──────

	/** The one job that may run at a time; kept after it ends to show its summary. */
	let job: JobStatus | undefined;
	const activeTasks = new Set<string>();

	const runJob = async (status: JobStatus, items: JobItem[], model: PluginModelSpec) => {
		const runItem = async (item: JobItem) => {
			try {
				const task = ctx.workers.start(item.definition, {
					requestId: randomUUID(), input: item.input, prompt: item.prompt(), model, purpose: "user",
					maxTurns: TASK_MAX_TURNS, timeoutMs: TASK_TIMEOUT_MS,
				});
				activeTasks.add(task.id);
				let outcome;
				try { outcome = await ctx.workers.wait(task.id, ctx.signal); }
				finally { activeTasks.delete(task.id); }
				if (ctx.signal.aborted) return;
				if (outcome.status === "succeeded") {
					const kind = item.apply(outcome.result);
					if (kind === "written") status.written++;
					else if (kind === "empty") status.empty++;
				} else if (outcome.status !== "cancelled") {
					status.failed++;
					status.error = outcome.error.message;
				}
			} catch (error) {
				if (ctx.signal.aborted) return;
				status.failed++;
				status.error = messageOf(error);
			}
			status.done++;
			notifyJob();
		};
		const groups = new Map<string, JobItem[]>();
		items.forEach((item, index) => {
			const key = item.group ?? `#${index}`;
			groups.set(key, [...(groups.get(key) ?? []), item]);
		});
		const queue = [...groups.values()];
		let next = 0;
		/** Each lane takes the next group and runs its items one after another. */
		const lane = async () => {
			while (next < queue.length && !status.cancelled && !ctx.signal.aborted) {
				for (const item of queue[next++]!) {
					if (status.cancelled || ctx.signal.aborted) return;
					await runItem(item);
				}
			}
		};
		try { await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, lane)); }
		finally {
			status.running = false;
			notifyJob();
		}
	};

	const startJob = (kind: JobStatus["kind"], items: JobItem[], model: { spec: PluginModelSpec; name: string }) => {
		if (job?.running) throw new Error("An import or rewrite is already running.");
		const status: JobStatus = { kind, model: model.name, total: items.length, done: 0, written: 0, empty: 0, failed: 0, running: items.length > 0, cancelled: false };
		job = status;
		notifyJob();
		if (items.length) void runJob(status, items, model.spec);
		return status;
	};

	const readSession = (id: string): SessionRecord | null => {
		try { return ctx.learning.getSession(id); } catch { return null; }
	};

	/** Missed problems in practice sessions that no import has handled yet. Busy sessions are
	 * left for later: the practice agent may still be proposing an entry there. */
	const scan = () => {
		const handled = store.get().imports;
		const sessions = ctx.learning.listSessions().filter(session => session.kind === "practice");
		const problems: MissedProblem[] = [];
		let busy = 0;
		for (const summary of sessions) {
			if (summary.busy || summary.compacting) { busy++; continue; }
			const session = readSession(summary.id);
			if (!session) continue;
			for (const problem of findMissedProblems(session)) if (!handled[problem.key]) problems.push(problem);
		}
		return { sessions: sessions.length, busy, problems };
	};

	register("scan-sessions", async () => {
		const { sessions, busy, problems } = scan();
		let model: string | null = null;
		let modelError: string | undefined;
		if (problems.length) {
			try { model = (await resolveModel()).name; } catch (error) { modelError = messageOf(error); }
		}
		return { sessions, busy, problems: problems.length, model, modelError };
	});

	const draftItem = (problem: MissedProblem, customStyle: string, style: string): JobItem => {
		const input: DraftInput = { key: problem.key, causes: [...problem.causes] };
		return {
			definition: DRAFT_WORKER,
			input,
			group: problem.chatId,
			prompt: () => draftPrompt(problem, knownSubjects(store.get()), sessionSubjects(store.get(), problem.chatId), customStyle),
			apply: result => {
				const fields = checkDraft(result, input);
				const kind = store.change(state => {
					if (state.imports[problem.key]) return "skipped" as const;
					const at = new Date().toISOString();
					if (!fields) {
						state.imports[problem.key] = { at };
						return "empty" as const;
					}
					const entry: Entry = {
						...fields,
						id: randomUUID(),
						status: "pending",
						origin: "import",
						chatId: problem.chatId,
						sessionTitle: problem.sessionTitle,
						problemStatement: problem.problemStatement,
						toolCallId: problem.concludeCallId,
						createdAt: problem.concludedAt ?? at,
						updatedAt: at,
						style,
					};
					state.entries[entry.id] = entry;
					state.imports[problem.key] = { at, entryId: entry.id };
					return "written" as const;
				});
				if (kind === "written") notify();
				return kind;
			},
		};
	};

	register("start-import", async () => {
		if (job?.running) throw new Error("An import or rewrite is already running.");
		const model = await resolveModel();
		const { problems } = scan();
		const { customStyle } = store.get().settings;
		const style = currentStyle();
		return { job: startJob("import", problems.map(problem => draftItem(problem, customStyle, style)), model) };
	});

	const rewriteItem = (entry: Entry, problem: ProblemContext | undefined, customStyle: string, style: string): JobItem => {
		const input: RewriteInput = { entryId: entry.id };
		return {
			definition: REWRITE_WORKER,
			input,
			prompt: () => rewritePrompt(entry, problem, customStyle),
			apply: result => {
				const fields = checkRewrite(result);
				const kind = store.change(state => {
					const current = state.entries[entry.id];
					if (!current || current.status !== "saved" || current.rewrite || entryStyle(current) === style) return "skipped" as const;
					current.rewrite = { ...fields, style, createdAt: new Date().toISOString() };
					return "written" as const;
				});
				if (kind === "written") notify();
				return kind;
			},
		};
	};

	/** Suggest rewrites for saved entries written in an older format or another custom style. */
	register("start-rewrite", async () => {
		if (job?.running) throw new Error("An import or rewrite is already running.");
		const model = await resolveModel();
		const { customStyle } = store.get().settings;
		const style = currentStyle();
		const items = outdatedEntries(store.get(), style).map(entry => {
			const session = entry.chatId ? readSession(entry.chatId) : null;
			return rewriteItem(entry, session ? problemForEntry(session, entry.toolCallId) : undefined, customStyle, style);
		});
		return { job: startJob("rewrite", items, model) };
	});

	register("get-job", () => ({ job: job ?? null }));

	register("cancel-job", () => {
		if (!job?.running) return { job: job ?? null };
		job.cancelled = true;
		for (const id of activeTasks) {
			try { ctx.workers.cancel(id); } catch { /* already finished */ }
		}
		notifyJob();
		return { job };
	});

	/** Accept a suggested rewrite, optionally with the learner's own edits. */
	register("accept-rewrite", input => {
		const entry = entryOf(store, input.id, "saved");
		const rewrite = entry.rewrite;
		if (!rewrite) throw new Error("That entry has no suggested rewrite.");
		const fields = mergeFields({ ...pickFields(entry), concept: rewrite.concept, whyHappened: rewrite.whyHappened, howToAvoid: rewrite.howToAvoid }, input.edits);
		const updated = store.change(state => {
			const { rewrite: _done, ...rest } = state.entries[entry.id]!;
			const next: Entry = { ...rest, ...fields, style: rewrite.style, updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: updated };
	});

	/** Keep the entry's text; it then counts as reviewed for the rewrite's style. */
	register("dismiss-rewrite", input => {
		const entry = entryOf(store, input.id, "saved");
		const rewrite = entry.rewrite;
		if (!rewrite) throw new Error("That entry has no suggested rewrite.");
		const kept = store.change(state => {
			const { rewrite: _done, ...rest } = state.entries[entry.id]!;
			const next: Entry = { ...rest, style: rewrite.style };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: kept };
	});

	/** Version installed by this activation's updater; the running code stays old until restart. */
	let installedVersion: string | undefined;
	let checked: UpdateInfo | undefined;
	let installing = false;
	register("check-update", async () => {
		if (installedVersion) return { current: ctx.manifest.version, installed: installedVersion };
		checked = await checkForUpdate(ctx.manifest.version, fetch, ctx.signal);
		return { current: ctx.manifest.version, latest: checked.latest, newer: checked.newer };
	});
	register("install-update", async () => {
		if (installedVersion) return { installed: installedVersion };
		if (!checked?.newer) throw new Error("Check for updates first.");
		if (installing) throw new Error("An update is already being installed.");
		const target = checked;
		installing = true;
		try { await installUpdate(target, ctx.directory, fetch, ctx.signal); }
		finally { installing = false; }
		installedVersion = target.latest;
		return { installed: installedVersion };
	});

	/** Undo: a dismissed proposal returns to pending, a deleted entry returns to saved. */
	register("restore-entry", input => {
		const entry = entryOf(store, input.id);
		const status = entry.status === "dismissed" ? "pending" : entry.status === "deleted" ? "saved" : undefined;
		if (!status) throw new Error(`That entry is ${entry.status} and cannot be restored.`);
		const restored = store.change(state => {
			const next: Entry = { ...state.entries[entry.id]!, status, updatedAt: new Date().toISOString() };
			state.entries[entry.id] = next;
			return next;
		});
		notify();
		return { entry: restored };
	});
}
