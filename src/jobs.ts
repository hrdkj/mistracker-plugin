/** Import from practice sessions and rewrites in the current style: background model tasks,
 * one per entry, run as the one job that may be running at a time. */
import { randomUUID } from "node:crypto";
import type { PluginBackendContext, PluginModelSpec } from "learnharness-plugin-api";
import { FIELD_LABELS, JOB_TOPIC, STOP_AFTER_FAILURES, type Entry, type EntryFields, type Handlers, type JobStatus, type ModelChoice } from "./contract.ts";
import { findMissedProblems, problemForEntry, problemKey, type MissedProblem, type ProblemContext, type SessionRecord } from "./backfill.ts";
import { DRAFT_WORKER, REWRITE_WORKER, checkDraft, checkRewrite, draftPrompt, rewritePrompt, type DraftInput, type RewriteInput } from "./drafting.ts";
import { entryStyle, knownSubjects, outdatedEntries, sessionSubjects, styleKey, type Store } from "./store.ts";
import { errorText } from "./util.ts";

/** Model tasks run at once during an import or rewrite. */
const CONCURRENCY = 3;
const TASK_TIMEOUT_MS = 5 * 60_000;
const TASK_MAX_TURNS = 4;
/** Sessions a scan parses before it yields to the event loop. */
const SCAN_BATCH = 10;

/** Has the entry changed since `before`? Compares the text too, in case two changes share a timestamp. */
const edited = (current: Entry, before: Entry) =>
	current.updatedAt !== before.updatedAt || (Object.keys(FIELD_LABELS) as (keyof EntryFields)[]).some(key => current[key] !== before[key]);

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

