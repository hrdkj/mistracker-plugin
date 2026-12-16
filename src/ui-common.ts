import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import type { OperationInput, OperationName, OperationOutput } from "./contract.ts";
import { el } from "./form.ts";

export function call<K extends OperationName>(ctx: PluginFrontendContext, name: K, input: OperationInput<K>): Promise<OperationOutput<K>> {
	return ctx.call<OperationOutput<K>>(name, input);
}

/** Live refresh hooks for mounted cards and views; fed by onNotification/onResync. */
export const refreshers = new Set<() => void>();

export function subscribeRefresh(signal: AbortSignal, refresh: () => void): void {
	refreshers.add(refresh);
	signal.addEventListener("abort", () => refreshers.delete(refresh), { once: true });
}

/** Refresh hooks for import and rewrite progress; fed by the job topic and onResync. */
export const jobRefreshers = new Set<() => void>();

export function subscribeJob(signal: AbortSignal, refresh: () => void): void {
	jobRefreshers.add(refresh);
	signal.addEventListener("abort", () => jobRefreshers.delete(refresh), { once: true });
}

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A child scope that is replaced on each re-render and dies with its parent. */
export function childScope(parent: AbortSignal): AbortController {
	const controller = new AbortController();
	if (parent.aborted) controller.abort();
	else parent.addEventListener("abort", () => controller.abort(), { once: true });
	return controller;
}

/** Reorder and update `parent`'s children to match `desired` without detaching nodes already in place. */
export function reconcileChildren(parent: Element, desired: readonly Element[]): void {
	const keep = new Set(desired);
	for (const child of [...parent.children]) {
		if (!keep.has(child)) child.remove();
	}
	let cursor = parent.firstElementChild;
	for (const node of desired) {
		if (node === cursor) cursor = cursor.nextElementSibling;
		else parent.insertBefore(node, cursor);
	}
}

/** The host keeps a button clickable while its action runs and draws a disabled state only on
 * its next render, so a second click would repeat the request. `running` covers that gap. */
export function button(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal, props: PluginButtonProps): void {
	const slot = el(container.ownerDocument, "span", "mt-button-slot");
	container.append(slot);
	let running = false;
	const onClick = async () => {
		if (running) return;
		running = true;
		handle.update({ disabled: true });
		try {
			await props.onClick();
		} finally {
			running = false;
			handle.update({ disabled: props.disabled });
		}
	};
	const handle = ctx.ui.mountButton(slot, { size: "sm", ...props, onClick }, { signal });
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function formatDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
