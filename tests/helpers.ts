/** A fake LearnHarness backend host for activating Mistracker in tests. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";

export const fields = {
	subject: "Statistics",
	concept: "Conditional probability direction",
	cause: "Mix-up",
	whyHappened: "Treated P(A|B) as P(B|A).",
	howToAvoid: "Write the conditioning event explicitly before computing.",
};

export const practiceSession = {
	id: "chat1",
	title: "Bayes practice",
	kind: "practice",
	messages: [
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Old problem", mode: "recall", modelSolution: "x" } }],
		},
		{ role: "toolResult", toolCallId: "p1", toolName: "problem", isError: false, content: [] },
		{
			role: "assistant",
			content: [
				{ type: "toolCall", id: "p2", name: "problem", arguments: { statement: "Compute P(disease | positive).", mode: "composition", modelSolution: "y" } },
			],
		},
		{ role: "toolResult", toolCallId: "p2", toolName: "problem", isError: false, content: [] },
		{ role: "assistant", content: [{ type: "toolCall", id: "p3", name: "problem", arguments: { statement: "Errored pose" } }] },
		{ role: "toolResult", toolCallId: "p3", toolName: "problem", isError: true, content: [] },
	],
};

export interface FakeSession {
	id: string;
	title: string;
	kind: string;
	messages: unknown[];
	busy?: boolean;
	updatedAt?: string;
}

export interface HostOptions {
	sessions?: FakeSession[];
	/** Answers one worker task with its result; throwing fails the task, with the error's `code` if it has one. */
	respond?: (definitionId: string, options: { input: any; prompt: string; model: unknown }) => unknown;
	catalog?: unknown;
}

export const defaultCatalog = {
	models: [
		{ provider: "acme", id: "strong", name: "Acme Strong", supportedLevels: ["low", "high"] },
		{ provider: "acme", id: "cheap", name: "Acme Cheap", supportedLevels: [] },
	],
	defaults: { model: { provider: "acme", id: "strong" }, thinkingLevel: "high" },
	slots: { strong: null, cheap: { model: { provider: "acme", id: "cheap" } }, vision: null },
	rolePins: {},
	providers: [],
};

const tempDirs: string[] = [];
after(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A new empty folder under the system temp folder, removed when the test file finishes. */
export function tempDir(prefix = "mistracker-test-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

export function setup(dataDirectory = tempDir(), options: HostOptions = {}) {
	const sessions = options.sessions ?? [practiceSession as FakeSession];
	const handlers = new Map<string, (input: unknown) => unknown>();
	const emitted: string[] = [];
	/** Ids passed to getSession, in order. */
	const reads: string[] = [];
	const registrations: { instructions: { agents: string[]; text: string }[]; tools: { agents: string[]; create: (c: unknown) => any[] }[] } = {
		instructions: [],
		tools: [],
	};
	const definitions = new Map<string, any>();
	const tasks = new Map<string, { definitionId: string; options: any }>();
	const started: { definitionId: string; options: any }[] = [];
	const cancelled: string[] = [];
	const controller = new AbortController();
	const workers = {
		register: (definition: any) => {
			definitions.set(definition.id, definition);
			return () => definitions.delete(definition.id);
		},
		start: (definitionId: string, startOptions: any) => {
			if (!definitions.has(definitionId)) throw new Error(`Unknown worker ${definitionId}`);
			const id = `task-${tasks.size + 1}`;
			tasks.set(id, { definitionId, options: startOptions });
			started.push({ definitionId, options: startOptions });
			return { id, status: "queued" };
		},
		wait: async (id: string) => {
			const task = tasks.get(id)!;
			try {
				if (!options.respond) throw new Error("No model in tests.");
				const result = await options.respond(task.definitionId, task.options);
				await definitions.get(task.definitionId).validateResult?.(result, { taskId: id, input: task.options.input, signal: controller.signal });
				return { id, status: "succeeded", result };
			} catch (error) {
				return { id, status: "failed", error: { code: (error as { code?: string }).code ?? "run_error", message: (error as Error).message } };
			}
		},
		cancel: (id: string) => {
			cancelled.push(id);
		},
	};
	const ctx = {
		manifest: { id: "mistracker", version: "0.3.0", minAppVersion: "0.6.0" },
		directory: path.join(dataDirectory, "..", "dist"),
		dataDirectory,
		signal: controller.signal,
		cleanup: () => {},
		learning: {
			getSession: (id: string) => {
				reads.push(id);
				return sessions.find(session => session.id === id) ?? null;
			},
			listSessions: () =>
				sessions.map(session => ({
					id: session.id,
					title: session.title,
					kind: session.kind,
					busy: !!session.busy,
					compacting: false,
					updatedAt: session.updatedAt ?? "2026-01-01T00:00:00.000Z",
					messageCount: session.messages.length,
				})),
		},
		inference: { catalog: async () => options.catalog ?? defaultCatalog },
		workers,
		registerInstructions: (c: { agents: string[]; text: string }) => {
			registrations.instructions.push(c);
			return () => {
				registrations.instructions.splice(registrations.instructions.indexOf(c), 1);
			};
		},
		registerTools: (c: any) => {
			registrations.tools.push(c);
			return () => {};
		},
		handle: (name: string, fn: (input: unknown) => unknown) => {
			handlers.set(name, fn);
			return () => {};
		},
		events: {
			on: () => () => {},
			emit: (topic: string) => {
				emitted.push(topic);
			},
		},
	} as unknown as PluginBackendContext;
	activate(ctx);
	const call = async (name: string, input: unknown = {}) => handlers.get(name)!(input) as any;
	const tools = (chatId = "chat1") => registrations.tools[0]!.create({ chatId, agent: "practice" });
	const tool = (chatId = "chat1") => tools(chatId)[0];
	const listTool = (chatId = "chat1") => tools(chatId).find(t => t.name === "list_mistakes");
	/** Wait until the running import or rewrite job has finished. */
	const jobDone = async () => {
		while ((await call("get-job")).job?.running) await new Promise(resolve => setImmediate(resolve));
		return (await call("get-job")).job;
	};
	return { dataDirectory, call, tool, tools, listTool, emitted, registrations, started, cancelled, jobDone, reads };
}
