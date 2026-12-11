import type { PluginBackendContext } from "learnharness-plugin-api";
import { CHANGED_TOPIC, validateCustomStyle, type Handlers, type OperationName, type Settings } from "./contract.ts";
import { draftWorker, rewriteWorker } from "./drafting.ts";
import { entryOperations } from "./entries.ts";
import { WRITING_RULES, practiceInstructions } from "./instructions.ts";
import { createJobs } from "./jobs.ts";
import { openStore, outdatedEntries, pruneEntries, reviewEntries, savedSubjects, styleKey } from "./store.ts";
import { createProposeTool } from "./tool.ts";
import { updateOperations } from "./update.ts";

function modelInput(value: unknown): Settings["model"] {
	if (value === null) return undefined;
	const model = value as { provider?: unknown; id?: unknown } | undefined;
	if (!model || typeof model.provider !== "string" || !model.provider || typeof model.id !== "string" || !model.id) throw new Error("Choose a model.");
	return { provider: model.provider, id: model.id };
}

export function activate(ctx: PluginBackendContext): void {
	const store = openStore(ctx.dataDirectory);
	// Prune expired unsaved entries; write only when something expired.
	const now = Date.now();
	if (pruneEntries(structuredClone(store.get()), now) > 0) store.change(state => pruneEntries(state, now));
	const notify = () => { if (!ctx.signal.aborted) ctx.events.emit(CHANGED_TOPIC); };
	const currentStyle = () => styleKey(store.get().settings.customStyle);

	// Re-registered when the learner changes their writing style; affects future turns.
	let unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	const applyInstructions = () => {
		unregisterInstructions();
		unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	};
	ctx.registerTools({ agents: ["practice"], create: context => [createProposeTool(ctx, store, context, notify)] });
	ctx.cleanup(ctx.workers.register(draftWorker));
	ctx.cleanup(ctx.workers.register(rewriteWorker));

	const jobs = createJobs(ctx, store, notify);

	const handlers: Handlers = {
		...entryOperations(store, notify),
		...jobs.operations,
		...updateOperations(ctx),

		"list-entries": () => {
			const state = store.get();
			const entries = Object.values(state.entries)
				.filter(entry => entry.status === "saved")
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			return { entries, subjects: savedSubjects(state), review: reviewEntries(state), outdated: outdatedEntries(state, currentStyle()).length, job: jobs.current() };
		},

		"get-settings": async () => ({ settings: store.get().settings, defaultRules: WRITING_RULES, ...await jobs.modelChoice() }),

		"save-settings": input => {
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
		},
	};

	for (const name of Object.keys(handlers) as OperationName[]) {
		ctx.handle(name, input => {
			if (ctx.signal.aborted) throw new Error("Mistracker is not active.");
			if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an object input.");
			return handlers[name](input as Record<string, unknown>);
		});
	}
}
