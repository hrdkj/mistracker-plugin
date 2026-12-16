/** Small browser-safe helpers shared by the backend and the frontend. */

/** A thrown value's message, as the learner reads it. */
export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Is the value a JSON object (not null, not an array)? */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The value's properties when it is a JSON object, else none, for reading untrusted input. */
export const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