export function createJobs(ctx: PluginBackendContext, store: Store, notify: () => void) {
	const notifyJob = () => {
		if (!ctx.signal.aborted) ctx.events.emit(JOB_TOPIC);
	};
	const currentStyle = () => styleKey(store.get().settings.customStyle);

	/** The model that writes imports and rewrites: the learner's choice, else the host's
	 * conversation default, else its cheap slot. Never a silent fallback to another model. */
	const resolveModel = async (): Promise<{ spec: PluginModelSpec; name: string }> => {
		const catalog = await ctx.inference.catalog();
		if (ctx.signal.aborted) throw new Error("Mistracker is not active.");
		const chosen = store.get().settings.model;
		const pin: { model: { provider: string; id: string }; thinkingLevel?: PluginModelSpec["thinkingLevel"] } | null = chosen
			? { model: chosen }
			: (catalog.defaults ?? catalog.slots?.cheap ?? null);
		if (!pin) throw new Error("No model is configured. Choose one in Mistracker's settings, or set a default model in LearnHarness.");
		const entry = catalog.models.find(model => model.provider === pin.model.provider && model.id === pin.model.id);
		if (!entry)
			throw new Error(
				chosen
					? "The model chosen in Mistracker's settings is not available. Choose another one."
					: "The default model is not available. Choose a model in Mistracker's settings.",
			);
		const thinkingLevel = pin.thinkingLevel && entry.supportedLevels.includes(pin.thinkingLevel) ? pin.thinkingLevel : undefined;
		return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, name: entry.name };
	};

	const modelChoice = async (): Promise<ModelChoice> => {
		try {
			return { model: (await resolveModel()).name, modelError: undefined };
		} catch (error) {
			return { model: null, modelError: errorText(error) };
		}
	};

	/** The one job that may run at a time; kept after it ends to show its summary. */
	let job: JobStatus | undefined;
	const activeTasks = new Set<string>();

	const runJob = async (status: JobStatus, items: JobItem[], model: PluginModelSpec) => {
		let sent = 0;
		let failuresInRow = 0;
		/** `answered`: the model replied, just not with a usable entry, so the next request may well work. */
		const fail = (message: string, answered = false) => {
			status.failed++;
			status.error = message;
			failuresInRow = answered ? 0 : failuresInRow + 1;
			if (failuresInRow >= STOP_AFTER_FAILURES && sent < items.length) status.stopped = true;
		};
		const ended = () => status.cancelled || status.stopped || ctx.signal.aborted;
		const runItem = async (item: JobItem) => {
			sent++;
			try {
				const task = ctx.workers.start(item.definition, {
					requestId: randomUUID(),
					input: item.input,
					prompt: item.prompt(),
					model,
					purpose: "user",
					maxTurns: TASK_MAX_TURNS,
					timeoutMs: TASK_TIMEOUT_MS,
				});
				activeTasks.add(task.id);
				const outcome = await ctx.workers.wait(task.id, ctx.signal).finally(() => activeTasks.delete(task.id));
				if (ctx.signal.aborted) return;
				if (outcome.status === "succeeded") {
					const kind = item.apply(outcome.result);
					failuresInRow = 0;
					if (kind === "written") status.written++;
					else if (kind === "empty") status.empty++;
				} else if (outcome.status !== "cancelled") {
					const { code, message } = outcome.error;
					fail(message, code === "no_result" || code === "max_turns");
				}
			} catch (error) {
				if (ctx.signal.aborted) return;
				fail(errorText(error));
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
			while (next < queue.length && !ended()) {
				for (const item of queue[next++]!) {
					if (ended()) return;
					await runItem(item);
				}
			}
		};
		try {
			await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, lane));
		} finally {
			status.running = false;
			notifyJob();
		}
	};

	const startJob = (kind: JobStatus["kind"], items: JobItem[], model: { spec: PluginModelSpec; name: string }) => {
		if (job?.running) throw new Error("An import or rewrite is already running.");
		const status: JobStatus = {
			kind,
			model: model.name,
			total: items.length,
			done: 0,
			written: 0,
			empty: 0,
			failed: 0,
			running: items.length > 0,
			cancelled: false,
			stopped: false,
		};
		job = status;
		notifyJob();
		if (items.length) void runJob(status, items, model.spec);
		return status;
	};

	const readSession = (id: string): SessionRecord | null => {
		try {
			return ctx.learning.getSession(id);
		} catch {
			return null;
		}
	};

	/** Missed problems found in each practice session, kept while the session's updatedAt and
	 * message count stay the same, so a scan reads and parses only sessions that changed. */
	const scanned = new Map<string, { updatedAt: string; messageCount: number; problems: MissedProblem[] }>();

	/** Missed problems in practice sessions that no import has handled yet and that have no
	 * entry already (one restored from a backup, say). Busy sessions are left for later: the
	 * practice agent may still be proposing an entry there. */
	const scan = async () => {
		const sessions = ctx.learning.listSessions().filter(session => session.kind === "practice");
		const found: MissedProblem[] = [];
		let busy = 0;
		let parsed = 0;
		for (const summary of sessions) {
			if (summary.busy || summary.compacting) {
				busy++;
				continue;
			}
			let cached = scanned.get(summary.id);
			if (!cached || cached.updatedAt !== summary.updatedAt || cached.messageCount !== summary.messageCount) {
				// Parsing is synchronous; let other work run between batches of sessions.
				if (parsed > 0 && parsed % SCAN_BATCH === 0) {
					await new Promise(resolve => setImmediate(resolve));
					if (ctx.signal.aborted) throw new Error("Mistracker is not active.");
				}
				parsed++;
				const session = readSession(summary.id);
				if (!session) continue;
				cached = { updatedAt: summary.updatedAt, messageCount: summary.messageCount, problems: findMissedProblems(session) };
				scanned.set(summary.id, cached);
			}
			found.push(...cached.problems);
		}
		const listed = new Set(sessions.map(session => session.id));
		for (const id of scanned.keys()) if (!listed.has(id)) scanned.delete(id);
		const state = store.get();
		const handled = new Set(Object.keys(state.imports));
		for (const entry of Object.values(state.entries)) handled.add(problemKey(entry.chatId, entry.toolCallId));
		return { sessions: sessions.length, busy, problems: found.filter(problem => !handled.has(problem.key)) };
	};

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
					if (Object.hasOwn(state.imports, problem.key)) return "skipped" as const;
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

	/** The prompt is built from the entry as it is when the task starts, and the result is
	 * dropped if the learner edits the entry while the model writes, so **Accept** never
	 * replaces text the learner wrote after the suggestion was made. */
	const rewriteItem = (entry: Entry, problem: ProblemContext | undefined, customStyle: string, style: string): JobItem => {
		const input: RewriteInput = { entryId: entry.id };
		let basis = entry;
		return {
			definition: REWRITE_WORKER,
			input,
			prompt: () => {
				const entries = store.get().entries;
				if (Object.hasOwn(entries, entry.id)) basis = entries[entry.id]!;
				return rewritePrompt(basis, problem, customStyle);
			},
			apply: result => {
				const fields = checkRewrite(result);
				const kind = store.change(state => {
					const current = Object.hasOwn(state.entries, entry.id) ? state.entries[entry.id] : undefined;
					if (current?.status !== "saved" || current.rewrite || entryStyle(current) === style || edited(current, basis)) return "skipped" as const;
					current.rewrite = { ...fields, style, createdAt: new Date().toISOString() };
					return "written" as const;
				});
				if (kind === "written") notify();
				return kind;
			},
		};
	};

	const operations = {
		"scan-sessions": async () => {
			const { sessions, busy, problems } = await scan();
			const model = problems.length ? await modelChoice() : { model: null, modelError: undefined };
			return { sessions, busy, problems: problems.length, ...model };
		},

		"start-import": async () => {
			if (job?.running) throw new Error("An import or rewrite is already running.");
			const model = await resolveModel();
			const { problems } = await scan();
			const { customStyle } = store.get().settings;
			const style = currentStyle();
			return {
				job: startJob(
					"import",
					problems.map(problem => draftItem(problem, customStyle, style)),
					model,
				),
			};
		},

		/** Suggest rewrites for saved entries written in an older format or another custom style. */
		"start-rewrite": async () => {
			if (job?.running) throw new Error("An import or rewrite is already running.");
			const model = await resolveModel();
			const { customStyle } = store.get().settings;
			const style = currentStyle();
			const items = outdatedEntries(store.get(), style).map(entry => {
				const session = entry.chatId ? readSession(entry.chatId) : null;
				return rewriteItem(entry, session ? problemForEntry(session, entry.toolCallId) : undefined, customStyle, style);
			});
			return { job: startJob("rewrite", items, model) };
		},

		"get-job": () => ({ job: job ?? null }),

		"cancel-job": () => {
			if (!job?.running) return { job: job ?? null };
			job.cancelled = true;
			for (const id of activeTasks) {
				try {
					ctx.workers.cancel(id);
				} catch {
					/* already finished */
				}
			}
			notifyJob();
			return { job };
		},
	} satisfies Partial<Handlers>;

	return { operations, modelChoice, current: () => job ?? null };
}
