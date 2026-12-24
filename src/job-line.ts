/** A live progress line for the import or rewrite job, with Cancel while it runs. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { STOP_AFTER_FAILURES, type JobStatus } from "./contract.ts";
import { el } from "./form.ts";
import { button, call, childScope, errorText, plural, subscribeJob } from "./ui-common.ts";

export function jobText(job: JobStatus): string {
	const failed = job.failed ? ` ${plural(job.failed, "request", "requests")} failed${job.error ? `: ${job.error}` : "."}` : "";
	if (job.running) {
		const verb = job.cancelled ? "Cancelling" : job.stopped ? "Stopping" : job.kind === "import" ? "Drafting entries" : "Suggesting rewrites";
		return `${verb} with ${job.model}: ${job.done} of ${job.total} done.${failed}`;
	}
	const ended = job.stopped
		? `Stopped because ${STOP_AFTER_FAILURES} requests in a row failed; ${plural(job.total - job.done, "request was", "requests were")} not sent. `
		: job.cancelled
			? "Cancelled. "
			: "";
	if (job.kind === "import") {
		if (!job.total) return "No new problems to import.";
		const parts = [`Drafted ${plural(job.written, "entry", "entries")} for review`];
		if (job.empty) parts.push(`${plural(job.empty, "problem", "problems")} had nothing worth an entry`);
		return `${ended}${parts.join("; ")}.${failed}`;
	}
	if (!job.total) return "Every entry already uses the current writing style.";
	return `${ended}Suggested ${plural(job.written, "rewrite", "rewrites")} for review.${failed}`;
}

export interface JobLineOptions {
	kinds: JobStatus["kind"][];
	/** Show the last finished job even if it ended before this view opened. */
	showLast: boolean;
	/** Called with every job state this line loads. */
	onJob?: (job: JobStatus | null) => void;
}

/** `load(true)` after starting a job here, so its summary stays visible even if it ends at once. */
export function mountJobLine(
	ctx: PluginFrontendContext,
	parent: HTMLElement,
	viewSignal: AbortSignal,
	options: JobLineOptions,
): { load(started?: boolean): Promise<void> } {
	const doc = parent.ownerDocument;
	const line = el(doc, "div", "mt-status-line mt-job");
	line.setAttribute("role", "status");
	parent.append(line);
	let scope = childScope(viewSignal);
	/** A job seen running here keeps its summary visible after it ends. */
	let seenRunning = false;

	const render = (job: JobStatus | null, error = "") => {
		scope.abort();
		scope = childScope(viewSignal);
		line.replaceChildren();
		if (error) {
			line.hidden = false;
			line.append(el(doc, "span", "mt-error", error));
			return;
		}
		const shown = job && options.kinds.includes(job.kind) && (job.running || seenRunning || options.showLast);
		line.hidden = !shown;
		if (!shown) return;
		line.append(el(doc, "span", job.running ? "mt-muted" : "", jobText(job)));
		if (job.running && !job.cancelled) {
			button(ctx, line, scope.signal, {
				label: "Cancel",
				variant: "link",
				onClick: async () => {
					try {
						render((await call(ctx, "cancel-job", {})).job);
					} catch (failure) {
						render(job, errorText(failure));
					}
				},
			});
		}
	};

	const load = async (started = false) => {
		if (started) seenRunning = true;
		try {
			const { job } = await call(ctx, "get-job", {});
			if (viewSignal.aborted) return;
			if (job?.running && options.kinds.includes(job.kind)) seenRunning = true;
			render(job);
			options.onJob?.(job);
		} catch (failure) {
			if (!viewSignal.aborted) render(null, errorText(failure));
		}
	};

	subscribeJob(viewSignal, () => void load());
	void load();
	return { load };
}
