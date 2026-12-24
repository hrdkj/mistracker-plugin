/** Library search: every query word must appear somewhere in the entry's text. */
import type { Entry } from "./contract.ts";

const SEARCHED_FIELDS = ["subject", "concept", "cause", "whyHappened", "howToAvoid", "problemStatement", "sessionTitle"] as const;

type SearchableEntry = Pick<Entry, (typeof SEARCHED_FIELDS)[number]>;

export function searchTerms(query: string): string[] {
	return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function entryMatches(entry: SearchableEntry, terms: readonly string[]): boolean {
	if (!terms.length) return true;
	// Hand-edited or seeded data files can lack a field; such an entry should just not match on it.
	const text = SEARCHED_FIELDS.map(field => (typeof entry[field] === "string" ? entry[field].toLowerCase() : ""));
	return terms.every(term => text.some(field => field.includes(term)));
}
