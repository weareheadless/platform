/**
 * The homepage's selection rules, without a browser: URL validation, what a selection
 * replaces, and how the canonical URL is written.
 */
import assert from "node:assert/strict";

const state = await import("../front/src/designs/atlas/lib/discovery-state.ts");
const { emptyState, parseState, selectNeighbourhood, selectProperty, closeProperty, showMore, urlFor, PAGE } = state;

const index = {
	cities: ["tulum", "playa-del-carmen"],
	hoods: { tulum: ["Tulum", "Aldea Zama"], "playa-del-carmen": ["Centro"] },
	propertyCity: { akua: "tulum", "portofino-28": "playa-del-carmen" },
};

const params = (value) => new URLSearchParams(value);

// A valid selection survives exactly as written.
{
	const parsed = parseState(params("city=tulum&neighbourhood=Aldea+Zama&property=akua"), index);
	assert.equal(parsed.corrected, false);
	assert.deepEqual(parsed.state, { city: "tulum", neighbourhood: "Aldea Zama", property: "akua", shown: PAGE });
}

// An unknown city is dropped, not guessed.
{
	const parsed = parseState(params("city=atlantis"), index);
	assert.equal(parsed.corrected, true);
	assert.equal(parsed.state.city, null);
}

// A neighbourhood must be an exact value inside the city it names.
{
	const parsed = parseState(params("city=tulum&neighbourhood=Centro"), index);
	assert.equal(parsed.corrected, true);
	assert.equal(parsed.state.neighbourhood, null);
	assert.equal(parsed.state.city, "tulum");
}

// A property owns its city: a mismatched pair resolves to the property's.
{
	const parsed = parseState(params("city=tulum&property=portofino-28"), index);
	assert.equal(parsed.corrected, true);
	assert.equal(parsed.state.city, "playa-del-carmen");
	assert.equal(parsed.state.property, "portofino-28");
}

// A property with no known owner is left for the detail request to reject honestly.
{
	const parsed = parseState(params("property=unknown-slug"), index);
	assert.equal(parsed.state.property, "unknown-slug");
	assert.equal(parsed.state.city, null);
}

// Choosing a neighbourhood closes an incompatible property and resets paging.
{
	const current = { city: "tulum", neighbourhood: "Tulum", property: "akua", shown: 24 };
	const next = selectNeighbourhood(current, "tulum", "Aldea Zama");
	assert.deepEqual(next, { city: "tulum", neighbourhood: "Aldea Zama", property: null, shown: PAGE });
}

// Closing the inspector keeps the filter and the loaded results.
{
	const current = { city: "tulum", neighbourhood: "Aldea Zama", property: "akua", shown: 16 };
	assert.deepEqual(closeProperty(current), { ...current, property: null });
}

// Paging never passes the total.
{
	const current = { ...emptyState(), shown: 16 };
	assert.equal(showMore(current, 20).shown, 20);
	assert.equal(showMore(current, 100).shown, 24);
}

// The canonical URL keeps unrelated recognised parameters and drops empty ones.
{
	const url = new URL("https://atlas.test/es/?units=mxn&city=tulum&property=akua");
	const next = selectProperty({ ...emptyState(), city: "tulum", neighbourhood: "Tulum" }, "akua");
	const written = urlFor(next, url);
	const parsed = new URL(written, "https://atlas.test");
	assert.equal(parsed.pathname, "/es/");
	assert.equal(parsed.searchParams.get("units"), "mxn");
	assert.equal(parsed.searchParams.get("city"), "tulum");
	assert.equal(parsed.searchParams.get("neighbourhood"), "Tulum");
	assert.equal(parsed.searchParams.get("property"), "akua");

	const cleared = urlFor({ ...emptyState(), city: "tulum" }, parsed);
	assert.equal(new URL(cleared, "https://atlas.test").searchParams.has("property"), false);
	assert.equal(new URL(cleared, "https://atlas.test").searchParams.has("neighbourhood"), false);
}

console.log("discovery state: URL validation, selection replacement and canonical URLs OK");
