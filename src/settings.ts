/** Mistracker settings: writing style, drafting model, import from practice sessions,
 * export and import entries, and update the plugin from GitHub. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { CUSTOM_STYLE_LIMIT, type ExportFile, type ImportResult, type ModelChoice, type OperationOutput, type Settings } from "./contract.ts";
import { el } from "./form.ts";
import { mountJobLine } from "./job-line.ts";
import { button, call, childScope, errorText, plural } from "./ui-common.ts";

function download(doc: Document, file: ExportFile, type: string): void {
	const url = URL.createObjectURL(new Blob([file.content], { type }));
	const link = el(doc, "a");
	link.href = url;
	link.download = file.filename;
	doc.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What the Drafting model row says. Without a choice here the backend takes the host's
 * Strong model, else its Cheap model, so name the model it will actually use rather than
 * a "default". Throws when no model can be used. */
export function modelText(view: ModelChoice, chosen: boolean): string {
	if (!view.model) throw new Error(view.modelError ?? "No model is available.");
	return chosen ? `Using ${view.model}.` : `No model chosen. Imports and rewrites use ${view.model}, from your LearnHarness settings.`;
}

/** What an import added and filled in, and which of the learner's own settings it left alone. */
export function importText(result: ImportResult): string {
	const parts = [`Imported ${plural(result.added, "new entry", "new entries")}`];
	if (result.updated) parts.push(`updated ${result.updated} with newer edits`);
	if (result.skipped) parts.push(`skipped ${result.skipped} you already had`);
	if (result.drafts) parts.push(`added ${result.drafts} still waiting for you to save or dismiss`);
	const list = new Intl.ListFormat("en");
	const settings = [
		["writing style", result.style],
		["drafting model", result.model],
	] as const;
	const named = (outcome: "restored" | "kept") => settings.filter(([, value]) => value === outcome).map(([name]) => name);
	const restored = named("restored").map(name => `your ${name}`);
	if (result.looks) restored.push(`the look of ${plural(result.looks, "subject", "subjects")}`);
	const kept = named("kept");
	return [
		`${parts.join("; ")}.`,
		...(restored.length ? [`Restored ${list.format(restored)}.`] : []),
		...(kept.length ? [`Kept the ${list.format(kept)} you have here, not the one${kept.length > 1 ? "s" : ""} in the file.`] : []),
	].join(" ");
}

