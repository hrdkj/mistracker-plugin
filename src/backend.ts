import type { PluginBackendContext } from "learnharness-plugin-api";
import { CHANGED_TOPIC, validateCustomStyle, type Handlers, type OperationName } from "./contract.ts";
import { draftWorker } from "./drafting.ts";
import { entryOperations } from "./entries.ts";
import { WRITING_RULES, practiceInstructions } from "./instructions.ts";
import { createJobs } from "./jobs.ts";
import { isExpired, openStore, pruneEntries, reviewEntries, savedEntries, savedSubjects } from "./store.ts";
import { createListTool, createProposeTool } from "./tool.ts";
import { isRecord } from "./util.ts";

export function activate(ctx: PluginBackendContext): void {
	const store = openStore(ctx.dataDirectory);
	// Prune expired unsaved entries; check the read-only state first, so nothing is cloned or written unless something expired.
	const now = Date.now();
	if (Object.values(store.get().entries).some(entry => isExpired(entry, now))) store.change(state => pruneEntries(state, now));
	const notify = () => {
		if (!ctx.signal.aborted) ctx.events.emit(CHANGED_TOPIC);
	};

	// Re-registered when the learner changes their writing style; affects future turns.
	let unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	const applyInstructions = () => {
		unregisterInstructions();
		unregisterInstructions = ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions(store.get().settings.customStyle) });
	};
	ctx.registerTools({ agents: ["practice"], create: context => [createProposeTool(ctx, store, context, notify), createListTool(ctx, store)] });
	ctx.cleanup(ctx.workers.register(draftWorker));

	const jobs = createJobs(ctx, store, notify);

	const handlers: Handlers = {
		...entryOperations(store, notify, applyInstructions),
		...jobs.operations,

		"list-entries": () => {
			const state = store.get();
			const subjects = savedSubjects(state);
			return {
				entries: savedEntries(state),
				subjects,
				looks: state.subjectLooks.filter(look => subjects.includes(look.subject)),
				review: reviewEntries(state),
				job: jobs.current(),
			};
		},

		"get-settings": () => ({ settings: store.get().settings, defaultRules: WRITING_RULES }),

		"save-settings": input => {
			const customStyle = validateCustomStyle(input.customStyle);
			const before = store.get().settings.customStyle;
			const settings = store.change(state => {
				state.settings.customStyle = customStyle;
				return state.settings;
			});
			if (settings.customStyle !== before) {
				applyInstructions();
				notify();
			}
			return { settings };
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
