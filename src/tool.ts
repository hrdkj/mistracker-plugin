import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { TOOL_NAME, validateFields, type Entry } from "./contract.ts";
import { ENTRY_PARAMETERS } from "./schema.ts";
import { latestProblemStatement } from "./session.ts";
import { savedSubjects, styleKey, type Store } from "./store.ts";

export interface ProposalDetails {
	proposalId: string;
}

export function createProposeTool(
	ctx: PluginBackendContext,
	store: Store,
	context: PluginToolContext,
	notify: () => void,
): AgentTool<typeof ENTRY_PARAMETERS, ProposalDetails> {
	const subjects = savedSubjects(store.get());
	const subjectHint = subjects.length
		? ` Existing subjects (reuse one when it fits): ${subjects
				.slice(0, 40)
				.map(s => JSON.stringify(s))
				.join(", ")}.`
		: "";
	return {
		name: TOOL_NAME,
		label: "Propose mistake entry",
		description:
			"Propose one mistake-tracker entry for a meaningful thinking gap or a clearly worse method, right after concluding a problem. Write every field by the Mistracker writing rules. The learner confirms or dismisses it; nothing is saved without them." +
			subjectHint,
		parameters: ENTRY_PARAMETERS,
		execute: async (toolCallId, params, signal) => {
			if (signal?.aborted || ctx.signal.aborted) throw new Error("Mistracker tool cancelled");
			const fields = validateFields(params);
			const session = ctx.learning.getSession(context.chatId);
			const now = new Date().toISOString();
			const entry: Entry = {
				...fields,
				id: randomUUID(),
				status: "pending",
				chatId: context.chatId,
				sessionTitle: session?.title ?? "",
				problemStatement: session ? (latestProblemStatement(session.messages) ?? "") : "",
				toolCallId,
				createdAt: now,
				updatedAt: now,
				style: styleKey(store.get().settings.customStyle),
			};
			store.change(state => {
				state.entries[entry.id] = entry;
			});
			notify();
			const details: ProposalDetails = { proposalId: entry.id };
			return {
				content: [{ type: "text", text: "Proposed to the learner for confirmation. Do not mention it unless they ask." }],
				details,
			};
		},
	};
}
