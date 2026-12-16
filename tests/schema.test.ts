import { test } from "node:test";
import assert from "node:assert/strict";
import type { Static } from "typebox";
import { CAUSES, type EntryFields, type RewriteFields } from "../src/contract.ts";
import { DRAFT_RESULT_SCHEMA, ENTRY_PARAMETERS, REWRITE_RESULT_SCHEMA } from "../src/schema.ts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

test("the schemas type as the entry shapes they describe", () => {
	// Fails to type-check if a schema and its entry shape drift apart.
	const same: [
		Equal<Static<typeof ENTRY_PARAMETERS>, EntryFields>,
		Equal<Static<typeof DRAFT_RESULT_SCHEMA>, { entry: EntryFields | null }>,
		Equal<Static<typeof REWRITE_RESULT_SCHEMA>, RewriteFields>,
	] = [true, true, true];
	assert.deepEqual(same, [true, true, true]);
});

test("the schemas are plain JSON with every field required", () => {
	for (const schema of [ENTRY_PARAMETERS, DRAFT_RESULT_SCHEMA, REWRITE_RESULT_SCHEMA]) {
		const json = JSON.parse(JSON.stringify(schema));
		assert.deepEqual(json.required, Object.keys(json.properties));
		assert.equal(json.additionalProperties, false);
		assert.deepEqual(json, schema, "nothing is lost in JSON");
	}
	assert.deepEqual(JSON.parse(JSON.stringify(ENTRY_PARAMETERS)).properties.cause.enum, CAUSES);
	assert.deepEqual(DRAFT_RESULT_SCHEMA.properties.entry, { anyOf: [ENTRY_PARAMETERS, { type: "null" }] });
});