export function mountSettings(ctx: PluginFrontendContext, container: HTMLElement, hostSignal: AbortSignal): () => void {
	const doc = container.ownerDocument;
	const scope = childScope(hostSignal);
	const signal = scope.signal;
	const root = el(doc, "div", "mt-root mt-settings");
	container.append(root);

	/** A settings row shaped like the host's: prose label with a small muted hint. With
	 * `inline`, the controls sit to the right of the label; otherwise they go below it. */
	const section = (title: string, description: string, inline = false) => {
		const box = el(doc, "section", "mt-settings-section");
		const head = el(doc, "div", "mt-settings-head");
		const label = el(doc, "div", "mt-settings-label");
		label.append(el(doc, "h3", "mt-settings-title", title), el(doc, "p", "mt-settings-hint", description));
		head.append(label);
		const actions = el(doc, "div", "mt-actions mt-settings-actions");
		const status = el(doc, "p", "mt-settings-status");
		status.setAttribute("role", "status");
		const error = el(doc, "p", "mt-error");
		error.setAttribute("role", "alert");
		if (inline) head.append(actions);
		box.append(head, ...(inline ? [] : [actions]), status, error);
		root.append(box);
		return { box, actions, status, error };
	};
	/** Settings controls use the host's compact size. */
	const control = (container: HTMLElement, props: Parameters<typeof button>[3]) => button(ctx, container, signal, { size: "xs", ...props });
	/** Run one action at a time per section, showing its result or error. */
	const runner = (parts: { status: HTMLElement; error: HTMLElement }) => {
		let busy = false;
		return async (work: () => Promise<string>) => {
			if (busy || signal.aborted) return;
			busy = true;
			parts.error.textContent = "";
			try {
				const message = await work();
				if (!signal.aborted) parts.status.textContent = message;
			} catch (error) {
				if (!signal.aborted) {
					parts.status.textContent = "";
					parts.error.textContent = errorText(error);
				}
			} finally {
				busy = false;
			}
		};
	};

	const writing = section(
		"Writing style",
		"How entries are written: tone, length, language, or anything to always include. Applies to new proposals, imports and rewrites. Leave empty for the default rules.",
	);
	const runWriting = runner(writing);
	const styleInput = el(doc, "textarea", "mt-input mt-textarea mt-style-input");
	styleInput.rows = 4;
	styleInput.maxLength = CUSTOM_STYLE_LIMIT;
	styleInput.placeholder = "For example: Write in Spanish. Keep each note under 25 words. In How to avoid, give a quick check I can do on paper.";
	styleInput.setAttribute("aria-label", "Writing style");
	styleInput.disabled = true;
	const rules = el(doc, "details", "mt-rules");
	const rulesText = el(doc, "pre", "mt-rules-text");
	rules.append(el(doc, "summary", "mt-rules-summary", "Show the default writing rules"), rulesText);
	writing.actions.before(styleInput, rules);
	/** The style as last loaded or saved; the box differs from it until Save. */
	let savedStyle = "";
	/** Text cleared by Reset to default, kept until you type, save or undo. */
	let beforeReset: string | null = null;
	const undoSlot = el(doc, "span");
	const showUndo = (text: string | null) => {
		beforeReset = text;
		undoSlot.hidden = text === null;
	};
	styleInput.addEventListener("input", () => showUndo(null), { signal });
	const saveStyle = () =>
		runWriting(async () => {
			if (styleInput.disabled) return "";
			const result = await call(ctx, "save-settings", { customStyle: styleInput.value });
			savedStyle = styleInput.value = result.settings.customStyle;
			showUndo(null);
			const base = result.settings.customStyle ? "Saved. New proposals, imports and rewrites follow your style." : "Saved. Entries use the default rules.";
			const outdated = result.outdated
				? ` ${plural(result.outdated, "saved entry was", "saved entries were")} written in another style; you can rewrite them from the Mistracker library.`
				: "";
			return base + outdated;
		});
	/** Only clears the box: saving an empty style marks every entry written in your style
	 * as outdated, so that waits for Save, and Undo brings the text back until then. */
	const resetStyle = () => {
		if (styleInput.disabled) return;
		writing.error.textContent = "";
		if (!styleInput.value) {
			writing.status.textContent = savedStyle ? "The box is already empty. Select Save style to use the default rules." : "You already use the default rules.";
			return;
		}
		showUndo(styleInput.value);
		styleInput.value = "";
		writing.status.textContent = savedStyle
			? "Cleared but not saved. Select Save style to use the default rules, or Undo to bring your text back."
			: "Cleared. You still use the default rules.";
	};
	const undoReset = () => {
		if (beforeReset === null) return;
		styleInput.value = beforeReset;
		showUndo(null);
		writing.status.textContent = styleInput.value === savedStyle ? "Your saved style is back." : "Your text is back. It is not saved yet.";
		styleInput.focus();
	};
	control(writing.actions, { label: "Save style", onClick: saveStyle });
	control(writing.actions, { label: "Reset to default", variant: "ghost", onClick: resetStyle });
	writing.actions.append(undoSlot);
	control(undoSlot, { label: "Undo", variant: "ghost", onClick: undoReset });
	showUndo(null);

	const model = section("Drafting model", "Imports and rewrites use this model, one request per entry. Requests can cost money on paid connections.", true);
	const runModel = runner(model);
	const pickerSlot = el(doc, "div", "mt-model-picker");
	model.actions.append(pickerSlot);
	const saveModel = (value: Settings["model"] | null) =>
		runModel(async () => {
			await call(ctx, "save-settings", { model: value });
			const view = await call(ctx, "get-settings", {});
			modelPicker?.update({ value: view.settings.model });
			return modelText(view, !!view.settings.model);
		});
	/** Show the saved settings. Text typed in the style box but not saved stays there. */
	const showSettings = (view: OperationOutput<"get-settings">) => {
		if (styleInput.value === savedStyle) styleInput.value = view.settings.customStyle;
		savedStyle = view.settings.customStyle;
		modelPicker?.update({ value: view.settings.model });
		model.status.textContent = model.error.textContent = "";
		try {
			model.status.textContent = modelText(view, !!view.settings.model);
		} catch (failure) {
			model.error.textContent = errorText(failure);
		}
	};
	let modelPicker: ReturnType<PluginFrontendContext["ui"]["mountModelPicker"]> | undefined;
	control(model.actions, { label: "Use default", variant: "ghost", title: "Use the model from your LearnHarness settings", onClick: () => saveModel(null) });

	const importing = section(
		"Import from practice sessions",
		"Find finished practice problems where you had a real miss but got no mistake entry, such as sessions from before you installed Mistracker, and draft one entry for each. Drafts wait for your review at the top of the Mistracker library; nothing is saved without you.",
		true,
	);
	const runImport = runner(importing);
	const confirm = el(doc, "div", "mt-actions");
	confirm.hidden = true;
	importing.status.before(confirm);
	let confirmScope = childScope(signal);
	const job = mountJobLine(ctx, importing.box, signal, {
		kinds: ["import"],
		showLast: true,
		onJob: current => {
			if (current?.running) confirm.hidden = true;
		},
	});
	control(importing.actions, {
		label: "Find problems",
		variant: "outline",
		onClick: () =>
			runImport(async () => {
				confirmScope.abort();
				confirmScope = childScope(signal);
				confirm.replaceChildren();
				confirm.hidden = true;
				const scan = await call(ctx, "scan-sessions", {});
				const busy = scan.busy ? ` ${plural(scan.busy, "session is", "sessions are")} busy right now and ${scan.busy === 1 ? "was" : "were"} skipped.` : "";
				if (!scan.problems) return `No new problems to import from ${plural(scan.sessions, "practice session", "practice sessions")}.${busy}`;
				const found = `Found ${plural(scan.problems, "problem", "problems")} to draft in ${plural(scan.sessions, "practice session", "practice sessions")}.${busy}`;
				if (!scan.model) throw new Error(`${found} ${scan.modelError ?? "No model is available."}`);
				confirm.hidden = false;
				button(ctx, confirm, confirmScope.signal, {
					size: "xs",
					label: `Draft ${plural(scan.problems, "entry", "entries")}`,
					onClick: () =>
						runImport(async () => {
							await call(ctx, "start-import", {});
							confirm.hidden = true;
							await job.load(true);
							return "";
						}),
				});
				return `${found} Drafting uses ${scan.model}, one request per problem.`;
			}),
	});
	control(importing.actions, { label: "Open library", variant: "link", onClick: () => ctx.app.openView("library") });

	void (async () => {
		try {
			const view = await call(ctx, "get-settings", {});
			if (signal.aborted) return;
			styleInput.disabled = false;
			rulesText.textContent = view.defaultRules;
			modelPicker = ctx.ui.mountModelPicker(pickerSlot, { value: view.settings.model, onChange: value => saveModel(value) }, { signal });
			showSettings(view);
		} catch (failure) {
			if (!signal.aborted) writing.error.textContent = errorText(failure);
		}
	})();

	const data = section(
		"Data",
		"Export your saved mistakes as Markdown to read or give to an AI, or as JSON to back up everything, including drafts to review, subject looks and these settings. Importing a JSON export adds what you don't have yet and updates entries it has newer edits for; settings you chose here stay.",
		true,
	);
	const runData = runner(data);
	const exportAs = (operation: "export-markdown" | "export-json", type: string, label: string) =>
		runData(async () => {
			const file = await call(ctx, operation, {});
			if (signal.aborted) return "";
			download(doc, file, type);
			return `${label} saved as ${file.filename}.`;
		});
	control(data.actions, { label: "Export Markdown", variant: "outline", onClick: () => exportAs("export-markdown", "text/markdown", "Markdown export") });
	control(data.actions, { label: "Export JSON", variant: "outline", onClick: () => exportAs("export-json", "application/json", "JSON export") });
	const picker = el(doc, "input");
	picker.type = "file";
	picker.accept = ".json,application/json";
	picker.hidden = true;
	picker.addEventListener(
		"change",
		() => {
			const file = picker.files?.[0];
			picker.value = "";
			if (!file) return;
			void runData(async () => {
				const result = await call(ctx, "import-json", { text: await file.text() });
				// Otherwise this page would still show, and could save again, the settings from before.
				if (result.style === "restored" || result.model === "restored") showSettings(await call(ctx, "get-settings", {}));
				return importText(result);
			});
		},
		{ signal },
	);
	data.actions.append(picker);
	control(data.actions, { label: "Import JSON", variant: "outline", onClick: () => picker.click() });

	const updates = section(
		"Updates",
		`Installed version: ${ctx.manifest.version}. Checking contacts GitHub; nothing is downloaded until you choose to update.`,
		true,
	);
	const runUpdate = runner(updates);
	const install = el(doc, "div", "mt-update-install");
	install.hidden = true;
	updates.status.before(install);
	let installScope = childScope(signal);
	const showInstalled = (version: string) => {
		install.hidden = true;
		return `Mistracker ${version} is installed. Restart LearnHarness to finish updating.`;
	};
	/** Offer the Update button. Mistracker can't ask the host for its version, so an update
	 * that needs a newer LearnHarness than this copy installs only once you confirm you have it. */
	const offerInstall = (requiresAppVersion?: string) => {
		installScope.abort();
		installScope = childScope(signal);
		install.replaceChildren();
		install.hidden = false;
		if (requiresAppVersion) {
			const notice = el(doc, "p", "mt-settings-hint mt-update-notice");
			notice.append(
				`This update needs LearnHarness ${requiresAppVersion} or newer. Check the version under `,
				el(doc, "strong", undefined, "Settings → General"),
				" in LearnHarness before you install.",
			);
			install.append(notice);
		}
		const actions = el(doc, "div", "mt-actions");
		install.append(actions);
		button(ctx, actions, installScope.signal, {
			size: "xs",
			label: requiresAppVersion ? `I have LearnHarness ${requiresAppVersion} or newer, update` : "Update",
			onClick: () =>
				runUpdate(async () => {
					updates.status.textContent = "Downloading and installing…";
					const result = await call(ctx, "install-update", requiresAppVersion ? { acceptAppVersion: requiresAppVersion } : {});
					if ("installed" in result) return showInstalled(result.installed);
					offerInstall(result.requiresAppVersion);
					return "Nothing was installed.";
				}),
		});
	};
	control(updates.actions, {
		label: "Check for updates",
		variant: "outline",
		onClick: () =>
			runUpdate(async () => {
				// A failed check leaves nothing to install, so don't keep offering the last one.
				install.hidden = true;
				const result = await call(ctx, "check-update", {});
				if (result.installed) return showInstalled(result.installed);
				if (!result.newer) return `You have the latest version (${result.current}).`;
				offerInstall(result.requiresAppVersion);
				return `Mistracker ${result.latest} is available.`;
			}),
	});

	return () => {
		scope.abort();
		root.remove();
	};
}
