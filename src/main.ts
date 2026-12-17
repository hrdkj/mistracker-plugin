import type { PluginFrontendContext } from "learnharness-plugin-api";
import { CHANGED_TOPIC, JOB_TOPIC, TOOL_NAME } from "./contract.ts";
import { mountCard } from "./card.ts";
import { mountLibrary } from "./library.ts";
import { mountSettings } from "./settings.ts";
import { jobRefreshers, refreshers } from "./ui-common.ts";

const ICON =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 16.5v-4.5"/><path d="M12 16.5v-9"/><path d="M16 16.5v-6.5"/></svg>';

export function activate(ctx: PluginFrontendContext): void {
	const refreshAll = () => {
		for (const refresh of [...refreshers]) refresh();
	};
	const refreshJobs = () => {
		for (const refresh of [...jobRefreshers]) refresh();
	};
	ctx.onNotification(event => {
		if (event.topic === CHANGED_TOPIC) refreshAll();
		else if (event.topic === JOB_TOPIC) refreshJobs();
	});
	ctx.onResync(() => {
		refreshAll();
		refreshJobs();
	});
	ctx.cleanup(() => {
		refreshers.clear();
		jobRefreshers.clear();
	});

	ctx.registerSettings((container, signal) => mountSettings(ctx, container, signal));
	ctx.registerToolRenderer({ toolName: TOOL_NAME, mount: (container, tool) => mountCard(ctx, container, tool) });
	ctx.registerView({ id: "library", name: "Mistracker", mount: (container, signal) => mountLibrary(ctx, container, signal) });
	ctx.registerAction({ id: "open-library", name: "Mistracker", icon: ICON, run: () => ctx.app.openView("library") });
	ctx.placeAction({ id: "sidebar-library", actionId: "open-library", location: "sidebar" });
}
