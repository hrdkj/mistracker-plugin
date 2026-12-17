import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import { button } from "../src/ui-common.ts";

/** Like the host, update() takes effect for callbacks at once but is drawn on a later render,
 * so a fast second click can land on a button that is not disabled yet. */
function mountOne(onClick: () => Promise<void>) {
	let latest!: PluginButtonProps;
	let drawn!: PluginButtonProps;
	const ui = {
		mountButton(_slot: HTMLElement, props: PluginButtonProps) {
			latest = drawn = props;
			return {
				update(next: Partial<PluginButtonProps>) {
					latest = { ...latest, ...next };
					const snapshot = latest;
					queueMicrotask(() => {
						drawn = snapshot;
					});
				},
				dispose() {},
			};
		},
	};
	const container = { ownerDocument: { createElement: () => ({}) }, append() {} } as unknown as HTMLElement;
	button({ ui } as unknown as PluginFrontendContext, container, new AbortController().signal, { label: "Save", onClick });
	return {
		click: () => (drawn.disabled ? undefined : latest.onClick()),
		disabled: () => !!drawn.disabled,
	};
}

const rendered = () => new Promise(resolve => setTimeout(resolve));

test("a button runs its action once per click until the action finishes", async () => {
	let runs = 0;
	let finish!: () => void;
	const save = mountOne(() => {
		runs++;
		return new Promise<void>(resolve => {
			finish = resolve;
		});
	});

	const first = save.click();
	save.click();
	await rendered();
	save.click();
	assert.equal(runs, 1);
	assert.equal(save.disabled(), true);

	finish();
	await first;
	await rendered();
	assert.equal(save.disabled(), false);
	save.click();
	assert.equal(runs, 2);
});

test("a failed action turns the button back on and still reports the error", async () => {
	const save = mountOne(() => Promise.reject(new Error("That entry is already saved.")));

	await assert.rejects(Promise.resolve(save.click()), /already saved/);
	await rendered();
	assert.equal(save.disabled(), false);
});
