import type { PluginBackendContext } from "learnharness-plugin-api";
import { CHANGED_TOPIC, validateCustomStyle, type Handlers, type OperationName, type Settings } from "./contract.ts";
import { draftWorker, rewriteWorker } from "./drafting.ts";
import { entryOperations } from "./entries.ts";
import { WRITING_RULES, practiceInstructions } from "./instructions.ts";
import { createJobs } from "./jobs.ts";
import { isExpired, openStore, outdatedEntries, pruneEntries, reviewEntries, savedEntries, savedSubjects, styleKey } from "./store.ts";
import { createListTool, createProposeTool } from "./tool.ts";
import { updateOperations } from "./update.ts";
import { isRecord } from "./util.ts";

function modelInput(value: unknown): Settings["model"] {
	if (value === null) return undefined;
	const model = value as { provider?: unknown; id?: unknown } | undefined;
	if (!model || typeof model.provider !== "string" || !model.provider || typeof model.id !== "string" || !model.id) throw new Error("Choose a model.");
	return { provider: model.provider, id: model.id };
}

export function activate(ctx: PluginBackendContext): void {
	const store = openStore(ctx.dataDirectory);
	// Prune expired unsaved entries; check the read-only state first, so nothing is cloned or written unless something expired.
	const now = Date.now();
	if (Object.values(store.get().entries).some(entry => isExpired(entry, now))) store.change(state => pruneEntries(state, now));
	const notify = () => {
		if (!ctx.signal.aborted) ctx.events.emit(CHANGED_TOPIC);
	};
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

	const jobs = createJobs(ctx, store, notify);

	const handlers: Handlers = {
		...entryOperations(store, notify),
		...jobs.operations,
		...updateOperations(ctx),

		"list-entries": () => {
			const state = store.get();
			const subjects = savedSubjects(state);
			return {
				entries: savedEntries(state),
				subjects,
				looks: state.subjectLooks.filter(look => subjects.includes(look.subject)),
				review: reviewEntries(state),
				outdated: outdatedEntries(state, currentStyle()).length,
				job: jobs.current(),
			};
		},

		"get-settings": async () => ({ settings: store.get().settings, defaultRules: WRITING_RULES, ...(await jobs.modelChoice()) }),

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
			if (!isRecord(input)) throw new Error("Expected an object input.");
			return handlers[name](input);
		});
	}
}
