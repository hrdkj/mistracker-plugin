/** The Edit subject form: name, picture (built-in or emoji) and colour, with a live preview. */
import { FIELD_LIMITS, SUBJECT_COLORS, SUBJECT_ICONS, type SubjectColor, type SubjectIcon, type SubjectLook } from "./contract.ts";
import { el } from "./form.ts";
import { ICONS, defaultColor, subjectLook, type ResolvedLook } from "./subject-icons.ts";

/** Draw a resolved look into a mark element, replacing what it showed before. */
export function paintMark(mark: HTMLElement, look: ResolvedLook): void {
	mark.setAttribute("style", `--mt-subject-hue: ${look.hue}`);
	mark.classList.toggle("mt-subject-monogram", !look.icon && !look.emoji);
	mark.classList.toggle("mt-subject-emoji", look.emoji);
	if (look.icon) mark.innerHTML = look.icon;
	else mark.textContent = look.text;
}

export function createMark(doc: Document, className: string, look: ResolvedLook): HTMLSpanElement {
	const mark = el(doc, "span", `mt-subject-mark ${className}`);
	mark.setAttribute("aria-hidden", "true");
	paintMark(mark, look);
	return mark;
}

const label = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

export interface SubjectEditor {
	element: HTMLElement;
	nameInput: HTMLInputElement;
	/** The name as typed, the chosen look, and whether the learner touched the look at all. */
	read(): { name: string; look: SubjectLook; lookChanged: boolean };
}

export function createSubjectEditor(
	doc: Document,
	signal: AbortSignal,
	options: { subject: string; look: SubjectLook; others: readonly string[] },
): SubjectEditor {
	let icon: SubjectIcon | undefined = options.look.icon;
	let emoji = options.look.emoji ?? "";
	let color: SubjectColor | undefined = options.look.color;
	let lookChanged = false;
	const box = el(doc, "div", "mt-subject-editor");

	const preview = el(doc, "div", "mt-subject-preview");
	const previewMark = createMark(doc, "mt-subject-box-icon", subjectLook(options.subject, options.look));
	const previewName = el(doc, "span", "mt-subject-box-name", options.subject);
	preview.append(previewMark, previewName);

	const listId = `mt-subject-names-${Math.random().toString(36).slice(2)}`;
	const datalist = el(doc, "datalist");
	datalist.id = listId;
	for (const name of options.others) {
		const option = el(doc, "option");
		option.value = name;
		datalist.append(option);
	}
	const nameInput = el(doc, "input", "mt-input");
	nameInput.value = options.subject;
	nameInput.maxLength = FIELD_LIMITS.subject;
	nameInput.setAttribute("list", listId);
	const nameField = el(doc, "label", "mt-field");
	nameField.append(el(doc, "span", "mt-field-label", "Name"), nameInput);
	const hint = el(doc, "p", "mt-muted mt-hint");

	const pictures = el(doc, "div", "mt-pick-grid");
	pictures.setAttribute("role", "group");
	pictures.setAttribute("aria-label", "Picture");
	const iconButtons = new Map<SubjectIcon | "default", HTMLButtonElement>();
	const pick = (key: SubjectIcon | "default", content: (button: HTMLButtonElement) => void, title: string) => {
		const button = el(doc, "button", "mt-pick");
		button.type = "button";
		button.title = title;
		button.setAttribute("aria-label", title);
		content(button);
		button.addEventListener(
			"click",
			() => {
				icon = key === "default" ? undefined : key;
				emoji = "";
				emojiInput.value = "";
				lookChanged = true;
				update();
			},
			{ signal },
		);
		iconButtons.set(key, button);
		pictures.append(button);
	};
	const defaultMark = createMark(doc, "mt-pick-mark", subjectLook(options.subject));
	pick(
		"default",
		button => {
			button.classList.add("mt-pick-default");
			button.append(defaultMark, el(doc, "span", "mt-pick-default-label", "Letter"));
		},
		"First letter of the name",
	);
	for (const id of SUBJECT_ICONS) {
		pick(
			id,
			button => {
				button.innerHTML = ICONS[id];
			},
			label(id),
		);
	}

	const emojiInput = el(doc, "input", "mt-input mt-emoji-input");
	emojiInput.value = emoji;
	emojiInput.maxLength = 16;
	const emojiField = el(doc, "label", "mt-field mt-emoji-field");
	emojiField.append(el(doc, "span", "mt-field-label", "Or an emoji"), emojiInput);
	emojiInput.addEventListener(
		"input",
		() => {
			emoji = emojiInput.value.trim();
			if (emoji) icon = undefined;
			lookChanged = true;
			update();
		},
		{ signal },
	);

	const colors = el(doc, "div", "mt-pick-row");
	colors.setAttribute("role", "group");
	colors.setAttribute("aria-label", "Colour");
	const colorButtons = new Map<SubjectColor | "default", HTMLButtonElement>();
	const defaultSwatch = el(doc, "span", "mt-swatch mt-swatch-default");
	for (const key of ["default", ...Object.keys(SUBJECT_COLORS)] as (SubjectColor | "default")[]) {
		const button = el(doc, "button", "mt-pick mt-pick-color");
		button.type = "button";
		const title = key === "default" ? "Default colour" : label(key);
		button.title = title;
		button.setAttribute("aria-label", title);
		if (key === "default") button.append(defaultSwatch);
		else {
			const swatch = el(doc, "span", "mt-swatch");
			swatch.setAttribute("style", `--mt-subject-hue: ${SUBJECT_COLORS[key]}`);
			button.append(swatch);
		}
		button.addEventListener(
			"click",
			() => {
				color = key === "default" ? undefined : key;
				lookChanged = true;
				update();
			},
			{ signal },
		);
		colorButtons.set(key, button);
		colors.append(button);
	}

	const section = (title: string, ...children: HTMLElement[]) => {
		const part = el(doc, "div", "mt-subject-editor-section");
		part.append(el(doc, "span", "mt-field-label", title), ...children);
		return part;
	};
	box.append(preview, nameField, datalist, hint, section("Picture", pictures, emojiField), section("Colour", colors));

	const read = () => {
		const look: SubjectLook = {};
		if (emoji) look.emoji = emoji;
		else if (icon) look.icon = icon;
		if (color) look.color = color;
		return look;
	};

	function update() {
		const name = nameInput.value.trim() || options.subject;
		const target = nameInput.value.trim();
		const merging = target !== options.subject && options.others.includes(target);
		hint.textContent = merging
			? `Merges every entry in ${options.subject} into ${target}.${lookChanged ? " The picture and colour here replace its own." : ""}`
			: options.others.length
				? "Type an existing subject's name to merge into it."
				: "";
		previewName.textContent = name;
		paintMark(previewMark, subjectLook(name, read()));
		const fallback = defaultColor(name);
		paintMark(defaultMark, subjectLook(name, { color: color ?? fallback }));
		defaultSwatch.setAttribute("style", `--mt-subject-hue: ${SUBJECT_COLORS[fallback]}`);
		const selectedIcon = emoji ? undefined : (icon ?? "default");
		for (const [key, button] of iconButtons) button.setAttribute("aria-pressed", String(key === selectedIcon));
		for (const [key, button] of colorButtons) button.setAttribute("aria-pressed", String(key === (color ?? "default")));
		// Built-in pictures take the chosen colour too, so the grid previews the result.
		pictures.setAttribute("style", `--mt-subject-hue: ${SUBJECT_COLORS[color ?? fallback]}`);
	}
	nameInput.addEventListener("input", update, { signal });
	update();

	return { element: box, nameInput, read: () => ({ name: nameInput.value, look: read(), lookChanged }) };
}
