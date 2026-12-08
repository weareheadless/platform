import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { localUpdates } from "../front/src/designs/atlas/lib/local-updates.ts";

const fixture = JSON.parse(readFileSync(new URL("../seed/atlas-local-updates.json", import.meta.url), "utf8"));
assert.equal(localUpdates(fixture, "tulum").items.length, 1);
assert.equal(localUpdates(fixture, "playa-del-carmen").items.length, 2);
assert.equal(localUpdates(fixture, "puerto-morelos").items.length, 0);
assert.equal(localUpdates(fixture, "tulum", "Aldea Zama").items.length, 0, "town news is not neighbourhood news");
assert.equal(localUpdates(fixture, "tulum").mock, true);
assert.deepEqual(localUpdates(undefined, "tulum"), { mock: false, items: [] });
const row = fixture.items[0];
const invalid = [null, {}, { ...row, publishedAt: "yesterday" }, { ...row, url: "javascript:alert(1)" }, { ...row, url: "https://user:pass@example.com" }, { ...row, publisher: "" }];
assert.equal(localUpdates({ items: invalid }, "tulum").items.length, 0);
assert.equal(localUpdates({ items: [row, { ...row, url: `${row.url}#duplicate` }] }, "tulum").items.length, 1);
assert.equal(localUpdates({ items: [{ ...row, neighbourhood: "Aldea Zama" }] }, "tulum", "Aldea Zama").items.length, 1);
assert.equal(localUpdates(fixture, "playa-del-carmen").items[0].id, "playa-erosion-2026-11-26");
console.log("Local updates: explicit town/neighbourhood scope, dates, source URLs, deduplication, mock label and empty state pass.");
